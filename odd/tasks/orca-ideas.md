# Orca-inspired features, Spotify repair, account balancing

Integration branch: `feat/github-browser-accounts` (worktree `D:/Workspace/velox-wt/orca-ideas`), base main `11abab3`.

## Tasks
- [x] T1 `velox/reparto-cuentas`: balance workers across accounts, better sizing policy
- [x] T2 `velox/navegador`: light in-app browser with element picking
- [x] T3 `velox/spotify-auto`: Spotify root cause, automatic connection
- [x] T4 `velox/github-pr-issues`: failing checks and PR comments to the agent, session from an issue
- [x] T5 (start when a worker slot frees; task file `%APPDATA%/velox/handoffs/task-install.md`): install agents, Windows voice typing in non-Claude tabs
- [ ] T6 merge, full checks, build-release, ask the user before any push (a push to main ships a release)

## Log
- 2026-12-25, user: "Igual hace todas. Así aprovechamos." (the PR errors button, agent install, browser, issues), dictation like Claude's in Antigravity/Codex, repair Spotify and connect it by itself, review task sizing and effort, split workers evenly between accounts. "en esta tarea ocupa casi puros del personal": use claude-personal workers.
- Rejected by the user: editor, chat view, plugins, bots, scheduled tasks, local voice models.
- Claude's voice service is not reused outside Claude Code (its terms do not allow it); Windows voice typing instead.
- The work account hit its 5-hour limit on 2026-12-25; resets 03:30.

## Context relay (user request, 2026-12-25)
Verbatim: "lo de pasarle el contexto a la otra sesión lo estamos haciendo mal [...] revisa cómo lo estamos haciendo y si hay una forma más eficiente [...] revisa el número ideal de contexto [...] para así poner como un recomendado".
- Measured over 93 fresh sessions: handoff median 8.7 KB (~3k tokens); context 107k at call 1, 183k at call 20, mostly shell output of whole project documents.
- Changed: relay request asks for a self-contained handoff under 1,500 words with line ranges; the fresh session is told not to rebuild the old context; default and recommended limit 200k.
- Checks: Rust lib 369 passed, node 418 passed (two terminal-prompt tests are timing-sensitive and can fail only under heavy load).
- Merge note: reparto-cuentas also edits orchestration.rs, its tests, config.rs and the settings section.
- User-approved: C:/Users/Asus/AGENTS.md (old gentle-ai copy, ~15k tokens per worker) renamed to AGENTS.md.respaldo-2026-12-26; the global instructions already load on their own.

## Authorization (user, 2026-12-26 ~00:35, verbatim)
"broder me iré a dormir asi q cuando termines necesito q dejes todos listo e integrado y subido en main para yo llegar y cerrar y abrir velox, tmb revisa lo q hizo el iturra de q la wea se pueda actualizar automáticamente tipo pa q mañana no tenga q hacer necesariamente pull sino q le salga un aviso de q hay una nueva versión de velox"
- So: push/PR/merge to main of THIS work is approved once checks pass, plus the local exe swap. Also review the auto-update notice end to end.
- Builds: shared CARGO_TARGET_DIR=C:/Users/Asus/.velox/build-target (user authorized C:), CARGO_PROFILE_DEV_DEBUG=0, CARGO_INCREMENTAL=0. Delete it at the very end.
- Fifth worker: "instalar-y-dictado" (user raised the limit to 5).
- User, same night, verbatim: "cuando termines usa winhands y escribele a iturra en whatsapp web el resumen de los cambios q implementamos esta noche a velox". Do this LAST, only after main is pushed and the release is published; one message to the contact Iturra, checking the chat name before sending.
- Auto-update review: installed copies check 20 s after opening and every 30 min, download, notify and install on close (v0.3.4 published and polled). Copies built from source got no notice: added one (updater-release event), and build-release.ps1 now stamps the version from the newest tag. For the user's exe set VELOX_BUILD_VERSION to the version the release will get (0.3.<next run number>), or it will announce its own release.

## Integration (2026-12-26)
- Merged: spotify-auto 6631b83, reparto-cuentas 4f5f7ce, instalar-y-dictado 0d1b0dd, github-pr-issues f53c634, navegador a2583b6. Conflicts kept both sides.
- Node on the integrated code: 490 passed, 0 failed; typecheck and bundle OK.
- Not tried live: Spotify with the real app playing, spawns with real accounts, real agent installers, Win+H with speech, a PR with failing checks, a real issue, the browser pane inside Velox.
- /code-review medium: 11 findings, all fixed (issue text never typed into a shell, hidden Unicode removed from GitHub text, signed-out or used-up accounts skipped, tabs kept in API logs, PR row keeps polling, replaced CI runs ignored, browser picks tied to their session, textarea contents not sent, install cards beside the browser, build script without tags).
- After the fixes: Node 492 passed, Rust 459 passed, 0 failed; `cargo check --tests` and bundle OK.
- Browser memory (worker's live test, minimal page): about 280 MB open, same while hidden (CPU frozen), 0 closed.
