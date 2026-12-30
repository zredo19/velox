# Velox Repository Rules

## Know What Exists Before Changing It

- Read `docs/features/README.md` first, then the file of the area you will touch. Velox changes fast: what you are about to build may already exist. `docs/ARCHITECTURE.md` shows where code lives, and `docs/DECISIONS.md` what the owner already decided and which traps are known.
- Check that your checkout is current: compare it with the default branch of the GitHub remote.
- A change that adds, removes or alters a feature updates its file in `docs/features` in the same pull request. `tests/featureDocs.test.ts` fails when a command, CLI command, MCP tool or config key is not documented.
- `odd/tasks/` holds plans and logs of past work, not the current state.

## Builds Run on GitHub, Not on This PC

Do not build Velox or run the Rust tests locally by default: the disk is slow and a build takes over the PC. Open a pull request instead (pushing needs the user's yes):

- `.github/workflows/ci.yml` runs the frontend tests, the Rust tests and a release build on every pull request.
- To try a change before merging, download `velox-exe` from the pull request's CI run.
- Merging to `main` publishes a signed release, and installed copies update themselves (`docs/RELEASING.md`). Never merge without the user's yes.
- Light local checks are fine: `pnpm build` and `node --test tests/*.test.ts`.

### Local release build (only when the user asks for it)

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\build-release.ps1
```

- **Never run bare `cargo build --release` on this machine**: it has no MSVC `link.exe`; builds must use `+stable-x86_64-pc-windows-gnu` with `--target-dir target/gnu-check`.
- **Always include `--features custom-protocol`**: without it, `velox.exe` tries to load the Vite dev server (`localhost:1420`) instead of the embedded `dist/` bundle.
- **No need to close Velox first**: the script renames the running `src-tauri\target\release\velox.exe` aside to `velox.prev-*.exe` and copies the new binary in its place. Check that it has a fresh timestamp, then tell the user to close and reopen Velox.

## Tests & Checks

- Frontend typecheck + bundle: `pnpm build` (also invoked by `scripts/build-release.ps1`).
- Unit tests: `node --test tests/*.test.ts`.
- Rust tests: `cargo test` in the `Rust tests` job of `ci.yml`.
