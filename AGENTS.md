# Velox Repository Rules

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
