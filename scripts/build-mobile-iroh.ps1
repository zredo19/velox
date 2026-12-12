<#
.SYNOPSIS
Builds the mobile-iroh crate to WebAssembly and generates JS/TS bindings in src/mobile/iroh/pkg.

.DESCRIPTION
- Auto-detects LLVM (clang / llvm-ar) needed by `ring` for wasm32-unknown-unknown.
- Compiles `mobile-iroh` in release mode for `wasm32-unknown-unknown`.
- Runs `wasm-bindgen --target web` into `src/mobile/iroh/pkg`.
- Runs `wasm-opt -Oz` if `wasm-opt` is available on PATH (optional).
#>
param(
    [ValidateSet("web", "nodejs", "bundler")]
    [string]$Target = "web",
    [string]$OutDir = ""
)

$ErrorActionPreference = "Stop"

$root = Split-Path $PSScriptRoot -Parent
$crateDir = Join-Path $root "mobile-iroh"
if ([string]::IsNullOrWhiteSpace($OutDir)) {
    $OutDir = Join-Path $root "src\mobile\iroh\pkg"
}

# Detect LLVM if clang is not already in PATH (needed by `ring` on wasm32-unknown-unknown).
if (-not (Get-Command clang -ErrorAction SilentlyContinue)) {
    $llvmCandidates = @(
        "C:\Program Files\LLVM\bin",
        "C:\LLVM\bin"
    )
    foreach ($candidate in $llvmCandidates) {
        if (Test-Path (Join-Path $candidate "clang.exe")) {
            $env:PATH = "$candidate;$env:PATH"
            break
        }
    }
}

if (-not $env:CC_wasm32_unknown_unknown) {
    $env:CC_wasm32_unknown_unknown = "clang"
}
if (-not $env:AR_wasm32_unknown_unknown) {
    $env:AR_wasm32_unknown_unknown = "llvm-ar"
}

foreach ($tool in @($env:CC_wasm32_unknown_unknown, $env:AR_wasm32_unknown_unknown, "wasm-bindgen")) {
    if (-not (Get-Command $tool -ErrorAction SilentlyContinue)) {
        throw "Required tool '$tool' not found on PATH. Install LLVM (clang/llvm-ar) and wasm-bindgen-cli matching mobile-iroh/Cargo.lock."
    }
}

$targetDir = if ($env:CARGO_TARGET_DIR) {
    $env:CARGO_TARGET_DIR
} else {
    Join-Path $crateDir "target"
}

Push-Location $crateDir
try {
    Write-Host "Building velox-mobile-iroh (wasm32-unknown-unknown --release)..."
    cargo build --target wasm32-unknown-unknown --release
    if ($LASTEXITCODE -ne 0) { throw "cargo build failed" }

    $rawWasm = Join-Path $targetDir "wasm32-unknown-unknown\release\velox_mobile_iroh.wasm"
    if (-not (Test-Path $rawWasm)) {
        throw "Expected wasm output not found at $rawWasm"
    }

    if (Test-Path $OutDir) {
        Get-ChildItem -Path $OutDir -File | Remove-Item -Force
    } else {
        New-Item -ItemType Directory -Force -Path $OutDir | Out-Null
    }

    Write-Host "Running wasm-bindgen (--target $Target) -> $OutDir"
    wasm-bindgen --target $Target --out-dir $OutDir $rawWasm
    if ($LASTEXITCODE -ne 0) { throw "wasm-bindgen failed" }

    $bgWasm = Join-Path $OutDir "velox_mobile_iroh_bg.wasm"
    $sizeBefore = (Get-Item $bgWasm).Length

    $wasmOpt = Get-Command wasm-opt -ErrorAction SilentlyContinue
    if ($wasmOpt) {
        Write-Host "Running wasm-opt -Oz on $bgWasm..."
        $tmpOpt = "$bgWasm.opt"
        & $wasmOpt.Source -Oz $bgWasm -o $tmpOpt
        if ($LASTEXITCODE -ne 0) { throw "wasm-opt failed" }
        Move-Item -Force $tmpOpt $bgWasm
        $sizeAfter = (Get-Item $bgWasm).Length
        Write-Host ("wasm-opt: {0:N0} B -> {1:N0} B ({2:N2} MiB)" -f $sizeBefore, $sizeAfter, ($sizeAfter / 1MB))
    } else {
        Write-Host ("wasm-opt not found (skipping). Output wasm: {0:N0} B ({1:N2} MiB)" -f $sizeBefore, ($sizeBefore / 1MB))
    }

    Get-ChildItem -Path $OutDir | Format-Table Name, Length -AutoSize
}
finally {
    Pop-Location
}
