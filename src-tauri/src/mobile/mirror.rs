//! Live terminal mirrors for paired phones, fed by the `SessionManager` tap.
//!
//! Same scheme as the team mirrors in `team/hub.rs` (whose subscriptions are tied to shared
//! sessions and team connections): a subscriber is registered in a buffering phase BEFORE the
//! scrollback is read, so no chunk is lost or duplicated; then the snapshot goes out and the
//! buffered chunks newer than it follow. A subscriber whose channel is full is dropped and marked
//! lagged; the connection's writer re-subscribes it (fresh snapshot) once its queue drains.
//!
//! The phone owns this machine, so every non-exited local session can be mirrored, shared or not.

use crate::domain::session::SessionStatus;
use crate::mobile::protocol::ServerMsg;
use crate::pty::manager::StreamPos;
use crate::session::manager::SessionTap;
use crate::team::hub::{compact_snapshot_bytes, LocalSessions, COMPACT_SNAPSHOT_THRESHOLD_BYTES};
use base64::engine::general_purpose::STANDARD as BASE64;
use base64::Engine;
use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use tokio::sync::mpsc;

pub const DEFAULT_COLS: u16 = 120;
pub const DEFAULT_ROWS: u16 = 30;
/// Raw scrollback tail fed into the VT100 compactor for a snapshot.
const SNAPSHOT_SOURCE_MAX_BYTES: usize = 512 * 1024;

enum Phase {
    Buffering(Vec<(StreamPos, ServerMsg)>),
    Live {
        snap_generation: u64,
        snap_end_offset: u64,
    },
}

struct Sub {
    tx: mpsc::Sender<ServerMsg>,
    phase: Phase,
}

#[derive(Default)]
struct Subs {
    by_session: HashMap<String, HashMap<u64, Sub>>,
    lagged: HashMap<u64, HashSet<String>>,
}

impl Subs {
    fn drop_conns(&mut self, session_id: &str, lagged: &[u64], dead: &[u64]) {
        if lagged.is_empty() && dead.is_empty() {
            return;
        }
        if let Some(map) = self.by_session.get_mut(session_id) {
            for c in lagged.iter().chain(dead.iter()) {
                map.remove(c);
            }
            if map.is_empty() {
                self.by_session.remove(session_id);
            }
        }
        for &c in lagged {
            self.lagged
                .entry(c)
                .or_default()
                .insert(session_id.to_string());
        }
    }

    fn count(&self) -> usize {
        self.by_session.values().map(HashMap::len).sum()
    }
}

/// Phone terminal mirrors plus the "which sessions printed something" set used for attention.
pub struct MobileMirror {
    sessions: Arc<dyn LocalSessions>,
    subs: Mutex<Subs>,
    sub_count: AtomicUsize,
    /// Set while at least one phone is connected: only then output marks sessions dirty.
    tracking: AtomicBool,
    dirty: Mutex<HashSet<String>>,
}

impl MobileMirror {
    pub fn new(sessions: Arc<dyn LocalSessions>) -> Arc<Self> {
        Arc::new(Self {
            sessions,
            subs: Mutex::new(Subs::default()),
            sub_count: AtomicUsize::new(0),
            tracking: AtomicBool::new(false),
            dirty: Mutex::new(HashSet::new()),
        })
    }

    pub fn sessions(&self) -> &Arc<dyn LocalSessions> {
        &self.sessions
    }

    pub fn set_tracking(&self, on: bool) {
        self.tracking.store(on, Ordering::Release);
        if !on {
            self.dirty.lock().unwrap_or_else(|e| e.into_inner()).clear();
        }
    }

    /// Sessions that produced output since the last call.
    pub fn take_dirty(&self) -> HashSet<String> {
        std::mem::take(&mut *self.dirty.lock().unwrap_or_else(|e| e.into_inner()))
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, Subs> {
        self.subs.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn sync_count(&self, subs: &Subs) {
        self.sub_count.store(subs.count(), Ordering::Release);
    }

    /// Ids of the sessions `conn_id` currently mirrors.
    pub fn subscribed_sessions(&self) -> HashSet<String> {
        self.lock().by_session.keys().cloned().collect()
    }

    /// Starts (or restarts, with a fresh snapshot) mirroring `session_id` for `conn_id`.
    pub async fn subscribe(&self, conn_id: u64, tx: mpsc::Sender<ServerMsg>, session_id: &str) {
        let target = self
            .sessions
            .list_sessions()
            .into_iter()
            .find(|s| s.id == session_id && s.status != SessionStatus::Exited);
        let Some(session) = target else {
            self.unsubscribe(conn_id, session_id);
            let _ = tx.try_send(ServerMsg::SessionGone {
                session_id: session_id.to_string(),
            });
            return;
        };

        let (cols, rows) = self
            .sessions
            .pty_size(session_id)
            .unwrap_or((DEFAULT_COLS, DEFAULT_ROWS));

        // A sleeping session has no PTY: empty snapshot, then live output once it is woken.
        if session.status == SessionStatus::Sleeping || !self.sessions.is_pty_alive(session_id) {
            let snapshot = ServerMsg::Snapshot {
                session_id: session_id.to_string(),
                generation: 0,
                end_offset: 0,
                data_b64: String::new(),
                cols,
                rows,
            };
            let mut subs = self.lock();
            if let Some(set) = subs.lagged.get_mut(&conn_id) {
                set.remove(session_id);
            }
            if tx.try_send(snapshot).is_ok() {
                subs.by_session
                    .entry(session_id.to_string())
                    .or_default()
                    .insert(
                        conn_id,
                        Sub {
                            tx,
                            phase: Phase::Live {
                                snap_generation: 0,
                                snap_end_offset: 0,
                            },
                        },
                    );
            }
            self.sync_count(&subs);
            return;
        }

        {
            let mut subs = self.lock();
            if let Some(set) = subs.lagged.get_mut(&conn_id) {
                set.remove(session_id);
            }
            subs.by_session
                .entry(session_id.to_string())
                .or_default()
                .insert(
                    conn_id,
                    Sub {
                        tx: tx.clone(),
                        phase: Phase::Buffering(Vec::new()),
                    },
                );
            self.sync_count(&subs);
        }

        let (bytes, pos) = self
            .sessions
            .get_scrollback_tail_with_pos(session_id, SNAPSHOT_SOURCE_MAX_BYTES);
        let payload = if bytes.len() > COMPACT_SNAPSHOT_THRESHOLD_BYTES {
            tokio::task::spawn_blocking(move || compact_snapshot_bytes(&bytes, cols, rows))
                .await
                .unwrap_or_default()
        } else {
            bytes
        };
        let snapshot = ServerMsg::Snapshot {
            session_id: session_id.to_string(),
            generation: pos.generation,
            end_offset: pos.end_offset,
            data_b64: BASE64.encode(&payload),
            cols,
            rows,
        };

        let mut subs = self.lock();
        let Some(entry) = subs
            .by_session
            .get_mut(session_id)
            .and_then(|m| m.get_mut(&conn_id))
        else {
            return;
        };
        let buffered = match &mut entry.phase {
            Phase::Buffering(buf) => std::mem::take(buf),
            Phase::Live { .. } => return,
        };
        match entry.tx.try_send(snapshot) {
            Ok(()) => {
                entry.phase = Phase::Live {
                    snap_generation: pos.generation,
                    snap_end_offset: pos.end_offset,
                };
                for (chunk_pos, msg) in buffered {
                    if chunk_pos.generation != pos.generation || chunk_pos.end_offset > pos.end_offset
                    {
                        match entry.tx.try_send(msg) {
                            Ok(()) => {}
                            Err(mpsc::error::TrySendError::Full(_)) => {
                                subs.drop_conns(session_id, &[conn_id], &[]);
                                break;
                            }
                            Err(mpsc::error::TrySendError::Closed(_)) => {
                                subs.drop_conns(session_id, &[], &[conn_id]);
                                break;
                            }
                        }
                    }
                }
            }
            Err(mpsc::error::TrySendError::Full(_)) => {
                subs.drop_conns(session_id, &[conn_id], &[]);
            }
            Err(mpsc::error::TrySendError::Closed(_)) => {
                subs.drop_conns(session_id, &[], &[conn_id]);
            }
        }
        self.sync_count(&subs);
    }

    pub fn unsubscribe(&self, conn_id: u64, session_id: &str) {
        let mut subs = self.lock();
        if let Some(set) = subs.lagged.get_mut(&conn_id) {
            set.remove(session_id);
        }
        if let Some(map) = subs.by_session.get_mut(session_id) {
            map.remove(&conn_id);
            if map.is_empty() {
                subs.by_session.remove(session_id);
            }
        }
        self.sync_count(&subs);
    }

    /// Forgets every subscription of a closed connection.
    pub fn remove_conn(&self, conn_id: u64) {
        let mut subs = self.lock();
        subs.lagged.remove(&conn_id);
        subs.by_session.retain(|_, map| {
            map.remove(&conn_id);
            !map.is_empty()
        });
        self.sync_count(&subs);
    }

    /// Sessions that `conn_id` must re-subscribe because it fell behind.
    pub fn take_lagged(&self, conn_id: u64) -> Vec<String> {
        self.lock()
            .lagged
            .remove(&conn_id)
            .map(|s| s.into_iter().collect())
            .unwrap_or_default()
    }

    /// Ends every mirror of `session_id` with `sessionGone` (the session was closed).
    pub fn session_gone(&self, session_id: &str) {
        let removed: Vec<mpsc::Sender<ServerMsg>> = {
            let mut subs = self.lock();
            for set in subs.lagged.values_mut() {
                set.remove(session_id);
            }
            let removed = subs
                .by_session
                .remove(session_id)
                .map(|m| m.into_values().map(|s| s.tx).collect())
                .unwrap_or_default();
            self.sync_count(&subs);
            removed
        };
        for tx in removed {
            let _ = tx.try_send(ServerMsg::SessionGone {
                session_id: session_id.to_string(),
            });
        }
    }

    /// `(conn_id, tx)` of every mirror of `session_id` (to re-subscribe after a wake).
    pub fn subscribers_of(&self, session_id: &str) -> Vec<(u64, mpsc::Sender<ServerMsg>)> {
        self.lock()
            .by_session
            .get(session_id)
            .map(|m| m.iter().map(|(&c, s)| (c, s.tx.clone())).collect())
            .unwrap_or_default()
    }

    #[cfg(test)]
    pub fn subscriber_count(&self) -> usize {
        self.sub_count.load(Ordering::Acquire)
    }
}

impl SessionTap for MobileMirror {
    fn on_output(&self, session_id: &str, data: &[u8], pos: StreamPos) {
        if self.tracking.load(Ordering::Acquire) {
            let mut dirty = self.dirty.lock().unwrap_or_else(|e| e.into_inner());
            if !dirty.contains(session_id) {
                dirty.insert(session_id.to_string());
            }
        }
        if self.sub_count.load(Ordering::Acquire) == 0 {
            return;
        }
        let mut subs = self.lock();
        let Some(map) = subs.by_session.get_mut(session_id) else {
            return;
        };
        let mut lagged = Vec::new();
        let mut dead = Vec::new();
        let mut encoded: Option<ServerMsg> = None;
        for (&conn_id, entry) in map.iter_mut() {
            if let Phase::Live {
                snap_generation,
                snap_end_offset,
            } = entry.phase
            {
                if pos.generation == snap_generation && pos.end_offset <= snap_end_offset {
                    continue;
                }
            }
            let msg = encoded
                .get_or_insert_with(|| ServerMsg::Output {
                    session_id: session_id.to_string(),
                    generation: pos.generation,
                    end_offset: pos.end_offset,
                    data_b64: BASE64.encode(data),
                })
                .clone();
            match &mut entry.phase {
                Phase::Buffering(buf) => buf.push((pos, msg)),
                Phase::Live { .. } => match entry.tx.try_send(msg) {
                    Ok(()) => {}
                    Err(mpsc::error::TrySendError::Full(_)) => lagged.push(conn_id),
                    Err(mpsc::error::TrySendError::Closed(_)) => dead.push(conn_id),
                },
            }
        }
        if !lagged.is_empty() || !dead.is_empty() {
            subs.drop_conns(session_id, &lagged, &dead);
            self.sync_count(&subs);
        }
    }

    fn on_resize(&self, session_id: &str, cols: u16, rows: u16) {
        if self.sub_count.load(Ordering::Acquire) == 0 {
            return;
        }
        let mut subs = self.lock();
        let Some(map) = subs.by_session.get_mut(session_id) else {
            return;
        };
        let mut lagged = Vec::new();
        let mut dead = Vec::new();
        for (&conn_id, entry) in map.iter_mut() {
            if let Phase::Live { .. } = entry.phase {
                match entry.tx.try_send(ServerMsg::Resize {
                    session_id: session_id.to_string(),
                    cols,
                    rows,
                }) {
                    Ok(()) => {}
                    Err(mpsc::error::TrySendError::Full(_)) => lagged.push(conn_id),
                    Err(mpsc::error::TrySendError::Closed(_)) => dead.push(conn_id),
                }
            }
        }
        if !lagged.is_empty() || !dead.is_empty() {
            subs.drop_conns(session_id, &lagged, &dead);
            self.sync_count(&subs);
        }
    }
}

/// Forwards PTY output/resize to several taps (the team hub and the phone mirrors).
pub struct FanoutTap(pub Vec<Arc<dyn SessionTap>>);

impl SessionTap for FanoutTap {
    fn on_output(&self, session_id: &str, data: &[u8], pos: StreamPos) {
        for tap in &self.0 {
            tap.on_output(session_id, data, pos);
        }
    }

    fn on_resize(&self, session_id: &str, cols: u16, rows: u16) {
        for tap in &self.0 {
            tap.on_resize(session_id, cols, rows);
        }
    }
}
