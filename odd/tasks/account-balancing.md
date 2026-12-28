# Spread workers across accounts, and better sizing advice
Branch: `velox/reparto-cuentas` (worker; the leader merges and releases).

## Requests, verbatim
- "yo tengo 2 sesiones de Claude, entonces lo que quiero es que se gasten igual… los subagentes que se dividan son la mitad de trabajo y la mitad de personal. Para que así no gastar una 100 y en la otra 0… Lo mismo con el anti-gravity, y que eso lo detecte de cada persona. Por ejemplo, si alguien tiene… 3 cuentas… divida los subagentes en las 3 weas y no ocupe tres subagentes de una pura cuenta"
- "que revise igual que esté bien puesto eso de que cuando le doy una tarea… esta tarea debería dividirla en [agentes], o debería hacerla solo, o en cuántos agentes debería hacerlo, y en qué… Effort cada uno"

## Rules (`src-tauri/src/team/hub/accounts.rs`)
- No preset = any agent kind in use: the caller's plus every installed one with usage numbers. The kind is picked first (fewest live workers over all its accounts, then the usage rules below), its account second. No preset but a model = the caller's kind. A bare kind (`claude`) = any account of that kind. An exact preset (`claude-personal`) is always honoured. `<kind>-default` names the account without a profile, because its preset ID equals the kind.
- Order: skip accounts with a 5h or weekly window at 95% or more while another is free; fewest live workers, counting reserved spawns; lower weekly use; lower 5h use; weekly window that resets sooner; preset ID. An unknown value skips that comparison.
- All full: the one usable again first, with a warning in the spawn response and the approval card.
- Choice and reservation happen under the `spawn_tracker` lock. A request waiting for approval keeps its place until it is approved, rejected, or expires, and runs on the account its card showed.
- Usage comes from the `UsageService` cache. Older than the refresh interval: used as is, refreshed in the background. No numbers yet: wait 2 s at most. Failed refreshes and measurements older than an hour (or two refresh intervals, if longer) count as unknown. With the usage meters switched off, spawns never fetch.
- Same real account behind two profiles: Claude by `accountUuid`, Antigravity and Codex by e-mail. They share one worker count and one place in the list. Needs usage data; without it each profile counts apart.
- Windows that cover a group of models ("7d Opus", "5h Gemini") count only when the requested model is in the group; Antigravity without a model uses Gemini.
- `[orchestration] balanceAccounts` (default true). Off: the caller's account, or the first of the kind asked for, as before. Relays always keep the account.
