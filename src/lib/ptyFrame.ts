/**
 * PTY output chunks. The scrollback snapshot arrives as a raw binary frame with this layout,
 * mirrored by `src-tauri/src/session/frame.rs`:
 *   bytes 0..8   generation  (u64 little-endian)
 *   bytes 8..16  end_offset  (u64 little-endian)
 *   bytes 16..   raw PTY bytes
 */
export interface PtyChunk {
  /** PTY spawn generation; changes when the session is respawned. */
  generation: number;
  /** Byte offset just past this chunk in the PTY stream. */
  endOffset: number;
  data: Uint8Array;
}

export const PTY_FRAME_HEADER_LEN = 16;

const TWO_POW_32 = 2 ** 32;

function readU64(view: DataView, offset: number): number {
  // Two u32 halves instead of getBigUint64: no BigInt allocation per chunk. Values stay far
  // below 2^53 (a stream offset that large would be ~9 PB of terminal output).
  return view.getUint32(offset + 4, true) * TWO_POW_32 + view.getUint32(offset, true);
}

/** Decodes a frame without copying the payload (`data` is a view into `buf`). */
export function decodePtyFrame(buf: ArrayBuffer | Uint8Array): PtyChunk {
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  if (bytes.byteLength < PTY_FRAME_HEADER_LEN) {
    throw new RangeError(`PTY frame too short: ${bytes.byteLength} bytes`);
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, PTY_FRAME_HEADER_LEN);
  return {
    generation: readU64(view, 0),
    endOffset: readU64(view, 8),
    data: bytes.subarray(PTY_FRAME_HEADER_LEN),
  };
}

/** Inverse of `decodePtyFrame` (used by the dev mock and tests). */
export function encodePtyFrame(generation: number, endOffset: number, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(PTY_FRAME_HEADER_LEN + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, generation % TWO_POW_32, true);
  view.setUint32(4, Math.floor(generation / TWO_POW_32), true);
  view.setUint32(8, endOffset % TWO_POW_32, true);
  view.setUint32(12, Math.floor(endOffset / TWO_POW_32), true);
  out.set(data, PTY_FRAME_HEADER_LEN);
  return out;
}

/**
 * Stream position bookkeeping shared by live chunks and the scrollback snapshot: returns the
 * part of `chunk` not yet written (or null), and updates the cursor. Handles respawns (a newer
 * generation restarts at offset 0), stale chunks from a killed PTY and overlap with a snapshot.
 */
export interface StreamCursor {
  generation: number;
  writtenEnd: number;
}

export function takeUnwritten(cursor: StreamCursor, chunk: PtyChunk): Uint8Array | null {
  if (chunk.generation < cursor.generation) return null; // late chunk from a previous, killed PTY
  if (chunk.generation !== cursor.generation) {
    // The PTY was respawned under this session id: a new stream starts at offset 0.
    cursor.generation = chunk.generation;
    cursor.writtenEnd = 0;
  }
  if (chunk.endOffset <= cursor.writtenEnd) return null; // already written (e.g. in the snapshot)
  let bytes = chunk.data;
  const start = chunk.endOffset - bytes.length;
  if (start < cursor.writtenEnd) bytes = bytes.subarray(cursor.writtenEnd - start);
  cursor.writtenEnd = chunk.endOffset;
  return bytes.length > 0 ? bytes : null;
}
