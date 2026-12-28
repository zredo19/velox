import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { profileInitial, profileTone } from "../src/lib/sidebarRowLayout.ts";

describe("profile marks", () => {
  it("uses the first character, uppercased and unicode-safe", () => {
    assert.equal(profileInitial("trabajo"), "T");
    assert.equal(profileInitial("ñandú"), "Ñ");
    assert.equal(profileInitial("  "), "?");
  });
  it("maps work profiles to the work tone", () => {
    assert.equal(profileTone("trabajo"), "work");
    assert.equal(profileTone("Work"), "work");
    assert.equal(profileTone("personal"), "other");
  });
});
