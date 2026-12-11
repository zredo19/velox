import assert from "node:assert/strict";
import test from "node:test";
import {
  PTY_FRAME_HEADER_LEN,
  decodePtyFrame,
  encodePtyFrame,
  takeUnwritten,
  type StreamCursor,
} from "../src/lib/ptyFrame.ts";

const enc = new TextEncoder();
const dec = new TextDecoder();

test("decodes the little-endian header written by the Rust side", () => {
  // generation = 0x0102030405060708 does not fit 2^53; use one that does but spans both halves.
  const frame = new Uint8Array(PTY_FRAME_HEADER_LEN + 2);
  const view = new DataView(frame.buffer);
  view.setUint32(0, 7, true); // generation lo
  view.setUint32(4, 1, true); // generation hi
  view.setUint32(8, 300, true); // end_offset lo
  view.setUint32(12, 0, true);
  frame.set(enc.encode("hi"), PTY_FRAME_HEADER_LEN);

  const chunk = decodePtyFrame(frame.buffer);
  assert.equal(chunk.generation, 2 ** 32 + 7);
  assert.equal(chunk.endOffset, 300);
  assert.equal(dec.decode(chunk.data), "hi");
});

test("payload is a zero-copy view into the frame", () => {
  const frame = encodePtyFrame(3, 5, enc.encode("hello"));
  const chunk = decodePtyFrame(frame);
  assert.equal(chunk.data.buffer, frame.buffer);
  assert.equal(chunk.data.byteOffset, PTY_FRAME_HEADER_LEN);
});

test("encode/decode round-trips, including an empty payload and a sub-array input", () => {
  const empty = decodePtyFrame(encodePtyFrame(9, 0, new Uint8Array(0)));
  assert.deepEqual([empty.generation, empty.endOffset, empty.data.length], [9, 0, 0]);

  const big = 2 ** 40 + 123;
  const framed = encodePtyFrame(1, big, enc.encode("abc"));
  const padded = new Uint8Array(framed.length + 4);
  padded.set(framed, 4);
  const chunk = decodePtyFrame(padded.subarray(4));
  assert.equal(chunk.endOffset, big);
  assert.equal(dec.decode(chunk.data), "abc");
});

test("rejects frames shorter than the header", () => {
  assert.throws(() => decodePtyFrame(new Uint8Array(15)), RangeError);
});

function chunk(generation: number, endOffset: number, text: string) {
  return { generation, endOffset, data: enc.encode(text) };
}

test("live chunks already covered by the snapshot are skipped or trimmed", () => {
  // Snapshot covered "hello wor" (end 9).
  const cursor: StreamCursor = { generation: 4, writtenEnd: 9 };
  assert.equal(takeUnwritten(cursor, chunk(4, 5, "hello")), null);
  const tail = takeUnwritten(cursor, chunk(4, 11, "world"));
  assert.equal(dec.decode(tail!), "ld");
  assert.equal(cursor.writtenEnd, 11);
  assert.equal(dec.decode(takeUnwritten(cursor, chunk(4, 12, "!"))!), "!");
});

test("a respawned PTY restarts the stream; late chunks from the old one are dropped", () => {
  const cursor: StreamCursor = { generation: 4, writtenEnd: 500 };
  assert.equal(dec.decode(takeUnwritten(cursor, chunk(5, 3, "new"))!), "new");
  assert.deepEqual(cursor, { generation: 5, writtenEnd: 3 });
  assert.equal(takeUnwritten(cursor, chunk(4, 600, "old")), null);
  assert.deepEqual(cursor, { generation: 5, writtenEnd: 3 });
});

test("subscribe-first race: pending chunks replay in order after hydration", () => {
  // Chunks that arrived while the snapshot was being fetched, some overlapping it.
  const pending = [chunk(2, 3, "abc"), chunk(2, 6, "def"), chunk(2, 9, "ghi")];
  const cursor: StreamCursor = { generation: 2, writtenEnd: 5 }; // snapshot = "abcde"
  const out = pending.map((c) => takeUnwritten(cursor, c)).filter((b) => b !== null);
  assert.equal(out.map((b) => dec.decode(b!)).join(""), "fghi");
});
