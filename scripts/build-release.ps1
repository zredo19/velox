# Builds a release velox.exe with the frontend embedded and installs it where
# Launch-Velox.ps1 and the shortcut look for it (src-tauri\target\release\velox.exe).
#
# - Uses the GNU Rust toolchain (this machine has no MSVC linker).
# - Always passes --features custom-protocol: without it the exe loads the dev
#   server (localhost:1420) and shows "localhost rechazó la conexión".
$ErrorActionPreference = "Stop"
$root = Split-Path $PSScriptRoot -Parent
$tauri = Join-Path $root "src-tauri"

Push-Location $root
try {
    pnpm build
    if ($LASTEXITCODE -ne 0) { throw "pnpm build failed" }

    # The newest release tag this checkout contains, so the build only reports releases newer than
    # itself. `git pull` brings the tags.
    $tag = $env:VELOX_BUILD_VERSION
    if (-not $tag) {
        # Without tags git writes to stderr, which "Stop" turns into an error in PowerShell 5.1.
        $ErrorActionPreference = "Continue"
        $tag = git describe --tags --abbrev=0 --match "v[0-9]*" 2>$null
        $ErrorActionPreference = "Stop"
    }
    if ($tag -match '^v?(\d+\.\d+\.\d+)$') {
        $env:TAURI_CONFIG = '{"version":"' + $Matches[1] + '"}'
        Write-Host "Version: $($Matches[1])"
    }

    Set-Location $tauri
    cargo +stable-x86_64-pc-windows-gnu build --release --features custom-protocol --target-dir target/gnu-check
    if ($LASTEXITCODE -ne 0) { throw "cargo build failed" }

    $release = Join-Path $tauri "target\release"
    New-Item -ItemType Directory -Force $release | Out-Null
    $exe = Join-Path $release "velox.exe"
    if (Test-Path $exe) {
        # A running velox.exe can be renamed but not overwritten.
        Rename-Item $exe ("velox.prev-{0}.exe" -f (Get-Date -Format "yyyyMMdd-HHmm"))
    }
    Copy-Item (Join-Path $tauri "target\gnu-check\release\velox.exe") $exe
    $dll = Join-Path $tauri "target\gnu-check\release\WebView2Loader.dll"
    if ((Test-Path $dll) -and -not (Test-Path (Join-Path $release "WebView2Loader.dll"))) {
        Copy-Item $dll $release
    }
    Write-Host "Listo: $exe. Cierra y abre Velox."
}
finally {
    Remove-Item Env:TAURI_CONFIG -ErrorAction SilentlyContinue
    Pop-Location
}
