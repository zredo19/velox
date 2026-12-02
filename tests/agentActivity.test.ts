import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  createActivityStabilizer,
  detectActivity,
} from "../src/lib/agentActivity.ts";
import {
  MIN_WORKING_MS,
  shouldMarkSessionCompleted,
  shouldPlayCompletionSound,
} from "../src/lib/completionSound.ts";

const RULE = "─".repeat(64);

describe("detectActivity (agy)", () => {
  it("stays working when thinking summary starts with non-ing words", () => {
    const lines = [
      "152.9k in | 19.2k out | 15.3k thinking",
      "● Read(src/lib/agentActivity.ts) (ctrl+o to expand)",
      "⢿  Let me inspect the detector before making any edits.",
      RULE,
      ">",
      RULE,
      "esc to cancel                                     Gemini 4 Neon · xhigh",
    ];
    assert.equal(detectActivity("agy", "", lines), "working");
  });

  it("stays working when spinner is temporarily absent but footer shows esc to cancel", () => {
    const lines = [
      "● Bash(cargo test) (ctrl+o to expand)",
      "  running 42 tests...",
      RULE,
      ">",
      RULE,
      "esc to cancel                                     Gemini 4 Neon · xhigh",
    ];
    assert.equal(detectActivity("agy", "", lines), "working");
  });

  it("stays working with a Tip line between braille spinner and prompt rule", () => {
    const lines = [
      "● Edit(src/themes/shared/sceneLoop.ts) (ctrl+o to expand)",
      "⣾  First, check frame timing when the window loses focus.",
      "└ Tip: Use /fork to branch the conversation from an earlier point.",
      RULE,
      ">",
      RULE,
    ];
    assert.equal(detectActivity("agy", "", lines), "working");
  });

  it("stays working while background tasks remain active even after main turn pauses", () => {
    const lines = [
      "Background build started; waiting for completion.",
      RULE,
      ">",
      RULE,
      "  ● [23:26:20] pnpm build ... running",
      "  ● [23:25:35] cargo test ... running",
      RULE,
      "? for shortcuts                   Gemini 4 Neon · xhigh · 2 task(s) · /tasks",
    ];
    assert.equal(detectActivity("agy", "", lines), "working");
  });

  it("stays working while background subagents are active in footer", () => {
    const lines = [
      "Delegated codebase audit to subagent.",
      RULE,
      ">",
      RULE,
      "? for shortcuts                   Gemini 4 Neon · xhigh · 1 subagent(s)",
    ];
    assert.equal(detectActivity("agy", "", lines), "working");
  });

  it("detects blocked dialogs ahead of working cues", () => {
    const permission = [
      "Requesting permission for: run_command",
      "Do you want to proceed?",
      "  1. Yes",
      "  2. No",
      RULE,
      "esc to cancel · enter to confirm",
    ];
    assert.equal(detectActivity("agy", "", permission), "blocked");

    const nav = [
      "Do you trust the contents of this project?",
      "> Yes, I trust this folder",
      "  ↑/↓ Navigate · enter Confirm",
    ];
    assert.equal(detectActivity("agy", "", nav), "blocked");
  });

  it("returns null on partial TUI redraws or expanded output without a prompt box", () => {
    const redraw = [
      "● Bash(cargo test)",
      "  Compiling velox v0.1.0",
      "  Finished test profile",
    ];
    assert.equal(detectActivity("agy", "", redraw), null);
  });

  it("reports idle ONLY when the prompt box is mounted with zero active cues (even with old braille text in history)", () => {
    const idleScreen = [
      "⢿  Quoted example of a spinner from earlier in the chat",
      "Done with all changes.",
      "Line 2 of summary.",
      "Line 3 of summary.",
      "Line 4 of summary.",
      "Everything passes cleanly.",
      RULE,
      ">",
      RULE,
      "? for shortcuts                                   Gemini 4 Neon · xhigh",
    ];
    assert.equal(detectActivity("agy", "", idleScreen), "idle");
  });
});

describe("createActivityStabilizer + completion gating (agy)", () => {
  it("suppresses chime and green indicator during intermediate pauses, hook delays, and redraws", () => {
    const stab = createActivityStabilizer("agy");
    const events: string[] = [];

    // Start working at t=0
    assert.equal(stab.push("working", 0, 0), "working");
    events.push("working");

    // Intermediate 1.5s pause between tool calls / PreInvocation hook (3 idle ticks = 1500ms)
    assert.equal(stab.push("idle", 500, 100), null);
    assert.equal(stab.push("idle", 1000, 100), null);
    assert.equal(stab.push("idle", 1500, 100), null);

    // Resumes working before reaching 4 contiguous idle ticks
    assert.equal(stab.push("working", 1800, 1750), null);
    assert.equal(stab.current, "working");

    // Indeterminate TUI redraw (null) resets any partial idle streak
    assert.equal(stab.push("idle", 2300, 2000), null);
    assert.equal(stab.push("idle", 2800, 2000), null);
    assert.equal(stab.push(null, 3300, 2000), null);
    assert.equal(stab.push("idle", 3800, 2000), null);
    assert.equal(stab.push("idle", 4300, 2000), null);
    assert.equal(stab.push("idle", 4800, 2000), null);

    // Active streaming writes keep resetting quiet window even if screen reads idle
    assert.equal(stab.push("idle", 5300, 5200), null);
    assert.equal(stab.current, "working");
    assert.deepEqual(events, ["working"]);
  });

  it("fires idle (chime + green indicator) once agy is truly quiet and stably idle", () => {
    const stab = createActivityStabilizer("agy");
    assert.equal(stab.push("working", 0, 0), "working");

    // Last PTY write at t=3000; screen cleanly idle afterwards
    assert.equal(stab.push("idle", 3500, 3000), null);
    assert.equal(stab.push("idle", 4000, 3000), null);
    assert.equal(stab.push("idle", 4500, 3000), null);
    const settled = stab.push("idle", 5000, 3000);
    assert.equal(settled, "idle");

    const workedMs = 5000;
    assert.ok(workedMs >= MIN_WORKING_MS);
    assert.equal(shouldPlayCompletionSound("working", settled, workedMs), true);
    assert.equal(shouldMarkSessionCompleted("working", settled, workedMs), true);
  });

  it("reports blocked immediately without marking green completed", () => {
    const stab = createActivityStabilizer("agy");
    assert.equal(stab.push("working", 0, 0), "working");
    const blocked = stab.push("blocked", 2500, 2400);
    assert.equal(blocked, "blocked");
    assert.equal(shouldPlayCompletionSound("working", blocked, 2500), true);
    assert.equal(shouldMarkSessionCompleted("working", blocked, 2500), false);
  });
});
