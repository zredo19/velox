# Velox Repository Rules

## Release Build & Hot-Swap (Mandatory After Code Changes)

After modifying any app code (`src/`, `index.html`, or `src-tauri/`), always rebuild and install the release binary before finishing so the user only has to close and reopen Velox:

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\build-release.ps1
```

Key constraints enforced by `scripts/build-release.ps1`:
- **Never run bare `cargo build --release`**: this machine has no MSVC `link.exe`; builds must use `+stable-x86_64-pc-windows-gnu` with `--target-dir target/gnu-check`.
- **Always include `--features custom-protocol`**: without it, `velox.exe` tries to load the Vite dev server (`localhost:1420`) instead of the embedded `dist/` bundle.
- **No need to close Velox first**: the script renames the running `src-tauri\target\release\velox.exe` aside to `velox.prev-*.exe` (NTFS allows renaming a running executable) and copies the new binary into `src-tauri\target\release\velox.exe`.
- After `build-release.ps1` succeeds, verify `src-tauri\target\release\velox.exe` has a fresh timestamp and tell the user they can close and reopen Velox to pick up the change.
- Do not add `dist/`-only caveats like "now run `cargo build --release` yourself" — run `build-release.ps1` directly (skip only for docs/tests-only changes or when the user asks not to modify/build yet).

## Tests & Checks

- Frontend typecheck + bundle: `pnpm build` (also invoked by `scripts/build-release.ps1`).
- Unit tests: `node --test tests/*.test.ts`.
