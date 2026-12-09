//! Per-session binary PTY output streams delivered to the WebView over Tauri IPC channels.
//!
//! Every frame is `generation: u64 LE | end_offset: u64 LE | raw PTY bytes`. The frontend keeps
//! using `generation`/`end_offset` to dedupe live chunks against the scrollback snapshot, while
//! the bytes travel as an `ArrayBuffer` (no base64, no JSON).

use crate::pty::manager::StreamPos;
use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, RwLock};
use tauri::ipc::{Channel, InvokeResponseBody};

/// Size of the fixed binary header in front of every frame.
pub const FRAME_HEADER_LEN: usize = 16;

/// Builds a frame: 16-byte header (`generation`, `end_offset`, both u64 LE) followed by `data`.
pub fn encode_frame(pos: StreamPos, data: &[u8]) -> Vec<u8> {
    let mut frame = Vec::with_capacity(FRAME_HEADER_LEN + data.len());
    frame.extend_from_slice(&pos.generation.to_le_bytes());
    frame.extend_from_slice(&pos.end_offset.to_le_bytes());
    frame.extend_from_slice(data);
    frame
}

/// Destination of output frames. Returns `false` when the receiver is gone for good.
pub trait FrameSink: Send + Sync {
    fn send_frame(&self, frame: Vec<u8>) -> bool;
}

impl FrameSink for Channel<InvokeResponseBody> {
    fn send_frame(&self, frame: Vec<u8>) -> bool {
        self.send(InvokeResponseBody::Raw(frame)).is_ok()
    }
}

struct Subscriber {
    id: u64,
    /// Label of the webview that owns the channel, so a page reload can drop its stale channels.
    webview: String,
    sink: Arc<dyn FrameSink>,
}

type SubscriberList = Arc<Vec<Arc<Subscriber>>>;

/// Registry of output channels keyed by Velox session id.
///
/// The PTY reader thread only takes a read lock long enough to clone an `Arc` of the session's
/// subscriber list (copy-on-write), so sending never happens under the lock.
#[derive(Default)]
pub struct PtyOutputChannels {
    next_id: AtomicU64,
    by_session: RwLock<HashMap<String, SubscriberList>>,
}

impl PtyOutputChannels {
    pub fn new() -> Self {
        Self::default()
    }

    /// Registers `sink` for `session_id` and returns its subscription id.
    pub fn subscribe(&self, session_id: &str, webview: &str, sink: Arc<dyn FrameSink>) -> u64 {
        let id = self.next_id.fetch_add(1, Ordering::Relaxed) + 1;
        let sub = Arc::new(Subscriber {
            id,
            webview: webview.to_string(),
            sink,
        });
        let mut map = self.by_session.write().unwrap_or_else(|e| e.into_inner());
        let mut next: Vec<Arc<Subscriber>> = map
            .get(session_id)
            .map(|list| list.as_ref().clone())
            .unwrap_or_default();
        next.push(sub);
        map.insert(session_id.to_string(), Arc::new(next));
        id
    }

    /// Drops one subscription. Returns `true` if it existed.
    pub fn unsubscribe(&self, session_id: &str, subscription_id: u64) -> bool {
        let mut map = self.by_session.write().unwrap_or_else(|e| e.into_inner());
        Self::retain_in(&mut map, session_id, |s| s.id != subscription_id)
    }

    /// Drops every subscription of a closed session.
    pub fn remove_session(&self, session_id: &str) {
        self.by_session
            .write()
            .unwrap_or_else(|e| e.into_inner())
            .remove(session_id);
    }

    /// Drops every subscription owned by `webview` (its page was reloaded or closed).
    pub fn remove_webview(&self, webview: &str) {
        let mut map = self.by_session.write().unwrap_or_else(|e| e.into_inner());
        let sessions: Vec<String> = map.keys().cloned().collect();
        for session_id in sessions {
            Self::retain_in(&mut map, &session_id, |s| s.webview != webview);
        }
    }

    /// Number of live subscriptions for `session_id`.
    pub fn subscriber_count(&self, session_id: &str) -> usize {
        self.by_session
            .read()
            .unwrap_or_else(|e| e.into_inner())
            .get(session_id)
            .map_or(0, |list| list.len())
    }

    /// Sends one output chunk to every subscriber of `session_id`, in call order.
    /// A subscriber whose send fails is removed.
    pub fn send(&self, session_id: &str, pos: StreamPos, data: &[u8]) {
        let list = {
            let map = self.by_session.read().unwrap_or_else(|e| e.into_inner());
            match map.get(session_id) {
                Some(list) => Arc::clone(list),
                None => return,
            }
        };
        let Some((last, rest)) = list.split_last() else {
            return;
        };
        let frame = encode_frame(pos, data);
        let mut dead: Vec<u64> = Vec::new();
        for sub in rest {
            if !sub.sink.send_frame(frame.clone()) {
                dead.push(sub.id);
            }
        }
        if !last.sink.send_frame(frame) {
            dead.push(last.id);
        }
        if !dead.is_empty() {
            tracing::debug!(session_id, dropped = dead.len(), "Dropping dead PTY output channels");
            let mut map = self.by_session.write().unwrap_or_else(|e| e.into_inner());
            Self::retain_in(&mut map, session_id, |s| !dead.contains(&s.id));
        }
    }

    fn retain_in(
        map: &mut HashMap<String, SubscriberList>,
        session_id: &str,
        keep: impl Fn(&Subscriber) -> bool,
    ) -> bool {
        let Some(list) = map.get(session_id) else {
            return false;
        };
        let next: Vec<Arc<Subscriber>> = list.iter().filter(|s| keep(s)).cloned().collect();
        if next.len() == list.len() {
            return false;
        }
        if next.is_empty() {
            map.remove(session_id);
        } else {
            map.insert(session_id.to_string(), Arc::new(next));
        }
        true
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Mutex;

    #[derive(Default)]
    struct RecordingSink {
        frames: Mutex<Vec<Vec<u8>>>,
        fail: bool,
    }

    impl FrameSink for RecordingSink {
        fn send_frame(&self, frame: Vec<u8>) -> bool {
            if self.fail {
                return false;
            }
            self.frames.lock().unwrap().push(frame);
            true
        }
    }

    fn pos(generation: u64, end_offset: u64) -> StreamPos {
        StreamPos {
            generation,
            end_offset,
        }
    }

    #[test]
    fn frame_has_little_endian_header_then_bytes() {
        let frame = encode_frame(pos(0x0102_0304_0506_0708, 300), b"hi");
        assert_eq!(frame.len(), FRAME_HEADER_LEN + 2);
        assert_eq!(&frame[..8], &[8, 7, 6, 5, 4, 3, 2, 1]);
        assert_eq!(u64::from_le_bytes(frame[8..16].try_into().unwrap()), 300);
        assert_eq!(&frame[16..], b"hi");
    }

    #[test]
    fn empty_chunk_still_carries_header() {
        let frame = encode_frame(pos(3, 9), b"");
        assert_eq!(frame.len(), FRAME_HEADER_LEN);
    }

    #[test]
    fn delivers_in_order_only_to_the_matching_session() {
        let reg = PtyOutputChannels::new();
        let a = Arc::new(RecordingSink::default());
        let b = Arc::new(RecordingSink::default());
        reg.subscribe("s1", "main", a.clone());
        reg.subscribe("s2", "main", b.clone());

        reg.send("s1", pos(1, 1), b"x");
        reg.send("s1", pos(1, 3), b"yz");
        reg.send("s3", pos(1, 1), b"nobody");

        let frames = a.frames.lock().unwrap();
        assert_eq!(frames.len(), 2);
        assert_eq!(&frames[0][16..], b"x");
        assert_eq!(&frames[1][16..], b"yz");
        assert!(b.frames.lock().unwrap().is_empty());
    }

    #[test]
    fn fans_out_to_every_subscriber_of_a_session() {
        let reg = PtyOutputChannels::new();
        let a = Arc::new(RecordingSink::default());
        let b = Arc::new(RecordingSink::default());
        reg.subscribe("s1", "main", a.clone());
        reg.subscribe("s1", "main", b.clone());
        reg.send("s1", pos(2, 5), b"hello");
        assert_eq!(a.frames.lock().unwrap().len(), 1);
        assert_eq!(b.frames.lock().unwrap().len(), 1);
        assert_eq!(a.frames.lock().unwrap()[0], b.frames.lock().unwrap()[0]);
    }

    #[test]
    fn unsubscribe_stops_delivery() {
        let reg = PtyOutputChannels::new();
        let a = Arc::new(RecordingSink::default());
        let id = reg.subscribe("s1", "main", a.clone());
        assert!(reg.unsubscribe("s1", id));
        assert!(!reg.unsubscribe("s1", id));
        reg.send("s1", pos(1, 1), b"x");
        assert!(a.frames.lock().unwrap().is_empty());
        assert_eq!(reg.subscriber_count("s1"), 0);
    }

    #[test]
    fn failed_send_drops_only_that_channel() {
        let reg = PtyOutputChannels::new();
        let dead = Arc::new(RecordingSink {
            fail: true,
            ..Default::default()
        });
        let live = Arc::new(RecordingSink::default());
        reg.subscribe("s1", "main", dead);
        reg.subscribe("s1", "main", live.clone());
        reg.send("s1", pos(1, 1), b"a");
        assert_eq!(reg.subscriber_count("s1"), 1);
        reg.send("s1", pos(1, 2), b"b");
        assert_eq!(live.frames.lock().unwrap().len(), 2);
    }

    #[test]
    fn page_reload_drops_that_webview_channels_only() {
        let reg = PtyOutputChannels::new();
        reg.subscribe("s1", "main", Arc::new(RecordingSink::default()));
        reg.subscribe("s2", "main", Arc::new(RecordingSink::default()));
        reg.subscribe("s2", "other", Arc::new(RecordingSink::default()));
        reg.remove_webview("main");
        assert_eq!(reg.subscriber_count("s1"), 0);
        assert_eq!(reg.subscriber_count("s2"), 1);
    }

    #[test]
    fn closing_a_session_drops_its_channels() {
        let reg = PtyOutputChannels::new();
        reg.subscribe("s1", "main", Arc::new(RecordingSink::default()));
        reg.remove_session("s1");
        assert_eq!(reg.subscriber_count("s1"), 0);
    }
}
