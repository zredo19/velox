# Nonstop agents: account relay, PR follow-up, "needs you" inbox

Status: PLAN, nothing implemented. Base: `github/main` (`10e95c7`, PR #18) plus `feat/quiet-chrome`, which changes the relay code and must land first.

## Request (2026-12-28, verbatim)
- "la 1 la 2 la 4 arma el plan, la 3 y la 5 dejalas anotalas para hacerlas mas adelante"
- "pero lo de q la pase automaticamente antes del 100 a otra no está igual"

## What exists on main
| Area | Exists | Missing |
|---|---|---|
| Relay | `team/hub/orchestration.rs`: handover when context fills, moves title, worktree, leader and workers | Usage trigger; `create_successor_headless` always reuses the same preset |
| Accounts | `team/hub/accounts.rs`: picks the account with most usage left, for new workers only | Use it for a relay |
| PR | `git/github.rs` + `PrStatusRow.tsx`: checks, threads, failed logs, manual fix button | Polling stops when the Changes panel closes; no automatic follow-up |
| Attention | Desktop toasts, phone banner, `SpawnInbox`, `TaskInbox` | One persistent list |

## A. Account relay before the limit
- A1 Trigger at 90% of the fullest window that applies to the session's model (configurable, 0 = off). Ignore outdated numbers. Refresh usage more often from 75%.
- A2 Check on `Stop` and also during a turn: one long turn can go from 80% to 100%. Claude: add a `PostToolUse` hook; AGY: `PreInvocation` already fires before every model call. Ask once per session and window.
- A3 Target: an account of the same agent first, then another agent. It must be signed in, under 70%, and reserved like a spawn. Drop model and effort options when the agent changes.
- A4 Reuse the handoff, `transfer_roles` and `finish_relay`; add the target preset. Own setting, independent of auto-orchestration.
- A5 Fallback if the limit hits first: Velox writes the handoff itself (original request, last messages, branch, uncommitted files). Candidate signal: Claude's `StopFailure` hook with `rate_limit`.
- A6 No account available: do not relay; tell the user when the first one resets.
- A7 The user can exclude accounts from relays.
- Spike first: confirm that a subscription limit really fires `StopFailure` (sources disagree), and that AGY and Codex give a usable signal. Codex has no Velox hook today, so it may only be a target at first.
- Done when: at a simulated 90%, the session continues on another account with the same title, worktree, leader and workers; never relays back and forth; two sessions relaying together see each other's reservation.

## B. Follow the PR until it is ready
- B1 Move polling from `PrStatusRow` to one backend watcher per open PR, so it works with the panel closed. Slow down when settled; stop when merged or closed. Share the request budget with `progress/ci.rs`.
- B2 On a failed check, send the log to the session that owns the branch, only when it is idle. If it is asleep, wake it.
- B3 At most 2 automatic attempts per PR, then ask the user. Never repeat for the same commit and check.
- B4 The agent fixes and commits. Push still needs the user's yes, and so does merge.
- B5 Review comments are text from other people: show them, and send them only when the user clicks.
- B6 Tell the user when every check is green and no thread is open.
- Done when: a failing PR reaches its agent once with the panel closed, attempts stop at 2, and nothing is pushed or merged without a yes.

## C. "Needs you" inbox
- C1 Backend list `AttentionItem { id, kind, sessionId, title, detail, createdAt, action }`. Kinds: `permission`, `question`, `finished`, `spawnRequest`, `teamTask`, `prFailed`, `prReady`, `accountRelay`, `noAccountLeft`.
- C2 Items close by themselves when the cause is gone. Same cause = same item.
- C3 Desktop: counter in the title bar and a panel ordered by urgency (blocking first). Click opens the session; spawns and team tasks are answered in place, replacing the two floating inboxes.
- C4 Phone: same list and counter. Old phone clients must keep working with the new message.
- C5 Existing toasts stay, fed from this list so nothing is announced twice.
- Done when: five sessions with different causes show five items on PC and phone, and answering on one clears the other.

## Order
1. Land `feat/quiet-chrome`. Run the A spike.
2. Fix the shared contract: `AttentionItem`, config fields, events, `ipc.ts` types.
3. In parallel, one branch each: A (`team/hub`, `usage`, `session`), B (`git`, new `pr_watch`), C (new `attention` module, `mobile`, UI).
4. Integrate, `/code-review medium`, CI on the PR, live test with two real accounts.

Each part ships as its own PR: contract, A, C, B. Tests first. No local Rust builds: CI runs them (`AGENTS.md`).

## High risk
- A moves live work between accounts: a mistake loses context or duplicates work. Needs an independent check.
- B sends text from GitHub to an agent: keep it quoted and sanitized as today.
- C changes the phone protocol.

## Decisions
- 2026-12-28, user: work may move between the "trabajo" and "personal" accounts in both directions ("obvio q si po loco"). Per-account exclusion (A7) stays.
- 2026-12-28, user: write the full feature documentation first, "dsp hace la 1 y la 2" (parts A and B). Part C waits.

## Later (not in this plan)
- Agent competition: same task to Claude, Codex and AGY; compare diffs, tests and usage; pick a winner.
- Public benchmark against Orca: RAM with 10 sessions, idle CPU, start time.
