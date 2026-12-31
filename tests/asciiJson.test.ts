import { it } from "node:test";
import assert from "node:assert/strict";
import { asciiJson } from "../src/lib/asciiJson.ts";

it("writes any file name with ASCII only, and it reads back the same", () => {
  for (const name of ["chime.mp3", "Canción ñandú.mp3", 'a "b" \\ c.wav', "🔔 音.ogg"]) {
    const sent = asciiJson(name);
    assert.match(sent, /^[\x20-\x7e]+$/);
    assert.equal(JSON.parse(sent), name);
  }
});
