<#
.SYNOPSIS
Creates, recreates, or repairs Velox shortcuts on the Desktop, Start Menu, and pinned Taskbar so they always target the latest velox.exe and embedded icon (<exe>,0).

.PARAMETER Exe
Path to velox.exe (defaults to <repo>\src-tauri\target\release\velox.exe).

.PARAMETER Name
Shortcut display name without extension (default: Velox).

.PARAMETER DesktopDir
Override Desktop folder path (defaults to current user's Desktop folder, including OneDrive Desktop when redirected).

.PARAMETER StartMenuDir
Override Start Menu Programs folder path (defaults to current user's Start Menu Programs folder).

.PARAMETER TaskbarDir
Override Windows User Pinned TaskBar folder path.

.PARAMETER ImplicitTaskbarDir
Override Windows User Pinned ImplicitAppShortcuts folder path.

.PARAMETER Recreate
Delete and recreate Desktop and Start Menu shortcuts from scratch (clearing stale Windows link tracking / icon cache metadata), and overwrite pinned Taskbar shortcuts in place without losing the pin.

.PARAMETER PromoteLanes
When using the canonical target\release\velox.exe path, promote a newer src-tauri\target-lanes\release\velox.exe build into target\release\velox.exe (renaming a running exe aside to velox.swap-*.exe on NTFS if locked).

.PARAMETER NoIconCacheRefresh
Skip triggering Windows Shell/Explorer icon refresh after updating shortcuts.

.PARAMETER DryRun
Show planned shortcut and binary promotion changes without creating or modifying files.
#>
[CmdletBinding()]
param(
    [string]$Exe,

    [string]$Name = "Velox",

    [string]$DesktopDir = [Environment]::GetFolderPath("Desktop"),

    [string]$StartMenuDir = [Environment]::GetFolderPath("Programs"),

    [string]$TaskbarDir = (Join-Path $env:APPDATA "Microsoft\Internet Explorer\Quick Launch\User Pinned\TaskBar"),

    [string]$ImplicitTaskbarDir = (Join-Path $env:APPDATA "Microsoft\Internet Explorer\Quick Launch\User Pinned\ImplicitAppShortcuts"),

    [switch]$Recreate,

    [switch]$PromoteLanes,

    [switch]$NoIconCacheRefresh,

    [switch]$DryRun
)

$ErrorActionPreference = "Stop"

$repoRoot = Split-Path -Parent $PSScriptRoot
$canonicalReleaseExe = Join-Path $repoRoot "src-tauri\target\release\velox.exe"
$lanesReleaseExe = Join-Path $repoRoot "src-tauri\target-lanes\release\velox.exe"

$usingCanonical = $false
if ([string]::IsNullOrWhiteSpace($Exe)) {
    $Exe = $canonicalReleaseExe
    $usingCanonical = $true
} else {
    $usingCanonical = [System.IO.Path]::GetFullPath($Exe).Equals(
        [System.IO.Path]::GetFullPath($canonicalReleaseExe),
        [System.StringComparison]::OrdinalIgnoreCase
    )
}

function Get-FileSha256Hex {
    param([string]$FilePath)
    $sha = [System.Security.Cryptography.SHA256]::Create()
    try {
        $stream = [System.IO.File]::Open($FilePath, [System.IO.FileMode]::Open, [System.IO.FileAccess]::Read, [System.IO.FileShare]::ReadWrite)
        try {
            $hashBytes = $sha.ComputeHash($stream)
            return ([System.BitConverter]::ToString($hashBytes) -replace '-', '').ToLowerInvariant()
        } finally {
            $stream.Dispose()
        }
    } finally {
        $sha.Dispose()
    }
}

function Remove-UnlockedSwapBinaries {
    param([string]$ReleaseDir)
    if (-not (Test-Path -LiteralPath $ReleaseDir -PathType Container)) {
        return
    }
    Get-ChildItem -LiteralPath $ReleaseDir -Filter "velox.swap-*.exe" -File -ErrorAction SilentlyContinue |
        ForEach-Object {
            try {
                Remove-Item -LiteralPath $_.FullName -Force -ErrorAction Stop
                Write-Host "[CLEANUP] Removed unlocked swap binary $($_.Name)"
            } catch {
                # Still locked by an older running Velox instance; will be cleaned on a future run.
            }
        }
}

function Invoke-PromoteLanesBinary {
    param(
        [string]$SourceExe,
        [string]$DestExe
    )

    $destDir = Split-Path -Parent $DestExe
    if (-not $DryRun) {
        Remove-UnlockedSwapBinaries -ReleaseDir $destDir
    }

    if (-not (Test-Path -LiteralPath $SourceExe -PathType Leaf)) {
        return $false
    }

    $srcInfo = Get-Item -LiteralPath $SourceExe
    # Guard against promoting an empty/incomplete build artifact.
    if ($srcInfo.Length -lt 1048576) {
        return $false
    }

    $shouldPromote = $false
    if (-not (Test-Path -LiteralPath $DestExe -PathType Leaf)) {
        $shouldPromote = $true
    } else {
        $dstInfo = Get-Item -LiteralPath $DestExe
        if ($srcInfo.LastWriteTimeUtc -gt $dstInfo.LastWriteTimeUtc.AddSeconds(1)) {
            $srcHash = Get-FileSha256Hex -FilePath $SourceExe
            $dstHash = Get-FileSha256Hex -FilePath $DestExe
            if ($srcHash -ne $dstHash) {
                $shouldPromote = $true
            }
        }
    }

    if (-not $shouldPromote) {
        return $false
    }

    if ($DryRun) {
        Write-Host "[DRY-RUN] [PROMOTE] $SourceExe -> $DestExe"
        return $true
    }

    if (-not (Test-Path -LiteralPath $destDir -PathType Container)) {
        New-Item -ItemType Directory -Path $destDir -Force | Out-Null
    }

    # Ensure WebView2Loader.dll sits alongside velox.exe if present in lanes output.
    $srcDll = Join-Path (Split-Path -Parent $SourceExe) "WebView2Loader.dll"
    $dstDll = Join-Path $destDir "WebView2Loader.dll"
    if ((Test-Path -LiteralPath $srcDll -PathType Leaf) -and (-not (Test-Path -LiteralPath $dstDll -PathType Leaf))) {
        try {
            [System.IO.File]::Copy($srcDll, $dstDll, $false)
        } catch {}
    }

    try {
        [System.IO.File]::Copy($SourceExe, $DestExe, $true)
        [System.IO.File]::SetLastWriteTimeUtc($DestExe, $srcInfo.LastWriteTimeUtc)
        Write-Host "[PROMOTE] Copied newer target-lanes binary to $DestExe"
        return $true
    } catch [System.IO.IOException], [System.UnauthorizedAccessException] {
        # Target exe is locked by a running Velox process. NTFS allows renaming a running executable aside.
        $stamp = [DateTime]::Now.ToString("yyyyMMdd-HHmmss")
        $swapPath = Join-Path $destDir "velox.swap-$stamp.exe"
        $counter = 1
        while (Test-Path -LiteralPath $swapPath) {
            $swapPath = Join-Path $destDir "velox.swap-$stamp-$counter.exe"
            $counter++
        }

        [System.IO.File]::Move($DestExe, $swapPath)
        try {
            [System.IO.File]::Copy($SourceExe, $DestExe, $true)
            [System.IO.File]::SetLastWriteTimeUtc($DestExe, $srcInfo.LastWriteTimeUtc)
            Write-Host "[PROMOTE] Hot-swapped running velox.exe -> $(Split-Path -Leaf $swapPath) and installed newer build at $DestExe"
            return $true
        } catch {
            # Roll back rename if copy failed so target\release\velox.exe is never left missing.
            try {
                if ((Test-Path -LiteralPath $swapPath -PathType Leaf) -and (-not (Test-Path -LiteralPath $DestExe -PathType Leaf))) {
                    [System.IO.File]::Move($swapPath, $DestExe)
                }
            } catch {}
            throw
        }
    }
}

$promotedBinary = $false
if ($PromoteLanes -and $usingCanonical) {
    $promotedBinary = Invoke-PromoteLanesBinary -SourceExe $lanesReleaseExe -DestExe $canonicalReleaseExe
}

if (-not (Test-Path -LiteralPath $Exe -PathType Leaf)) {
    throw "Velox executable not found at: $Exe"
}

$exeFull = (Resolve-Path -LiteralPath $Exe).Path
$workDir = Split-Path -Parent $exeFull
$iconLocation = "$exeFull,0"
$description = "Velox Agentic Development Environment"

$targetDirs = @()
if (-not [string]::IsNullOrWhiteSpace($DesktopDir)) {
    $targetDirs += [pscustomobject]@{ Label = "Desktop"; Dir = $DesktopDir }
}
if (-not [string]::IsNullOrWhiteSpace($StartMenuDir)) {
    $targetDirs += [pscustomobject]@{ Label = "Start Menu"; Dir = $StartMenuDir }
}

if ($targetDirs.Count -eq 0) {
    throw "No shortcut target directories configured."
}

$shell = New-Object -ComObject WScript.Shell
$changedAny = $promotedBinary
$updatedShortcutPaths = New-Object System.Collections.Generic.List[string]
$updatedDirectories = New-Object System.Collections.Generic.HashSet[string]([System.StringComparer]::OrdinalIgnoreCase)

function Test-IsVeloxTarget {
    param([string]$TargetPath, [string]$Arguments)
    if (-not [string]::IsNullOrWhiteSpace($TargetPath)) {
        if ($TargetPath -match '(?i)(^|[\\/])velox([^\\/]*)\.exe$') {
            return $true
        }
    }
    if (-not [string]::IsNullOrWhiteSpace($Arguments)) {
        if ($Arguments -match '(?i)Launch-Velox\.ps1') {
            return $true
        }
    }
    return $false
}

function Write-FreshShortcutFile {
    param([string]$Path)
    $lnk = $shell.CreateShortcut($Path)
    $lnk.TargetPath = $exeFull
    $lnk.Arguments = ""
    $lnk.WorkingDirectory = $workDir
    $lnk.IconLocation = $iconLocation
    $lnk.Description = $description
    $lnk.Save()
}

function Sync-Shortcut {
    param(
        [string]$Label,
        [string]$Path,
        [switch]$ForceRecreate,
        [switch]$InPlaceOverwrite
    )

    $exists = Test-Path -LiteralPath $Path -PathType Leaf
    $needsUpdate = $ForceRecreate -or (-not $exists)

    if (-not $needsUpdate) {
        $existing = $shell.CreateShortcut($Path)
        $needsUpdate =
            ($existing.TargetPath -ne $exeFull) -or
            (-not [string]::IsNullOrEmpty($existing.Arguments)) -or
            ($existing.WorkingDirectory -ne $workDir) -or
            ($existing.IconLocation -ne $iconLocation)
    }

    if (-not $needsUpdate) {
        Write-Host "[OK] $Label ($Path): already points to $exeFull (icon $iconLocation)."
        return $false
    }

    $action = if ($exists) {
        if ($InPlaceOverwrite) { "REFRESH-IN-PLACE" } elseif ($ForceRecreate) { "RECREATE" } else { "UPDATE" }
    } else {
        "CREATE"
    }

    if ($DryRun) {
        Write-Host "[DRY-RUN] [$action] $Label ($Path): Target='$exeFull' Icon='$iconLocation' WorkDir='$workDir'"
        return $false
    }

    $parent = Split-Path -Parent $Path
    if (-not (Test-Path -LiteralPath $parent -PathType Container)) {
        New-Item -ItemType Directory -Path $parent -Force | Out-Null
    }

    if ($InPlaceOverwrite -and $exists) {
        # For Windows 11 Taskbar pinned shortcuts: NEVER delete the .lnk file or Explorer drops the pin.
        # Build a clean shortcut in TEMP (clearing any stale NTFS ObjectID tracker) and overwrite in place.
        $tmpLnk = Join-Path ([System.IO.Path]::GetTempPath()) ("velox-shortcut-" + [Guid]::NewGuid().ToString("N") + ".lnk")
        try {
            Write-FreshShortcutFile -Path $tmpLnk
            [System.IO.File]::Copy($tmpLnk, $Path, $true)
        } finally {
            if (Test-Path -LiteralPath $tmpLnk -PathType Leaf) {
                Remove-Item -LiteralPath $tmpLnk -Force -ErrorAction SilentlyContinue
            }
        }
    } else {
        if ($exists -and $ForceRecreate) {
            Remove-Item -LiteralPath $Path -Force
        }
        Write-FreshShortcutFile -Path $Path
    }

    $updatedShortcutPaths.Add($Path) | Out-Null
    $updatedDirectories.Add($parent) | Out-Null
    Write-Host "[$action] $Label ($Path): Target='$exeFull' Icon='$iconLocation'"
    return $true
}

# 1. Create, recreate, or repair canonical Desktop and Start Menu shortcuts
$canonicalPaths = @{}
foreach ($entry in $targetDirs) {
    $lnkPath = Join-Path $entry.Dir "$Name.lnk"
    $canonicalPaths[$lnkPath.ToLowerInvariant()] = $true
    if (Sync-Shortcut -Label $entry.Label -Path $lnkPath -ForceRecreate:$Recreate) {
        $changedAny = $true
    }

    # Repair any other *velox*.lnk in the same folder that points to a missing target/icon or stale Velox exe
    if (Test-Path -LiteralPath $entry.Dir -PathType Container) {
        Get-ChildItem -LiteralPath $entry.Dir -Filter "*velox*.lnk" -File -ErrorAction SilentlyContinue |
            ForEach-Object {
                $full = $_.FullName
                if ($canonicalPaths.ContainsKey($full.ToLowerInvariant())) {
                    return
                }
                $extra = $shell.CreateShortcut($full)
                $rawIconPath = ($extra.IconLocation -split ',')[0].Trim()
                $targetMissing = [string]::IsNullOrWhiteSpace($extra.TargetPath) -or
                    (-not (Test-Path -LiteralPath $extra.TargetPath -PathType Leaf))
                $iconMissing = [string]::IsNullOrWhiteSpace($rawIconPath) -or
                    (-not (Test-Path -LiteralPath $rawIconPath -PathType Leaf))
                $staleVeloxTarget = (Test-IsVeloxTarget -TargetPath $extra.TargetPath -Arguments $extra.Arguments) -and
                    (-not [string]::Equals($extra.TargetPath, $exeFull, [System.StringComparison]::OrdinalIgnoreCase))

                if ($targetMissing -or $iconMissing -or $staleVeloxTarget) {
                    if (Sync-Shortcut -Label "$($entry.Label) (stale)" -Path $full -ForceRecreate:$Recreate) {
                        $changedAny = $true
                    }
                }
            }
    }
}

# 2. Refresh any pinned Windows Taskbar shortcuts for Velox in place (preserving the Taskband pin)
$taskbarScanRoots = @()
if (-not [string]::IsNullOrWhiteSpace($TaskbarDir) -and (Test-Path -LiteralPath $TaskbarDir -PathType Container)) {
    $taskbarScanRoots += [pscustomobject]@{ Label = "Taskbar"; Dir = $TaskbarDir; Recurse = $false }
}
if (-not [string]::IsNullOrWhiteSpace($ImplicitTaskbarDir) -and (Test-Path -LiteralPath $ImplicitTaskbarDir -PathType Container)) {
    $taskbarScanRoots += [pscustomobject]@{ Label = "Taskbar (Implicit)"; Dir = $ImplicitTaskbarDir; Recurse = $true }
}

$taskbarShortcutsFound = 0
foreach ($root in $taskbarScanRoots) {
    $lnkFiles = if ($root.Recurse) {
        Get-ChildItem -LiteralPath $root.Dir -Filter "*.lnk" -File -Recurse -Depth 2 -ErrorAction SilentlyContinue
    } else {
        Get-ChildItem -LiteralPath $root.Dir -Filter "*.lnk" -File -ErrorAction SilentlyContinue
    }

    foreach ($file in $lnkFiles) {
        try {
            $candidate = $shell.CreateShortcut($file.FullName)
        } catch {
            continue
        }
        $nameMatches = $file.BaseName -match '(?i)velox'
        $targetMatches = Test-IsVeloxTarget -TargetPath $candidate.TargetPath -Arguments $candidate.Arguments
        if (-not ($nameMatches -or $targetMatches)) {
            continue
        }

        $taskbarShortcutsFound++
        if (Sync-Shortcut -Label $root.Label -Path $file.FullName -ForceRecreate:$Recreate -InPlaceOverwrite) {
            $changedAny = $true
        }
    }
}

if ($taskbarShortcutsFound -eq 0) {
    Write-Host "[INFO] No pinned Velox taskbar shortcut found in User Pinned\TaskBar (Windows 11 requires pinning from Desktop/Start Menu once; once pinned it will auto-refresh)."
}

# 3. Notify Windows Shell / Explorer to refresh shortcut metadata and icon cache
if (-not $DryRun -and -not $NoIconCacheRefresh -and $changedAny) {
    try {
        if (-not ("VeloxShellNotify2" -as [type])) {
            Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public static class VeloxShellNotify2 {
    [DllImport("shell32.dll", CharSet = CharSet.Unicode)]
    public static extern void SHChangeNotify(int wEventId, uint uFlags, IntPtr dwItem1, IntPtr dwItem2);
    [DllImport("shell32.dll", CharSet = CharSet.Unicode)]
    public static extern void SHChangeNotify(int wEventId, uint uFlags, string dwItem1, string dwItem2);
}
"@ -ErrorAction SilentlyContinue
        }

        # SHCNE_UPDATEITEM (0x00002000) + SHCNF_PATHW (0x0005)
        foreach ($p in $updatedShortcutPaths) {
            [VeloxShellNotify2]::SHChangeNotify(0x00002000, 0x0005, $p, $null)
        }
        # SHCNE_UPDATEDIR (0x00001000) + SHCNF_PATHW (0x0005)
        foreach ($d in $updatedDirectories) {
            [VeloxShellNotify2]::SHChangeNotify(0x00001000, 0x0005, $d, $null)
        }
        # SHCNE_ASSOCCHANGED (0x08000000) refreshes Explorer shortcut & exe icon caches
        [VeloxShellNotify2]::SHChangeNotify(0x08000000, 0, [IntPtr]::Zero, [IntPtr]::Zero)
    } catch {}

    $ie4u = Join-Path $env:SystemRoot "System32\ie4uinit.exe"
    if (Test-Path -LiteralPath $ie4u -PathType Leaf) {
        try { & $ie4u -show 2>$null | Out-Null } catch {}
    }
}
