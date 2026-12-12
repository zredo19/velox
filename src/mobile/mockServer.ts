import { PairError, type SocketFactory, type SocketLike } from "./connection.ts";
import {
  PROTOCOL_VERSION,
  decodeBase64ToBytes,
  encodeBytesToBase64,
  normalizePairCode,
  type ClientMessage,
  type MobilePreset,
  type MobileSession,
  type MobileWorkspace,
  type PairResponse,
  type ServerMessage,
} from "./protocol.ts";

const enc = new TextEncoder();
const dec = new TextDecoder();

const MOCK_PRESETS: MobilePreset[] = [
  { id: "claude", label: "Claude Code", agentKind: "claude" },
  { id: "agy", label: "Antigravity", agentKind: "agy" },
  { id: "codex", label: "Codex", agentKind: "codex" },
  { id: "opencode", label: "OpenCode", agentKind: "opencode" },
  { id: "shell", label: "PowerShell", agentKind: "shell" },
];

const MOCK_WORKSPACES: MobileWorkspace[] = [
  { name: "velox", path: "C:\\Users\\srdip\\Proyectos\\velox" },
  { name: "api-payments", path: "C:\\Users\\srdip\\Proyectos\\api-payments" },
  { name: "docs-site", path: "C:\\Users\\srdip\\Proyectos\\docs-site" },
];

interface MockSessionState {
  meta: MobileSession;
  generation: number;
  buffer: Uint8Array;
  waitingApproval?: boolean;
}

function concatBytesLocal(a: Uint8Array, b: Uint8Array): Uint8Array {
  const out = new Uint8Array(a.length + b.length);
  out.set(a, 0);
  out.set(b, a.length);
  return out;
}

function isoAgo(secondsAgo: number): string {
  return new Date(Date.now() - secondsAgo * 1000).toISOString();
}

function createInitialMockSessions(): MockSessionState[] {
  const claudeBlockedLog = [
    "\x1b[1;38;2;240;143;105m● Claude Code\x1b[0m \x1b[90m(velox · feat/movil-servidor)\x1b[0m",
    "",
    "\x1b[32m✓\x1b[0m Read \x1b[36msrc-tauri/src/mobile/protocol.rs\x1b[0m (248 lines)",
    "\x1b[32m✓\x1b[0m Edit \x1b[36msrc-tauri/src/mobile/ws.rs\x1b[0m (+42 / -6)",
    "  Enforced 5s first-frame auth deadline and SHA-256 constant-time token compare.",
    "",
    "\x1b[1;33m┌─ Permission required ──────────────────────────────────────────────────┐\x1b[0m",
    "\x1b[33m│\x1b[0m Bash: \x1b[1mcargo test --package velox mobile::\x1b[0m                             \x1b[33m│\x1b[0m",
    "\x1b[33m│\x1b[0m                                                                        \x1b[33m│\x1b[0m",
    "\x1b[33m│\x1b[0m  \x1b[1;32m[1]\x1b[0m Yes, run once                                                     \x1b[33m│\x1b[0m",
    "\x1b[33m│\x1b[0m  \x1b[1;36m[2]\x1b[0m Yes, allow cargo test for this session                            \x1b[33m│\x1b[0m",
    "\x1b[33m│\x1b[0m  \x1b[1;31m[3]\x1b[0m No, tell Claude what to do instead                                \x1b[33m│\x1b[0m",
    "\x1b[1;33m└────────────────────────────────────────────────────────────────────────┘\x1b[0m",
    "\x1b[90mPress 1, 2, or 3 (or Esc to cancel)…\x1b[0m ",
  ].join("\r\n");

  const agyWorkingLog = [
    "\x1b[1;38;2;96;165;250m◆ Antigravity\x1b[0m \x1b[90m(velox · feat/movil-app)\x1b[0m",
    "",
    "\x1b[90m14:41:08\x1b[0m Building mobile PWA bundle (vite + react 19 + xterm 5.5)",
    "\x1b[32m✓\x1b[0m src/mobile/protocol.ts    \x1b[90m4.1 kB\x1b[0m",
    "\x1b[32m✓\x1b[0m src/mobile/connection.ts  \x1b[90m7.8 kB\x1b[0m",
    "\x1b[32m✓\x1b[0m src/mobile/TerminalView   \x1b[90m11.4 kB\x1b[0m",
    "\x1b[36m⠋\x1b[0m Running mobile unit tests (node --test tests/mobile*.test.ts)…\r\n",
  ].join("\r\n");

  const codexIdleLog = [
    "\x1b[1;38;2;25;195;125m✦ Codex\x1b[0m \x1b[90m(api-payments · fix/stripe-retry)\x1b[0m",
    "",
    "\x1b[32m✓\x1b[0m Updated \x1b[36msrc/webhooks/stripe.ts\x1b[0m — exponential backoff + idempotency key",
    "\x1b[32m✓\x1b[0m Added 6 unit tests in \x1b[36mtests/stripe-retry.test.ts\x1b[0m",
    "\x1b[32m✓\x1b[0m All 48 tests passed in 1.42s",
    "",
    "\x1b[1mSummary:\x1b[0m Webhook retries now cap at 5 attempts with jitter.",
    "\x1b[32m❯\x1b[0m ",
  ].join("\r\n");

  const claudeWorkingLog = [
    "\x1b[1;38;2;240;143;105m● Claude Code\x1b[0m \x1b[90m(api-payments)\x1b[0m",
    "",
    "\x1b[90m14:42:10\x1b[0m Auditing SQL migrations for lock-free index creation…",
    "\x1b[32m✓\x1b[0m 20261209_add_ledger_idx.sql  \x1b[32mCONCURRENTLY OK\x1b[0m",
    "\x1b[36m⠙\x1b[0m Checking 20261211_payout_events.sql…\r\n",
  ].join("\r\n");

  const opencodeSleepingLog = [
    "\x1b[1m▣ OpenCode\x1b[0m \x1b[90m(docs-site)\x1b[0m",
    "\x1b[90mSession hibernated at 0 MB. Resume to continue editing MDX guides.\x1b[0m\r\n",
  ].join("\r\n");

  const shellIdleLog = [
    "\x1b[36mPS C:\\Users\\srdip\\Proyectos\\velox>\x1b[0m git status -sb",
    "## feat/movil-app",
    " M vite.config.ts",
    "?? mobile.html",
    "?? src/mobile/",
    "\x1b[36mPS C:\\Users\\srdip\\Proyectos\\velox>\x1b[0m ",
  ].join("\r\n");

  return [
    {
      meta: {
        id: "mock-claude-1",
        title: "srdip #2 · Mobile server",
        agentKind: "claude",
        activeAgent: "claude",
        status: "blocked",
        folder: "velox",
        summary: "Permission: run cargo test --package velox mobile::",
        leaderId: "mock-agy-1",
        worktreeBranch: "feat/movil-servidor",
        cols: 120,
        rows: 36,
        lastActiveAt: isoAgo(18),
      },
      generation: 1,
      buffer: enc.encode(claudeBlockedLog),
      waitingApproval: true,
    },
    {
      meta: {
        id: "mock-agy-1",
        title: "srdip #4 · Mobile PWA",
        agentKind: "agy",
        activeAgent: "agy",
        status: "running",
        folder: "velox",
        summary: "Running mobile unit tests & bundle check",
        leaderId: null,
        worktreeBranch: "feat/movil-app",
        cols: 96,
        rows: 34,
        lastActiveAt: isoAgo(4),
      },
      generation: 2,
      buffer: enc.encode(agyWorkingLog),
    },
    {
      meta: {
        id: "mock-codex-1",
        title: "Stripe webhook retries",
        agentKind: "codex",
        activeAgent: "codex",
        status: "idle",
        folder: "api-payments",
        summary: "48/48 tests passing · ready for review",
        leaderId: null,
        worktreeBranch: "fix/stripe-retry",
        cols: 100,
        rows: 32,
        lastActiveAt: isoAgo(195),
      },
      generation: 1,
      buffer: enc.encode(codexIdleLog),
    },
    {
      meta: {
        id: "mock-claude-2",
        title: "Migration audit",
        agentKind: "claude",
        activeAgent: "claude",
        status: "running",
        folder: "api-payments",
        summary: "Checking 20261211_payout_events.sql",
        leaderId: null,
        worktreeBranch: null,
        cols: 96,
        rows: 32,
        lastActiveAt: isoAgo(42),
      },
      generation: 1,
      buffer: enc.encode(claudeWorkingLog),
    },
    {
      meta: {
        id: "mock-opencode-1",
        title: "API reference docs",
        agentKind: "opencode",
        activeAgent: "opencode",
        status: "sleeping",
        folder: "docs-site",
        summary: null,
        leaderId: null,
        worktreeBranch: null,
        cols: 90,
        rows: 30,
        lastActiveAt: isoAgo(3900),
      },
      generation: 1,
      buffer: enc.encode(opencodeSleepingLog),
    },
    {
      meta: {
        id: "mock-shell-1",
        title: "velox shell",
        agentKind: "shell",
        activeAgent: null,
        status: "idle",
        folder: "velox",
        summary: "git status -sb",
        leaderId: null,
        worktreeBranch: "feat/movil-app",
        cols: 96,
        rows: 30,
        lastActiveAt: isoAgo(620),
      },
      generation: 1,
      buffer: enc.encode(shellIdleLog),
    },
  ];
}

const STREAM_LINES = [
  "\x1b[32m✓\x1b[0m mobile.test.ts: protocol round-trip & base64 codecs (0.8ms)\r\n",
  "\x1b[32m✓\x1b[0m mobile.test.ts: backoff 1s → 2s → 4s → 30s cap (0.4ms)\r\n",
  "\x1b[32m✓\x1b[0m mobile.test.ts: attention sessions sort before folder groups (0.6ms)\r\n",
  "\x1b[36mℹ\x1b[0m Checking bundle isolation: zero @tauri-apps imports detected\r\n",
  "\x1b[32m✓\x1b[0m mobile.test.ts: pinch-zoom bounds and fit scale math (0.3ms)\r\n",
];

const MOCK_RATE_WINDOW_MS = 60_000;
const MOCK_MAX_ATTEMPTS_PER_MIN = 5;
const mockPairAttempts: number[] = [];

/** Resets mock rate-limit state (used by unit tests). */
export function resetMockPairRateLimit(): void {
  mockPairAttempts.length = 0;
}

/**
 * Simulates POST /api/mobile/pair when running in `?mock=1` mode:
 * - enforces the real server's 5 attempts / minute rate limit (429 -> PairError("rateLimited"))
 * - also triggers 429 directly on code "RATE429" for quick manual UI verification
 */
export async function mockPairWithServer(
  code: string,
  options?: { nowMs?: number; delayMs?: number },
): Promise<PairResponse> {
  const delay = options?.delayMs ?? 240;
  if (delay > 0) {
    await new Promise((r) => setTimeout(r, delay));
  }
  const now = options?.nowMs ?? Date.now();
  while (mockPairAttempts.length > 0 && now - mockPairAttempts[0] >= MOCK_RATE_WINDOW_MS) {
    mockPairAttempts.shift();
  }
  const normalized = normalizePairCode(code);
  if (normalized === "RATE429" || mockPairAttempts.length >= MOCK_MAX_ATTEMPTS_PER_MIN) {
    throw new PairError("rateLimited", "Too many pairing attempts (429)");
  }
  mockPairAttempts.push(now);

  if (normalized.length < 4 || normalized === "INVALID") {
    throw new PairError("invalid", "Pairing rejected (401)");
  }
  return {
    token: "mock0000111122223333444455556666777788889999aaaabbbbccccddddeeee",
    machineName: "PC-DIP",
  };
}

/**
 * In-browser mock WebSocket server implementing the exact CONTRATO-RONDA3.md protocol.
 * Activated via `?mock=1` so the entire mobile PWA can be developed and tested without Rust.
 */
export function createMockSocketFactory(): SocketFactory {
  const sessions = createInitialMockSessions();
  let nextNewId = 1;

  return () => {
    let closed = false;
    let authed = false;
    let subscribedId: string | null = null;
    let streamStep = 0;
    let streamTimer: ReturnType<typeof setInterval> | null = null;
    let attentionTimer: ReturnType<typeof setTimeout> | null = null;

    const sock: SocketLike = {
      readyState: 0,
      onopen: null,
      onmessage: null,
      onerror: null,
      onclose: null,
      send(raw: string) {
        if (closed) return;
        let msg: ClientMessage;
        try {
          msg = JSON.parse(raw) as ClientMessage;
        } catch {
          return;
        }
        handleClient(msg);
      },
      close(code = 1000, reason = "") {
        if (closed) return;
        closed = true;
        (sock as { readyState: number }).readyState = 3;
        if (streamTimer !== null) clearInterval(streamTimer);
        if (attentionTimer !== null) clearTimeout(attentionTimer);
        sock.onclose?.({ code, reason });
      },
    };

    const emit = (msg: ServerMessage) => {
      if (closed) return;
      sock.onmessage?.({ data: JSON.stringify(msg) });
    };

    const pushSessions = () => {
      emit({
        type: "sessions",
        sessions: sessions.map((s) => ({ ...s.meta })),
      });
    };

    const appendOutput = (entry: MockSessionState, text: string) => {
      const bytes = enc.encode(text);
      entry.buffer = concatBytesLocal(entry.buffer, bytes);
      entry.meta.lastActiveAt = new Date().toISOString();
      if (subscribedId === entry.meta.id) {
        emit({
          type: "output",
          sessionId: entry.meta.id,
          generation: entry.generation,
          endOffset: entry.buffer.length,
          dataB64: encodeBytesToBase64(bytes),
        });
      }
    };

    const findSession = (id: string) => sessions.find((s) => s.meta.id === id);

    const handleClient = (msg: ClientMessage) => {
      if (!authed) {
        if (msg.type !== "auth" || !msg.token) {
          emit({ type: "error", message: "First frame must be auth" });
          sock.close(4001, "Unauthorized");
          return;
        }
        authed = true;
        emit({ type: "hello", protocol: PROTOCOL_VERSION, machineName: "PC-DIP" });
        pushSessions();
        emit({
          type: "launchOptions",
          presets: MOCK_PRESETS,
          workspaces: MOCK_WORKSPACES,
        });

        // Live streaming output on the working Antigravity session.
        streamTimer = setInterval(() => {
          const agy = findSession("mock-agy-1");
          if (agy && agy.meta.status === "running") {
            const line = STREAM_LINES[streamStep % STREAM_LINES.length];
            streamStep += 1;
            appendOutput(agy, line);
          }
        }, 2200);

        // Emit a realistic attention notification shortly after connecting.
        attentionTimer = setTimeout(() => {
          const blocked = findSession("mock-claude-1");
          if (blocked && blocked.meta.status === "blocked") {
            emit({
              type: "attention",
              sessionId: blocked.meta.id,
              kind: "needsInput",
              title: blocked.meta.title,
            });
          }
        }, 2500);
        return;
      }

      switch (msg.type) {
        case "subscribe": {
          const entry = findSession(msg.sessionId);
          subscribedId = msg.sessionId;
          if (!entry || entry.meta.status === "sleeping") {
            emit({ type: "sessionGone", sessionId: msg.sessionId });
            return;
          }
          emit({
            type: "snapshot",
            sessionId: entry.meta.id,
            generation: entry.generation,
            endOffset: entry.buffer.length,
            dataB64: encodeBytesToBase64(entry.buffer),
            cols: entry.meta.cols,
            rows: entry.meta.rows,
          });
          break;
        }

        case "unsubscribe": {
          if (subscribedId === msg.sessionId) {
            subscribedId = null;
          }
          break;
        }

        case "input": {
          const entry = findSession(msg.sessionId);
          if (!entry || entry.meta.status === "sleeping") return;
          const decoded = dec.decode(decodeBase64ToBytes(msg.dataB64));
          if (entry.waitingApproval && (decoded === "1" || decoded === "2" || decoded === "s" || decoded === "\r")) {
            entry.waitingApproval = false;
            entry.meta.status = "running";
            entry.meta.summary = "Running cargo test --package velox mobile::";
            appendOutput(
              entry,
              `\x1b[32m${decoded === "\r" ? "1" : decoded}\x1b[0m\r\n\r\n\x1b[36mrunning 14 tests\x1b[0m\r\n`,
            );
            pushSessions();
            setTimeout(() => {
              if (closed) return;
              appendOutput(
                entry,
                "\x1b[32mtest mobile::protocol::roundtrip ... ok\x1b[0m\r\n" +
                  "\x1b[32mtest mobile::auth::sha256_const_time ... ok\x1b[0m\r\n" +
                  "\x1b[1;32mtest result: ok. 14 passed; 0 failed\x1b[0m\r\n\x1b[32m❯\x1b[0m ",
              );
              entry.meta.status = "idle";
              entry.meta.summary = "14 passed; 0 failed";
              pushSessions();
              emit({
                type: "attention",
                sessionId: entry.meta.id,
                kind: "finished",
                title: entry.meta.title,
              });
            }, 1300);
          } else if (entry.waitingApproval && (decoded === "3" || decoded === "n" || decoded === "\x1b")) {
            entry.waitingApproval = false;
            entry.meta.status = "idle";
            entry.meta.summary = "Command declined by user";
            appendOutput(entry, "\r\n\x1b[33mCanceled command.\x1b[0m\r\n\x1b[32m❯\x1b[0m ");
            pushSessions();
          } else if (decoded === "\x03") {
            entry.meta.status = "idle";
            entry.meta.summary = "Interrupted (Ctrl+C)";
            appendOutput(entry, "^C\r\n\x1b[32m❯\x1b[0m ");
            pushSessions();
          } else {
            const printable = decoded === "\r" ? "\r\n\x1b[36m>\x1b[0m " : decoded;
            appendOutput(entry, printable);
          }
          break;
        }

        case "sendPrompt": {
          const entry = findSession(msg.sessionId);
          if (!entry) {
            emit({ type: "result", requestId: msg.requestId, ok: false, error: "Session not found" });
            return;
          }
          if (entry.meta.status === "sleeping") {
            emit({ type: "result", requestId: msg.requestId, ok: false, error: "Session is sleeping" });
            return;
          }
          entry.waitingApproval = false;
          entry.meta.status = "running";
          entry.meta.summary = msg.text.slice(0, 72);
          appendOutput(entry, `\r\n\x1b[1;34mYou:\x1b[0m ${msg.text}\r\n\x1b[90mThinking…\x1b[0m\r\n`);
          pushSessions();
          emit({ type: "result", requestId: msg.requestId, ok: true, error: null });

          setTimeout(() => {
            if (closed) return;
            appendOutput(
              entry,
              `\x1b[32m✓\x1b[0m Done: processed "${msg.text.slice(0, 48)}".\r\n\x1b[32m❯\x1b[0m `,
            );
            entry.meta.status = "idle";
            entry.meta.summary = `Completed: ${msg.text.slice(0, 56)}`;
            pushSessions();
          }, 1100);
          break;
        }

        case "wake": {
          const entry = findSession(msg.sessionId);
          if (!entry) {
            emit({ type: "result", requestId: msg.requestId, ok: false, error: "Session not found" });
            return;
          }
          entry.generation += 1;
          entry.meta.status = "idle";
          entry.meta.summary = "Resumed from hibernation";
          entry.meta.lastActiveAt = new Date().toISOString();
          entry.buffer = enc.encode(
            `\x1b[1m▣ ${entry.meta.title}\x1b[0m \x1b[32m(resumed)\x1b[0m\r\n\r\n\x1b[32m✓\x1b[0m Context restored.\r\n\x1b[32m❯\x1b[0m `,
          );
          pushSessions();
          emit({ type: "result", requestId: msg.requestId, ok: true, error: null });
          if (subscribedId === entry.meta.id) {
            emit({
              type: "snapshot",
              sessionId: entry.meta.id,
              generation: entry.generation,
              endOffset: entry.buffer.length,
              dataB64: encodeBytesToBase64(entry.buffer),
              cols: entry.meta.cols,
              rows: entry.meta.rows,
            });
          }
          break;
        }

        case "sleep": {
          const entry = findSession(msg.sessionId);
          if (!entry) {
            emit({ type: "result", requestId: msg.requestId, ok: false, error: "Session not found" });
            return;
          }
          entry.meta.status = "sleeping";
          entry.meta.summary = null;
          entry.meta.lastActiveAt = new Date().toISOString();
          pushSessions();
          emit({ type: "result", requestId: msg.requestId, ok: true, error: null });
          if (subscribedId === entry.meta.id) {
            emit({ type: "sessionGone", sessionId: entry.meta.id });
          }
          break;
        }

        case "createSession": {
          const preset = MOCK_PRESETS.find((p) => p.id === msg.presetId);
          const ws = MOCK_WORKSPACES.find((w) => w.path === msg.workspacePath);
          if (!preset || !ws) {
            emit({
              type: "result",
              requestId: msg.requestId,
              ok: false,
              error: "Invalid preset or workspace",
            });
            return;
          }
          const id = `mock-new-${nextNewId++}`;
          const title = msg.title?.trim() || `${ws.name} · ${preset.label}`;
          const created: MockSessionState = {
            meta: {
              id,
              title,
              agentKind: preset.agentKind,
              activeAgent: preset.agentKind === "shell" ? null : preset.agentKind,
              status: "idle",
              folder: ws.name,
              summary: "Session ready",
              leaderId: null,
              worktreeBranch: null,
              cols: 96,
              rows: 32,
              lastActiveAt: new Date().toISOString(),
            },
            generation: 1,
            buffer: enc.encode(
              `\x1b[1;36m${preset.label}\x1b[0m started in \x1b[33m${ws.name}\x1b[0m\r\n\x1b[32m❯\x1b[0m `,
            ),
          };
          sessions.unshift(created);
          pushSessions();
          emit({
            type: "result",
            requestId: msg.requestId,
            ok: true,
            error: null,
            sessionId: id,
          });
          break;
        }
      }
    };

    // Simulate fast connection handshake (~80ms).
    setTimeout(() => {
      if (closed) return;
      (sock as { readyState: number }).readyState = 1;
      sock.onopen?.();
    }, 80);

    return sock;
  };
}
