//! Binary PTY frame shared with the frontend (`src/lib/ptyFrame.ts`):
//! `generation: u64 LE | end_offset: u64 LE | raw PTY bytes`.
//!
//! Used for the scrollback snapshot, which is returned as a raw IPC response (no base64, no
//! JSON). Live output stays on the `pty-output` event: measured on WebView2, Tauri channels
//! deliver every binary message of 1 KiB or more through a separate `fetch` round trip, which
//! costs more than evaluating a base64 event for the 1-32 KiB chunks agents usually emit.

use crate::pty::manager::StreamPos;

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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn frame_has_little_endian_header_then_bytes() {
        let pos = StreamPos {
            generation: 0x0102_0304_0506_0708,
            end_offset: 300,
        };
        let frame = encode_frame(pos, b"hi");
        assert_eq!(frame.len(), FRAME_HEADER_LEN + 2);
        assert_eq!(&frame[..8], &[8, 7, 6, 5, 4, 3, 2, 1]);
        assert_eq!(u64::from_le_bytes(frame[8..16].try_into().unwrap()), 300);
        assert_eq!(&frame[16..], b"hi");
    }

    #[test]
    fn empty_snapshot_still_carries_header() {
        let pos = StreamPos {
            generation: 0,
            end_offset: 0,
        };
        assert_eq!(encode_frame(pos, b"").len(), FRAME_HEADER_LEN);
    }
}
