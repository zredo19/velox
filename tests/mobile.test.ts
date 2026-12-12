import assert from "node:assert/strict";
import test from "node:test";
import { MobileConnection, PairError, type SocketLike } from "../src/mobile/connection.ts";
import { mockPairWithServer, resetMockPairRateLimit } from "../src/mobile/mockServer.ts";
import {
  QUICK_KEYS,
  checkPromptSize,
  clampZoom,
  computeBackoffMs,
  computeFitScale,
  getOrderedQuickKeys,
  getRelativeTime,
  groupSessions,
  type AttentionRecord,
} from "../src/mobile/helpers.ts";
import { mobileEn, mobileEs } from "../src/mobile/i18nStrings.ts";
import {
  defaultSessionViewMode,
  formatReaderLines,
  stripAnsi,
} from "../src/mobile/readerMode.ts";
import {
  MAX_PROMPT_BYTES,
  buildWsUrl,
  concatBytes,
  decodeBase64ToBytes,
  defaultDeviceName,
  encodeBytesToBase64,
  encodeUtf8ToBase64,
  normalizePairCode,
  parsePairHash,
  parseServerMessage,
  type MobileSession,
} from "../src/mobile/protocol.ts";

const placeholders = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();

test("mobile i18n: every English key has a Spanish translation with matching placeholders", () => {
  for (const key of Object.keys(mobileEn) as (keyof typeof mobileEn)[]) {
    const esVal = mobileEs[key];
    assert.ok(esVal && esVal.trim(), `missing mobileEs for ${key}`);
    assert.deepEqual(
      placeholders(esVal),
      placeholders(mobileEn[key]),
      `placeholders differ for ${key}`,
    );
  }
  assert.deepEqual(Object.keys(mobileEs).sort(), Object.keys(mobileEn).sort());
});

test("protocol: base64 UTF-8 and binary codecs round-trip cleanly", () => {
  const sample = "Hola Velox 🚀\x1b[32mOK\x1b[0m\r\n";
  const b64 = encodeUtf8ToBase64(sample);
  const decoded = new TextDecoder().decode(decodeBase64ToBytes(b64));
  assert.equal(decoded, sample);

  const raw = new Uint8Array([0, 3, 27, 127, 128, 255]);
  assert.deepEqual(decodeBase64ToBytes(encodeBytesToBase64(raw)), raw);
  assert.deepEqual(decodeBase64ToBytes(""), new Uint8Array(0));

  const joined = concatBytes([new Uint8Array([1, 2]), new Uint8Array([3, 4, 5])]);
  assert.deepEqual(joined, new Uint8Array([1, 2, 3, 4, 5]));
});

test("protocol: parseServerMessage accepts contract types and rejects junk", () => {
  const hello = parseServerMessage('{"type":"hello","protocol":1,"machineName":"PC-DIP"}');
  assert.deepEqual(hello, { type: "hello", protocol: 1, machineName: "PC-DIP" });

  assert.equal(parseServerMessage("not json"), null);
  assert.equal(parseServerMessage('{"type":"unknownEvent"}'), null);
  assert.equal(parseServerMessage("null"), null);
});

test("protocol: pair hash, code normalization, ws URL, and device name", () => {
  assert.equal(parsePairHash("#pair=k7q2-m9xr"), "K7Q2M9XR");
  assert.equal(parsePairHash("pair=AB12CD34"), "AB12CD34");
  assert.equal(parsePairHash("#other=123"), null);
  assert.equal(parsePairHash(""), null);

  assert.equal(normalizePairCode(" k7q2 m9xr "), "K7Q2M9XR");
  assert.equal(
    buildWsUrl({ protocol: "http:", host: "192.168.1.42:43140" }),
    "ws://192.168.1.42:43140/api/mobile/ws",
  );
  assert.equal(
    buildWsUrl({ protocol: "https:", host: "velox.example.com" }),
    "wss://velox.example.com/api/mobile/ws",
  );

  assert.equal(defaultDeviceName("Mozilla/5.0 (iPhone; CPU iPhone OS 18_0)"), "iPhone");
  assert.equal(defaultDeviceName("Mozilla/5.0 (Linux; Android 15; Pixel 9)"), "Android");
  assert.equal(defaultDeviceName("Desktop Browser"), "Velox Mobile");
});

test("helpers: exponential backoff starts at 1s and caps at 30s", () => {
  assert.equal(computeBackoffMs(0), 1000);
  assert.equal(computeBackoffMs(1), 2000);
  assert.equal(computeBackoffMs(2), 4000);
  assert.equal(computeBackoffMs(3), 8000);
  assert.equal(computeBackoffMs(4), 16000);
  assert.equal(computeBackoffMs(5), 30000);
  assert.equal(computeBackoffMs(12), 30000);
});

function makeSession(overrides: Partial<MobileSession>): MobileSession {
  return {
    id: "s1",
    title: "Session",
    agentKind: "claude",
    activeAgent: "claude",
    status: "idle",
    folder: "velox",
    summary: null,
    leaderId: null,
    worktreeBranch: null,
    cols: 100,
    rows: 32,
    lastActiveAt: "2026-12-11T15:00:00Z",
    ...overrides,
  };
}

test("helpers: groupSessions prioritizes blocked/attention sessions and groups rest by folder", () => {
  const sessions: MobileSession[] = [
    makeSession({ id: "sleep", folder: "docs", status: "sleeping", lastActiveAt: "2026-12-11T15:10:00Z" }),
    makeSession({ id: "work", folder: "velox", status: "running", lastActiveAt: "2026-12-11T15:05:00Z" }),
    makeSession({ id: "blocked", folder: "api", status: "blocked", lastActiveAt: "2026-12-11T15:01:00Z" }),
    makeSession({ id: "done", folder: "api", status: "idle", lastActiveAt: "2026-12-11T15:09:00Z" }),
  ];

  const unread = new Map<string, AttentionRecord>([
    ["done", { sessionId: "done", kind: "finished", title: "Done", at: 1000 }],
  ]);

  const grouped = groupSessions(sessions, unread);
  assert.equal(grouped.attentionCount, 2);
  assert.deepEqual(
    grouped.attention.map((s) => s.id),
    ["blocked", "done"],
  );
  assert.deepEqual(
    grouped.groups.map((g) => g.folder),
    ["velox", "docs"],
  );
});

test("helpers: relative time, zoom scaling, prompt byte limit, and quick keys ordering", () => {
  const now = Date.parse("2026-12-11T15:30:00Z");
  assert.deepEqual(getRelativeTime("2026-12-11T15:29:45Z", now), { key: "sessions.time.now" });
  assert.deepEqual(getRelativeTime("2026-12-11T15:24:00Z", now), {
    key: "sessions.time.minutes",
    count: 6,
  });
  assert.deepEqual(getRelativeTime("2026-12-11T12:30:00Z", now), {
    key: "sessions.time.hours",
    count: 3,
  });
  assert.deepEqual(getRelativeTime("2026-12-09T15:30:00Z", now), {
    key: "sessions.time.days",
    count: 2,
  });

  assert.equal(computeFitScale(390, 780), 0.5);
  assert.equal(computeFitScale(900, 600), 1);
  assert.equal(clampZoom(0.1, 0.5, 2.5), 0.5);
  assert.equal(clampZoom(4.0, 0.5, 2.5), 2.5);

  assert.equal(checkPromptSize("hello").ok, true);
  assert.equal(checkPromptSize("a".repeat(MAX_PROMPT_BYTES + 1)).ok, false);

  assert.equal(QUICK_KEYS.length, 13);
  assert.equal(getOrderedQuickKeys(false)[0].id, "esc");
  assert.equal(getOrderedQuickKeys(true)[0].id, "1");
  assert.equal(getOrderedQuickKeys(true).length, QUICK_KEYS.length);
});

test("MobileConnection: sends auth first, resolves requests, re-subscribes on reconnect, and stops on auth error", async () => {
  const sockets: Array<SocketLike & { sent: string[]; open(): void; receive(msg: unknown): void }> = [];

  const factory = () => {
    const sent: string[] = [];
    const sock: SocketLike & { sent: string[]; open(): void; receive(msg: unknown): void } = {
      readyState: 0,
      sent,
      onopen: null,
      onmessage: null,
      onerror: null,
      onclose: null,
      send(data: string) {
        sent.push(data);
      },
      close(code = 1000, reason = "") {
        (sock as { readyState: number }).readyState = 3;
        sock.onclose?.({ code, reason });
      },
      open() {
        (sock as { readyState: number }).readyState = 1;
        sock.onopen?.();
      },
      receive(msg: unknown) {
        sock.onmessage?.({ data: JSON.stringify(msg) });
      },
    };
    sockets.push(sock);
    return sock;
  };

  const conn = new MobileConnection({
    createSocket: factory,
    wsUrl: () => "ws://127.0.0.1:43140/api/mobile/ws",
  });

  conn.connect("deadbeef", "PC-TEST");
  assert.equal(sockets.length, 1);
  sockets[0].open();

  // First frame MUST be auth.
  assert.deepEqual(JSON.parse(sockets[0].sent[0]), { type: "auth", token: "deadbeef" });
  assert.equal(conn.getSnapshot().state, "authenticating");

  // Server welcomes us.
  sockets[0].receive({ type: "hello", protocol: 1, machineName: "PC-DIP" });
  assert.equal(conn.getSnapshot().state, "connected");
  assert.equal(conn.getSnapshot().machineName, "PC-DIP");

  // Subscribe & sendPrompt request/result correlation.
  conn.subscribe("sess-1");
  assert.deepEqual(JSON.parse(sockets[0].sent[1]), { type: "subscribe", sessionId: "sess-1" });

  const promptPromise = conn.sendPrompt("sess-1", "run tests");
  const reqFrame = JSON.parse(sockets[0].sent[2]);
  assert.equal(reqFrame.type, "sendPrompt");
  assert.equal(reqFrame.sessionId, "sess-1");
  sockets[0].receive({
    type: "result",
    requestId: reqFrame.requestId,
    ok: true,
    error: null,
  });
  const res = await promptPromise;
  assert.equal(res.ok, true);

  // Drop connection, force reconnect, verify automatic re-subscribe after hello.
  sockets[0].close(1006, "dropped");
  assert.equal(conn.getSnapshot().state, "reconnecting");
  conn.forceReconnect();
  assert.equal(sockets.length, 2);
  sockets[1].open();
  sockets[1].receive({ type: "hello", protocol: 1, machineName: "PC-DIP" });
  assert.deepEqual(JSON.parse(sockets[1].sent[1]), { type: "subscribe", sessionId: "sess-1" });

  // Auth rejection stops reconnecting and sets authFailed.
  conn.connect("bad-token");
  sockets[2].open();
  sockets[2].receive({ type: "error", message: "Invalid token" });
  assert.equal(conn.getSnapshot().state, "authFailed");

  conn.dispose();
});

test("readerMode: strips ANSI, unwraps soft lines, cleans box frames, and defaults to reader when blocked", () => {
  assert.equal(defaultSessionViewMode("blocked"), "reader");
  assert.equal(defaultSessionViewMode("running"), "terminal");
  assert.equal(defaultSessionViewMode("idle"), "terminal");

  assert.equal(stripAnsi("\x1b[1;32m✓\x1b[0m \x1b]0;title\x07OK\r"), "✓ OK");

  const formatted = formatReaderLines([
    { text: "\x1b[32m✓\x1b[0m Edit src/mobile/", isWrapped: false },
    { text: "protocol.ts", isWrapped: true },
    { text: "", isWrapped: false },
    { text: "", isWrapped: false },
    { text: "┌─ Permission required ────────┐", isWrapped: false },
    { text: "│  [1] Yes, run once           │", isWrapped: false },
    { text: "│  [2] Always allow            │", isWrapped: false },
    { text: "└──────────────────────────────┘", isWrapped: false },
    { text: "", isWrapped: false },
  ]);

  assert.deepEqual(formatted, [
    "✓ Edit src/mobile/protocol.ts",
    "",
    "Permission required",
    " [1] Yes, run once",
    " [2] Always allow",
  ]);
});

test("mockPairWithServer enforces 5 attempts/min (429 rateLimited) and allows after window", async () => {
  resetMockPairRateLimit();
  const baseTime = 1_700_000_000_000;

  for (let i = 0; i < 5; i++) {
    await assert.rejects(
      () => mockPairWithServer("INVALID", { nowMs: baseTime + i * 1000, delayMs: 0 }),
      (err: unknown) => err instanceof PairError && err.kind === "invalid",
    );
  }

  // 6th attempt within the same minute returns rateLimited (429).
  await assert.rejects(
    () => mockPairWithServer("K7Q2M9XR", { nowMs: baseTime + 10_000, delayMs: 0 }),
    (err: unknown) => err instanceof PairError && err.kind === "rateLimited",
  );

  // Explicit RATE429 code also simulates 429 immediately.
  resetMockPairRateLimit();
  await assert.rejects(
    () => mockPairWithServer("RATE429", { nowMs: baseTime, delayMs: 0 }),
    (err: unknown) => err instanceof PairError && err.kind === "rateLimited",
  );

  // Valid pairing after 60s window expires succeeds.
  const ok = await mockPairWithServer("K7Q2M9XR", { nowMs: baseTime + 65_000, delayMs: 0 });
  assert.equal(ok.machineName, "PC-DIP");
  assert.ok(ok.token.length > 0);
  resetMockPairRateLimit();
});
