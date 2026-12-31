# Updates and release

Automatic signed updates for installed copies, newer-release notices for source builds, GitHub Actions CI/release/mobile workflows, local PowerShell build and utility scripts, and the Cloudflare Workers landing site.

## Features

### Auto-updater and source-build release notice
- **What it does:** Settings → About displays the installed version, update status card (`UpdateCard`), check/download/restart actions, repository link, config folder path (copy + open in Explorer), and portable JSON backup.
- **Works like this:**
  - Endpoint defaults to `https://github.com/zredo19/velox/releases/latest/download/latest.json` (`src-tauri/tauri.conf.json`, `plugins.updater.endpoints`).
  - Public key is resolved from `plugins.updater.pubkey` in `tauri.conf.json` or compile-time env `VELOX_UPDATER_PUBKEY`. `has_valid_pubkey` rejects blanks, whitespace, strings `< 32` chars, and placeholders containing `REPLACE`, `YOUR_`, or `TODO`.
  - `spawn_release_notice` waits `20 s` after startup, then checks every `60 s` (`AUTO_CHECK_INTERVAL`; failed checks wait longer each time, up to `10 min`) and emits `updater-release` once per newer version. It never downloads.
  - A card then opens at the bottom right (`UpdateNoticeCard`): **Update Velox** starts the download, turns into its progress bar, and ends as **Restart Velox**. Closing the card, or another notice taking that corner (agent requests, tasks, installs), moves the same steps to the title bar (`UpdateButton`), where the end of the download also shows a toast. A closed card opens again once the download ends, to offer the restart (`closedCardAfter`); closed there, it stays closed until a newer version is out or Velox restarts. Restarting while agents are mid-task (at work or waiting for an answer) asks for a second yes, from any restart button. A download that receives nothing for 60 s fails (`DOWNLOAD_STALL_LIMIT`) and is offered again. `src/lib/updateNotice.ts` shares this state with the card in Settings. Progress events emit every `64 KiB` (`PROGRESS_EMIT_STEP_BYTES`).
  - Downloads are staged in memory (`STAGED`) and installed only on app exit (`install_staged_on_exit`) because Windows NSIS installation terminates the running process and all sessions. `restart_for_update` sets `RESTART_AFTER_INSTALL` and calls `app.exit(0)`.
  - Source builds (unconfigured, non-debug) cannot replace themselves: there the button calls `open_releases_page`, which opens `https://github.com/zredo19/velox/releases/latest`.
  - Dev browser mode supports URL mocks: `?updateMock=available|upToDate|error|unconfigured|downloading|ready`.
- **Code:** `src-tauri/src/commands/updater.rs`, `src-tauri/src/lib.rs`, `src-tauri/tauri.conf.json`, `src/lib/updater.ts`, `src/lib/updaterModel.ts`, `src/lib/updateNotice.ts`, `src/components/UpdateNoticeCard.tsx`, `src/components/UpdateButton.tsx`, `src/components/settings/UpdateCard.tsx`, `src/components/settings/AboutSettingsSection.tsx`.
- **Tests:** `tests/updater.test.ts`, Rust unit tests in `src-tauri/src/commands/updater.rs`.

### CI and release workflows
- **What it does:** Three GitHub Actions workflows handle PR checks, signed Windows releases, and mobile PWA deployment.
- **Works like this:**
  - `.github/workflows/ci.yml` (on `pull_request` ignoring `**.md`, `docs/**`, `landing/**`, `deploy/**`, plus `workflow_dispatch`):
    - `frontend`: Node 24, pnpm 11, `pnpm install --frozen-lockfile`, `pnpm build`, `node --test tests/*.test.ts`.
    - `rust`: GNU toolchain (`stable-x86_64-pc-windows-gnu`), `pnpm build`, `cargo +stable-x86_64-pc-windows-gnu test --no-fail-fast` (`CARGO_PROFILE_DEV_DEBUG=0`).
    - `exe`: Builds release `velox.exe` (`--features custom-protocol`) with version derived from latest `v*` git tag via `TAURI_CONFIG`; uploads `velox-exe` artifact for `7 days`.
  - `.github/workflows/release.yml` (on push to `main` ignoring `**.md`, `docs/**`, `landing/**`, `deploy/**`, `.github/workflows/deploy-mobile.yml`, plus `workflow_dispatch`):
    - Guarded to `zredo19/velox` and `refs/heads/main`. Requires `TAURI_SIGNING_PRIVATE_KEY` secret.
    - Sets patch version to `github.run_number` (`<major>.<minor>.<run_number>`) and injects the minisign public key into `src-tauri/tauri.conf.json`.
    - Runs `tauri-apps/tauri-action@v0` (`--bundles nsis`, draft release, `includeUpdaterJson: true`), then promotes draft to `--latest` only after all files upload.
  - `.github/workflows/deploy-mobile.yml` (on push to `main` touching `src/mobile/**`, `mobile.html`, `public/mobile/**`, `deploy/mobile/**`, plus `workflow_dispatch`): targets Cloudflare Workers (`velox-mobile` in `deploy/mobile`).
- **Code:** `.github/workflows/ci.yml`, `.github/workflows/release.yml`, `.github/workflows/deploy-mobile.yml`.

### Local build and utility scripts
- **What it does:** PowerShell and Node helper scripts for building locally when needed, building mobile iroh WASM, managing Windows shortcuts, generating icons, and running isolated test instances.
- **Works like this:**
  - `scripts/build-release.ps1`: Runs `pnpm build`, computes version from latest `v*` tag (or `VELOX_BUILD_VERSION`), compiles with `cargo +stable-x86_64-pc-windows-gnu build --release --features custom-protocol --target-dir target/gnu-check`, renames any running `src-tauri\target\release\velox.exe` aside to `velox.prev-<timestamp>.exe`, copies the new binary and `WebView2Loader.dll`.
  - `scripts/build-mobile-iroh.ps1`: Auto-detects LLVM (`clang`/`llvm-ar`), builds `mobile-iroh` for `wasm32-unknown-unknown --release`, runs `wasm-bindgen --target web` into `src/mobile/iroh/pkg`, optionally optimizes with `wasm-opt -Oz`.
  - `scripts/install-shortcut.ps1`: Creates/repairs Desktop, Start Menu, and pinned Taskbar shortcuts (overwriting Taskbar pins in place so Windows 11 keeps the pin); optional `-PromoteLanes` hot-swaps a newer `target-lanes\release\velox.exe`.
  - `scripts/velox-test-instance.ps1`: Launches a second isolated Velox instance with separate `VELOX_CONFIG_DIR` (default `%TEMP%\velox-test-b`) and MCP port `43211` for P2P testing.
  - Other scripts in `scripts/`: `build-icons.mjs`, `register-velox-team-mcp.ps1`, `sync-velox-shortcuts-hook.ps1`.
- **Code:** `scripts/build-release.ps1`, `scripts/build-mobile-iroh.ps1`, `scripts/install-shortcut.ps1`, `scripts/velox-test-instance.ps1`, `scripts/build-icons.mjs`, `scripts/register-velox-team-mcp.ps1`, `scripts/sync-velox-shortcuts-hook.ps1`.

### Landing site
- **What it does:** Static marketing site built with Vite, React 19, Tailwind CSS v4, Three.js, Framer Motion, and Lenis, prerendered to static HTML and configured for Cloudflare Workers static assets (`velox-landing`).
- **Works like this:** `pnpm build` in `landing/` runs `tsc --noEmit && vite build && vite build --ssr src/entry-server.tsx --outDir dist-ssr && node scripts/prerender.mjs`. `landing/wrangler.jsonc` serves `./dist` with `not_found_handling: "404-page"`.
- **Code:** `landing/package.json`, `landing/vite.config.ts`, `landing/wrangler.jsonc`, `landing/scripts/prerender.mjs`, `landing/src/App.tsx`, `landing/src/entry-server.tsx`, `landing/src/data/velox.ts`.
- **Tests:** none.

## Commands and events

| Name | Description |
|---|---|
| `get_updater_status` | Returns `configured`, `currentVersion`, `endpoint`, `configDir`, `readyVersion`, and `availableVersion`. |
| `check_for_update` | Checks the configured endpoint; returns `unconfigured`, `upToDate`, or `available`. |
| `download_update` | Downloads and verifies the newest release into memory, staging it for install on exit. |
| `restart_for_update` | Marks `RESTART_AFTER_INSTALL` and exits normally so the staged installer runs (or restarts directly if none). |
| `open_config_dir` | Opens `velox_config_dir()` in the OS file manager without invoking a shell. |
| `open_releases_page` | Opens `https://github.com/zredo19/velox/releases/latest` in the default browser. |
| `updater-progress` | Emitted during download (`phase`: `"downloading" \| "finished"`, `downloaded`, `total`). |
| `updater-ready` | Emitted with the staged version string once download and verification complete. |
| `updater-release` | Emitted with the newer version string whenever a newer release is found on any build where the updater is configured or non-debug (`is_updater_configured` or `!cfg!(debug_assertions)`). |

## Limits and gotchas
- `src-tauri/tauri.conf.json` intentionally ships with `"pubkey": ""`; only `.github/workflows/release.yml` injects the real minisign public key, so local/source builds never auto-replace themselves.
- `.github/workflows/deploy-mobile.yml` is not yet wired up: when `src/mobile/` is present, the build step fails intentionally with `TODO Iturra`.
- `src-tauri/tauri.conf.json` sets `"version": "0.3.0"` while `landing/package.json` is `"0.1.0"`; CI/release override the desktop app version from git tags (`ci.yml`) or `github.run_number` (`release.yml`).
- Release workflow runs `cargo check --tests` (not `cargo test`) on `windows-latest` MSVC; full Rust tests run only in `ci.yml` using the GNU toolchain.
- Local builds must use `+stable-x86_64-pc-windows-gnu` and `--features custom-protocol` (no MSVC `link.exe` on this machine, and omitting `custom-protocol` makes `velox.exe` try to connect to `localhost:1420`).
