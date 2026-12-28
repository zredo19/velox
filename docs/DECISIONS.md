# Decisions and known traps

What the code does not tell you: choices the owner already made, and problems already paid for. Do not undo a decision without asking. Add a line when a new one is made; remove it when it stops being true.

## Product decisions

- **Do not build:** a code editor, a chat view, plugins, bots, scheduled tasks, local voice models (rejected by the owner, 2026-12-25).
- **Voice typing** uses Windows' own dictation outside Claude Code. Claude's voice service is not reused: its terms do not allow it.
- **Agent binaries** are never shipped or modified: Velox runs the vendor's installer in a visible tab.
- **Selected session row:** a soft tint of the theme color, never white, in dark and light mode. Rows of awake sessions keep two lines with task, branch, RAM and account; a one-line version was tried and rejected (2026-12-28).
- **No pixel-art mascots.** They were replaced by quiet vector marks.
- **Title bar** shows the usage of every account, not only one.
- **A relayed session closes by itself** once the fresh one has taken over, unless the user wrote to it meanwhile.
- **Push, pull request and merge** always need the user's yes, also with auto-orchestration on.
- **Accounts:** work may move between all of the user's accounts, in both directions (2026-12-28).

## Known traps

- **Merging to `main` publishes a release** that installed copies download by themselves.
- **Antivirus:** Windows Defender flagged the unsigned 0.3.12 app and installer as `Trojan:Win32/Bearfoos.A!ml`. Probably a false positive of its automatic model, not confirmed. Signing the app and reporting it to Microsoft are pending.
- **More than one `velox.exe`:** the installed copy and `src-tauri/target/release/velox.exe` are different files. If a change does not show up, check which one the shortcut opens.
- **Copies built from source do not update themselves:** they only announce a new version.
- **Agents run inside Velox:** never start or close Velox from a session. It would end the user's work.
- **A second Velox is not isolated:** it rewrites the hooks and MCP settings of every agent account.
- **Automatic cleanup** deletes integrated worktrees without asking. Its rules live in `src-tauri/src/git/cleanup.rs`: treat any change there as high risk.
- **`%APPDATA%/velox/spotify`** holds secrets: never print it.
- **Console code page:** one Rust test needs code page 65001.
- **Load-sensitive tests:** two terminal-prompt tests can fail on a very busy PC. Run them alone before blaming a change.
- **Mobile deploy** (`.github/workflows/deploy-mobile.yml`): its build step was an unfinished placeholder that fails on purpose. The hosted phone app can be older than the code.
