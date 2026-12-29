import assert from "node:assert/strict";
import test from "node:test";
import { format } from "../src/i18n/core.ts";
import { en } from "../src/i18n/en.ts";
import { es } from "../src/i18n/es.ts";
import {
  buildAttentionNotification,
  buildPrWatchNotification,
  classifyAttention,
  createAttentionBatcher,
  isSessionInView,
  type AttentionItem,
  type AttentionTranslator,
} from "../src/lib/attentionNotifications.ts";
import { MIN_WORKING_MS } from "../src/lib/completionSound.ts";

const tEs: AttentionTranslator = (key, vars) => format(es[key], vars);

test("classifyAttention: finished needs a real work turn", () => {
  assert.equal(classifyAttention("working", "idle", MIN_WORKING_MS), "finished");
  assert.equal(classifyAttention("working", "idle", MIN_WORKING_MS - 1), null);
  assert.equal(classifyAttention("idle", "idle", 10_000), null);
  assert.equal(classifyAttention(null, "idle", 10_000), null);
});

test("classifyAttention: blocked on any observed transition into a prompt", () => {
  assert.equal(classifyAttention("working", "blocked", 0), "blocked");
  assert.equal(classifyAttention("idle", "blocked", 0), "blocked");
  // A pane that mounts already showing a prompt, or a repeated reading, stays quiet.
  assert.equal(classifyAttention(null, "blocked", 0), null);
  assert.equal(classifyAttention("blocked", "blocked", 0), null);
  assert.equal(classifyAttention("blocked", "idle", 5_000), null);
});

test("isSessionInView: only the focused, selected local session counts as seen", () => {
  const view = { windowFocused: true, activeSessionId: "a", remoteSelected: false };
  assert.equal(isSessionInView(view, "a"), true);
  assert.equal(isSessionInView(view, "b"), false);
  assert.equal(isSessionInView({ ...view, windowFocused: false }, "a"), false);
  assert.equal(isSessionInView({ ...view, remoteSelected: true }, "a"), false);
});

test("isSessionInView: every pane of the split view counts as seen", () => {
  const view = {
    windowFocused: true,
    activeSessionId: "a",
    remoteSelected: false,
    visibleSessionIds: ["a", "b"],
  };
  assert.equal(isSessionInView(view, "b"), true);
  assert.equal(isSessionInView(view, "c"), false);
  assert.equal(isSessionInView({ ...view, windowFocused: false }, "b"), false);
  assert.equal(isSessionInView({ ...view, remoteSelected: true }, "b"), false);
});

test("single notifications use the agent and session title", () => {
  const blocked = buildAttentionNotification([
    { sessionId: "s", kind: "blocked", agentLabel: "Claude", title: "portafolio" },
  ]);
  assert.equal(blocked?.title, "Claude · portafolio needs your input");
  assert.equal(blocked?.body, en["notify.blocked.body"]);
  const finished = buildAttentionNotification([
    { sessionId: "s", kind: "finished", agentLabel: "Claude", title: "portafolio" },
  ]);
  assert.equal(finished?.title, "Claude · portafolio finished");
  assert.equal(finished?.body, en["notify.finished.body"]);
  assert.equal(buildAttentionNotification([]), null);
});

test("notifications localize with the provided translator (Spanish)", () => {
  const blocked = buildAttentionNotification(
    [{ sessionId: "s", kind: "blocked", agentLabel: "Claude", title: "portafolio" }],
    tEs,
  );
  assert.equal(blocked?.title, "Claude · portafolio necesita tu respuesta");
  assert.equal(blocked?.body, es["notify.blocked.body"]);

  const mixed = buildAttentionNotification(
    [
      { sessionId: "a", kind: "finished", agentLabel: "Codex", title: "api" },
      { sessionId: "b", kind: "blocked", agentLabel: "Claude", title: "web" },
    ],
    tEs,
  );
  assert.equal(mixed?.title, "2 agentes necesitan tu atención");
  assert.deepEqual(mixed?.body.split("\n"), [
    "Claude · web necesita tu respuesta",
    "Codex · api terminó",
  ]);
});

test("grouped notifications summarize and list blocked sessions first", () => {
  const mixed = buildAttentionNotification([
    { sessionId: "a", kind: "finished", agentLabel: "Codex", title: "api" },
    { sessionId: "b", kind: "blocked", agentLabel: "Claude", title: "web" },
  ]);
  assert.equal(mixed?.title, "2 agents need your attention");
  assert.deepEqual(mixed?.body.split("\n"), [
    "Claude · web needs your input",
    "Codex · api finished",
  ]);
  const allBlocked = buildAttentionNotification([
    { sessionId: "a", kind: "blocked", agentLabel: "Codex", title: "api" },
    { sessionId: "b", kind: "blocked", agentLabel: "Claude", title: "web" },
  ]);
  assert.equal(allBlocked?.title, "2 agents need your input");
});

function fakeClock() {
  let t = 0;
  const timers: { at: number; fn: () => void; id: number }[] = [];
  let nextId = 1;
  return {
    now: () => t,
    setTimer: (fn: () => void, ms: number) => {
      const id = nextId++;
      timers.push({ at: t + ms, fn, id });
      return id;
    },
    clearTimer: (id: unknown) => {
      const i = timers.findIndex((x) => x.id === id);
      if (i >= 0) timers.splice(i, 1);
    },
    advance(ms: number) {
      t += ms;
      for (const timer of [...timers].sort((a, b) => a.at - b.at)) {
        if (timer.at <= t) {
          timers.splice(timers.indexOf(timer), 1);
          timer.fn();
        }
      }
    },
  };
}

function setup(windowMs = 1000, cooldownMs = 10_000) {
  const clock = fakeClock();
  const flushed: AttentionItem[][] = [];
  const batcher = createAttentionBatcher({
    windowMs,
    cooldownMs,
    now: clock.now,
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
    onFlush: (items) => flushed.push(items),
  });
  return { clock, flushed, batcher };
}

test("batcher groups transitions that land together into one flush", () => {
  const { clock, flushed, batcher } = setup();
  batcher.push({ sessionId: "a", kind: "finished" });
  clock.advance(400);
  batcher.push({ sessionId: "b", kind: "blocked" });
  assert.equal(flushed.length, 0);
  clock.advance(600);
  assert.deepEqual(flushed, [[
    { sessionId: "a", kind: "finished" },
    { sessionId: "b", kind: "blocked" },
  ]]);
});

test("batcher keeps one entry per session (latest transition wins)", () => {
  const { clock, flushed, batcher } = setup();
  batcher.push({ sessionId: "a", kind: "finished" });
  batcher.push({ sessionId: "a", kind: "blocked" });
  clock.advance(1000);
  assert.deepEqual(flushed, [[{ sessionId: "a", kind: "blocked" }]]);
});

test("batcher cooldown stops a flapping session from repeating the same reason", () => {
  const { clock, flushed, batcher } = setup(1000, 10_000);
  batcher.push({ sessionId: "a", kind: "blocked" });
  clock.advance(1000);
  batcher.push({ sessionId: "a", kind: "blocked" }); // flapped back within the cooldown
  batcher.push({ sessionId: "a", kind: "finished" }); // a different reason is still news
  clock.advance(1000);
  clock.advance(20_000);
  batcher.push({ sessionId: "a", kind: "blocked" }); // cooldown over
  clock.advance(1000);
  assert.deepEqual(flushed, [
    [{ sessionId: "a", kind: "blocked" }],
    [{ sessionId: "a", kind: "finished" }],
    [{ sessionId: "a", kind: "blocked" }],
  ]);
});

test("forget drops a queued session; dispose cancels the pending flush", () => {
  const { clock, flushed, batcher } = setup();
  batcher.push({ sessionId: "a", kind: "finished" });
  batcher.push({ sessionId: "b", kind: "finished" });
  batcher.forget("a");
  clock.advance(1000);
  assert.deepEqual(flushed, [[{ sessionId: "b", kind: "finished" }]]);

  batcher.push({ sessionId: "c", kind: "blocked" });
  batcher.dispose();
  clock.advance(5000);
  assert.equal(flushed.length, 1);
});

test("buildPrWatchNotification: follows the interface language", () => {
  const ready = { kind: "ready", number: 21, attempts: 2, sessionId: "a" } as const;
  const exhausted = { ...ready, kind: "exhausted" } as const;
  assert.deepEqual(buildPrWatchNotification(ready, tEs), {
    title: "El PR #21 está listo",
    body: "Todos los checks pasaron y no quedan comentarios de revisión abiertos.",
  });
  assert.deepEqual(buildPrWatchNotification(exhausted, tEs), {
    title: "El PR #21 sigue fallando",
    body: "Velox ya usó sus 2 intentos automáticos. Ábrelo para revisarlo.",
  });
  assert.equal(buildPrWatchNotification(ready).title, "PR #21 is ready");
  assert.equal(buildPrWatchNotification(exhausted).title, "PR #21 is still failing");
});
