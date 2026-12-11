<#
.SYNOPSIS
Starts a second, isolated Velox instance (separate VELOX_CONFIG_DIR and team.key) for local
Velox Online native P2P (iroh) end-to-end testing without Tailscale.

.PARAMETER Exe
Path to velox.exe to launch (default: src-tauri\target\release\velox.exe).

.PARAMETER Name
Display name for the isolated test instance (default: TestB).

.PARAMETER ConfigDir
Isolated config directory passed via VELOX_CONFIG_DIR (default: "$env:TEMP\velox-test-b").

.PARAMETER Reset
Overwrite config.toml in ConfigDir even if it already exists.
#>
[CmdletBinding()]
param(
    [string]$Exe = (Join-Path (Split-Path $PSScriptRoot -Parent) "src-tauri\target\release\velox.exe"),

    [string]$Name = "TestB",

    [string]$ConfigDir = (Join-Path $env:TEMP "velox-test-b"),

    [switch]$Reset
)

$ErrorActionPreference = "Stop"

if (-not (Test-Path -LiteralPath $Exe -PathType Leaf)) {
    throw "Velox executable not found at: $Exe"
}

function Escape-TomlString {
    param([string]$Value)
    return $Value.Replace('\', '\\').Replace('"', '\"')
}

if (-not (Test-Path -LiteralPath $ConfigDir -PathType Container)) {
    New-Item -ItemType Directory -Path $ConfigDir -Force | Out-Null
}

$configPath = Join-Path $ConfigDir "config.toml"
if ($Reset -or -not (Test-Path -LiteralPath $configPath -PathType Leaf)) {
    $escapedName = Escape-TomlString $Name

    $toml = @"
mcpGatewayPort = 43211
lazyRestoreOnStartup = false
autoHibernateMinutes = 0

[team]
enabled = true
displayName = "$escapedName"
"@

    $utf8NoBom = [System.Text.UTF8Encoding]::new($false)
    [System.IO.File]::WriteAllText($configPath, $toml + [Environment]::NewLine, $utf8NoBom)
    Write-Host "Wrote isolated test config: $configPath"
} else {
    Write-Host "Using existing test config (pass -Reset to overwrite): $configPath"
}

Write-Host ""
Write-Host "How to pair both instances (zero Tailscale, zero ports/tokens):"
Write-Host "------------------------------------------------------------------------"
Write-Host "1. Open Settings (Ctrl+,) -> Team (Velox Online) in BOTH Velox windows."
Write-Host "2. Ensure 'Enable team sharing' is ON in your main Velox instance."
Write-Host "3. Click 'Copy invite' in one window, click 'Add peer' in the other, and paste."
Write-Host "4. Repeat in reverse so both instances allowlist each other, then Save."
Write-Host "5. Both peers should appear Online with a green 'Direct' P2P badge."
Write-Host "------------------------------------------------------------------------"
Write-Host ""
Write-Host "Launching isolated Velox with VELOX_CONFIG_DIR=$ConfigDir ..."

$hadPrev = Test-Path Env:VELOX_CONFIG_DIR
$prev = $env:VELOX_CONFIG_DIR
try {
    $env:VELOX_CONFIG_DIR = $ConfigDir
    $proc = Start-Process -FilePath $Exe -PassThru
    Write-Host "Started $Name (PID $($proc.Id)) using MCP port 43211 and isolated team.key."
} finally {
    if ($hadPrev) {
        $env:VELOX_CONFIG_DIR = $prev
    } else {
        Remove-Item Env:VELOX_CONFIG_DIR -ErrorAction SilentlyContinue
    }
}
