# Auto-orchestration and context relay
Objective: one switch in Velox makes sessions size each prompt, split work into workers on their own, and hand over to a fresh session when context fills up.
Branch: feat/velox-visual-overhaul (shared with unrelated uncommitted UI work: do not touch it). Delivery: ask-on-risk. Tests: `cargo +stable-x86_64-pc-windows-gnu test --target-dir target/gnu-check`, `node --test tests/*.test.ts`, `pnpm build`.

## Specs
- S1 A hook decides per prompt: "determine automaticamente(con un hook) según la dificultad de la tarea en cuantos subagentes(y de q, claude o agy etc, y q modelo y q esfuerzo(generalmente en medio)) dividirla o si debe hacer la tarea el solo".
- S2 The spawning session becomes leader automatically ("q se haga lider de los subagentes q cree obviamente solo"); workers never receive the policy and cannot spawn while the switch is on.
- S3 "sin pedir pero que haya un botón para activar o desactivar esa wea": with the switch on, spawns need no approval; off disables policy and relay.
- S4 "q sean max 3 workers por tarea", "tope de 3 pero q sea configurable es decir puedo poner más si quiero": default 3 live workers per leader, editable.
- S5 "el lider igual que arme los PRS y los suba y asi(obvio q pida permiso y de resumen de lo q hizo y asi)": leader integrates, summarizes, asks, and only then pushes and opens PRs.
- S6 "cuando ya tenga cierta cantidad de contexto la sesión(lider o la otra) cambie a otra y le de todo el contexto(una nueva) y q esa pase a ser el lider y/o el trabajador y q obvio se avise al lider". Assumption: threshold in tokens, default 150000, 0 disables; "todo el contexto" is a written handoff.

## Tasks
- T1 Config, session record, model/effort launch options, spawn limits (S2-S4) inline
- T2 Hook script + policy (S1, S2, S5) inline
- T3 Relay + worker sleep (S6) inline
- T4 UI switch, settings, i18n (S3, S4, S6) inline
- T5 Tests, end-to-end hook check, release build inline

## Log
- L1 2026-12-23 original request: "me gustaría agregarle otra función, q sea automático lo de crear subagentes(y q los ponga en effort medium) ... no tener q estar a cada rato abriendo y cerrando weas a cada rato ... cuando ya tenga cierta cantidad de contexto la sesión(lider o la otra) cambie a otra y le de todo el contexto(una nueva)". Later corrections are quoted in S3-S5.
- 2026-12-23 decision: Claude hooks are HTTP hooks to the local gateway (`/hooks/claude`), because starting PowerShell per prompt took seconds. AGY keeps the PowerShell hook and posts to `/hooks/agy`.
- 2026-12-23 evidence: real `claude -p` run received the injected text and obeyed the Stop block; second Stop carried `stop_hook_active: true`. AGY script checked against a mock only.
- 2026-12-23 evidence: Rust 346 pass, 2 fail (one wrong assertion of ours, fixed; `claude_resume_powershell...` fails under console code page 850 and passes under 65001, text already in HEAD). Node 341/342; the Antigravity prompt test passes alone, failed once under load.
- 2026-12-23 fix after re-reading: `close_relay` closes a race with the old session's Stop; a handoff that cannot be typed is now queued.
- T1-T4 implemented, uncommitted (App.tsx and TitleBar.tsx also hold the user's own edits). T5 pending final test run and release build.
- 2026-12-23 evidence: final Rust run 349 pass, 0 fail, 3 ignored (console in code page 65001); Node 342/342; release binary linked in `target/gnu-check/release` but NOT installed, because the installed build comes from `feat/hud-mode` (22 commits ahead) and would lose the HUD.
- 2026-12-23 handoff: session "velox #2" says the user asked it to integrate everything with `feat/hud-mode` and do the final release. Our files stay uncommitted and untouched meanwhile. Pending after install: try split, integrate and relay inside Velox; AGY hook against real AGY.
- 2026-12-24 live test: Claude and AGY workers spawned at effort medium with this session as leader, could not spawn, committed and reported; a real relay happened (`ficha0qa #7`). Found and fixed on `fix/auto-orchestration-live`: AGY trust question, policy re-sent on wrapped Velox messages, single CLI argument reduced to its first letter.
- 2026-12-24 user requests, verbatim: "quede velox versión final con todos los cambios de ambos en main"; "si broder si las pruebas pasan subelo directo"; "arreglar el modo claro ... hazle lo mismo q le hicimos al modo oscuro(con estrellas y constelación etc), tipo q se vea IGUAL pero con los colores correspondientes en claro, además yo agregaría como una animación pequeñita al fondo ... (en claro y oscuro obvio) ... tu encargate de integrar todo y dejar todo listo y en main y q yo cierre y abra velox nomás". The user is out; push to main is authorized once checks pass.
- 2026-12-24 workers (base `fix/auto-orchestration-live`): `velox/light-sky` (nightSky.ts, *Scene.ts), `velox/sky-drift` (scene.ts, skyDrift.ts), `velox/light-chrome` (index.css, EmptyState.tsx). Next: merge the three here, look at light/dark screenshots, run tsc + node + `cargo test --tests` (code page 65001), push to github main, watch the release workflow, then build and install to `D:/Workspace/velox/src-tauri/target/release/velox.exe`. Do not close Velox or its sessions.
- 2026-12-24 integrated: the three worker branches merged here. Constellation lines exist only in light mode: the user asked for them there and had already approved the dark sky without lines. The light-only terminal frame was removed so the sky runs edge to edge. Evidence: tsc 0, Node 418/418, Rust 369 + 7 + 14 pass (Rust run before the UI merges, which change no Rust file), screenshots of the real UI reviewed in light and dark. Next: push to github main, watch the release, install the local build.
- 2026-12-28 user requests, verbatim: "cuando una sesión pase a ser (anterior) la idea es q se cierre pq molesta caleta"; "que se borren solas las worktrees una vez q se integre todo para q no molesten ni consuman espacio (verifica de nuevo)". Decision: a relayed session closes once the handoff is delivered or queued and its turn ended; its ID lives on in `relayedFrom` of the successor. `team/hub/cleanup.rs` deletes idle workers and day-old folders without a session when `git/cleanup.rs` finds all their commits in the default branch. The two `.atl` registry files a tool rewrites do not count as work there. Rust not compiled or tested yet: CI does it on the pull request.
