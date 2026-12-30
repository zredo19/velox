import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { isScrimOpen, openScrim, subscribeScrim } from "../src/lib/scrim.ts";

describe("scrim", () => {
  it("reports only the first opening and the last closing, and ignores a second close", () => {
    const seen: boolean[] = [];
    const stop = subscribeScrim(() => seen.push(isScrimOpen()));
    const settings = openScrim();
    const dialog = openScrim();
    dialog();
    dialog();
    assert.equal(isScrimOpen(), true, "Settings is still open");
    settings();
    assert.equal(isScrimOpen(), false);
    stop();
    openScrim()();
    assert.deepEqual(seen, [true, false]);
  });
});
