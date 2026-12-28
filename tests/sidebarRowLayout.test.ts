import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { compactBranchLabel, profileInitial, profileTone } from "../src/lib/sidebarRowLayout.ts";

describe("compactBranchLabel", () => {
  it("drops the conventional type prefix", () => {
    assert.equal(compactBranchLabel("feat/ronda5-integracion"), "ronda5-integracion");
    assert.equal(compactBranchLabel("velox/demo-changes"), "demo-changes");
    assert.equal(compactBranchLabel("perf/token-bucket"), "token-bucket");
  });
  it("keeps the last segment of nested branches", () => {
    assert.equal(compactBranchLabel("rodo/experimentos/aurora"), "aurora");
  });
  it("leaves plain branches alone", () => {
    assert.equal(compactBranchLabel("main"), "main");
    assert.equal(compactBranchLabel("  main  "), "main");
    assert.equal(compactBranchLabel("feat/"), "feat/");
  });
});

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
