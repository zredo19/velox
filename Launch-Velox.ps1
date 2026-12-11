$exe = Join-Path $PSScriptRoot "src-tauri\target\release\velox.exe"
if (-not (Test-Path $exe)) {
    $exe = Join-Path $PSScriptRoot "src-tauri\target\debug\velox.exe"
}
if (-not (Test-Path $exe)) {
    Write-Error "Velox binary not found. Run '.\scripts\build-release.ps1' first."
    exit 1
}
Start-Process -FilePath $exe -WorkingDirectory (Split-Path $exe)
