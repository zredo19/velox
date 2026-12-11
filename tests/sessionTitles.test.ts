import assert from "node:assert/strict";
import test from "node:test";
import {
  cleanAgentTitle,
  stripCopySuffix,
  uniqueSessionTitle,
} from "../src/lib/sessionTitles.ts";

test("uniqueSessionTitle keeps a free name and numbers repeats with #n", () => {
  assert.equal(uniqueSessionTitle("api", ["web"]), "api");
  assert.equal(uniqueSessionTitle("api", ["api"]), "api #2");
  assert.equal(uniqueSessionTitle("api", ["api", "api #2"]), "api #3");
  // First free number, case-insensitive.
  assert.equal(uniqueSessionTitle("API", ["api", "api #3"]), "API #2");
});

test("uniqueSessionTitle never stacks copy markers", () => {
  assert.equal(uniqueSessionTitle("api #2", ["api", "api #2"]), "api #3");
  // Folder names that already contain "(2)" are left alone: "#" is the copy marker.
  assert.equal(uniqueSessionTitle("Nueva carpeta (2)", ["Nueva carpeta (2)"]), "Nueva carpeta (2) #2");
  assert.equal(stripCopySuffix("srdip #12"), "srdip");
  assert.equal(stripCopySuffix("srdip (2)"), "srdip (2)");
});

test("cleanAgentTitle strips status glyphs and keeps the task", () => {
  assert.equal(cleanAgentTitle("✳ Fix login redirect"), "Fix login redirect");
  assert.equal(cleanAgentTitle("⠂ Fix login redirect"), "Fix login redirect");
  assert.equal(cleanAgentTitle("◐ Refactor sidebar"), "Refactor sidebar");
  assert.equal(cleanAgentTitle("Administrator: Build docs"), "Build docs");
});

test("cleanAgentTitle drops titles that add nothing to the row", () => {
  assert.equal(cleanAgentTitle(""), null);
  assert.equal(cleanAgentTitle("✳ Claude Code"), null);
  assert.equal(cleanAgentTitle("Windows PowerShell"), null);
  assert.equal(cleanAgentTitle("C:\\WINDOWS\\system32\\cmd.exe"), null);
  assert.equal(cleanAgentTitle("claude.exe"), null);
  assert.equal(cleanAgentTitle("~/projects/api"), null);
  assert.equal(cleanAgentTitle("✳ portafolio", { sessionTitle: "portafolio #2" }), null);
  assert.equal(cleanAgentTitle("velox", { cwd: "C:\\Users\\me\\velox\\" }), null);
});

test("cleanAgentTitle caps long titles", () => {
  const long = `✳ ${"a".repeat(200)}`;
  const cleaned = cleanAgentTitle(long);
  assert.ok(cleaned);
  assert.equal(cleaned.length, 80);
  assert.ok(cleaned.endsWith("…"));
});
