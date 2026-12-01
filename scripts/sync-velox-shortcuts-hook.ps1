<#
.SYNOPSIS
Agent Stop hook (Antigravity / Claude Code) that automatically promotes newer target-lanes Velox builds,
recreates Desktop and Start Menu Velox shortcuts, and refreshes pinned Taskbar shortcuts whenever Velox changes.

.PARAMETER Agent
Caller kind: "agy", "claude", or "manual".

.PARAMETER Force
Force a full shortcut recreation and binary promotion check even if fingerprints match the last sync.
#>
param(
    [string]$Agent = "manual",
    [switch]$Force
)

$ErrorActionPreference = "Stop"
$agentKind = if ([string]::IsNullOrWhiteSpace($Agent)) { "manual" } else { $Agent.Trim().ToLowerInvariant() }
$utf8NoBom = [System.Text.UTF8Encoding]::new($false)

try {
    [Console]::OutputEncoding = $utf8NoBom
} catch {}

function Write-HookLog {
    param([string]$Message)
    try {
        $baseDir = if (-not [string]::IsNullOrWhiteSpace($env:VELOX_CONFIG_DIR)) {
            $env:VELOX_CONFIG_DIR
        } else {
            Join-Path $env:APPDATA "velox"
        }
        $hooksDir = Join-Path $baseDir "hooks"
        if (-not (Test-Path -LiteralPath $hooksDir -PathType Container)) {
            New-Item -ItemType Directory -Path $hooksDir -Force | Out-Null
        }
        $logPath = Join-Path $hooksDir "shortcut-sync.log"
        if (Test-Path -LiteralPath $logPath -PathType Leaf) {
            $info = Get-Item -LiteralPath $logPath -ErrorAction SilentlyContinue
            if ($info -and $info.Length -gt 102400) {
                $tail = Get-Content -LiteralPath $logPath -Tail 80 -ErrorAction SilentlyContinue
                [System.IO.File]::WriteAllText($logPath, (($tail -join "`r`n") + "`r`n"), $utf8NoBom)
            }
        }
        $stamp = [DateTime]::Now.ToString("yyyy-MM-dd HH:mm:ss")
        $line = "[$stamp] [$agentKind] $Message`r`n"
        [System.IO.File]::AppendAllText($logPath, $line, $utf8NoBom)
    } catch {}
}

function Get-NonEmptyStringProp {
    param($Obj, [string[]]$Names)
    if ($null -eq $Obj) { return $null }
    foreach ($name in $Names) {
        $prop = $Obj.PSObject.Properties[$name]
        if ($null -ne $prop -and $prop.Value -is [string] -and -not [string]::IsNullOrWhiteSpace($prop.Value)) {
            return $prop.Value.Trim()
        }
    }
    return $null
}

function Get-FileSignature {
    param([string]$Path)
    if ([string]::IsNullOrWhiteSpace($Path) -or (-not (Test-Path -LiteralPath $Path -PathType Leaf))) {
        return "missing"
    }
    $fi = [System.IO.FileInfo]::new($Path)
    return "$($fi.LastWriteTimeUtc.Ticks):$($fi.Length)"
}

function Get-TaskbarDirSignature {
    param(
        [string]$TaskbarDir,
        [string]$ImplicitDir
    )
    $entries = New-Object System.Collections.Generic.List[string]
    if (-not [string]::IsNullOrWhiteSpace($TaskbarDir) -and (Test-Path -LiteralPath $TaskbarDir -PathType Container)) {
        foreach ($f in @(Get-ChildItem -LiteralPath $TaskbarDir -Filter "*.lnk" -File -ErrorAction SilentlyContinue)) {
            $entries.Add("tb/$($f.Name.ToLowerInvariant()):$($f.LastWriteTimeUtc.Ticks):$($f.Length)") | Out-Null
        }
    }
    if (-not [string]::IsNullOrWhiteSpace($ImplicitDir) -and (Test-Path -LiteralPath $ImplicitDir -PathType Container)) {
        foreach ($f in @(Get-ChildItem -LiteralPath $ImplicitDir -Filter "*.lnk" -File -Recurse -Depth 2 -ErrorAction SilentlyContinue)) {
            $rel = $f.FullName.Substring($ImplicitDir.Length).TrimStart('\', '/').ToLowerInvariant()
            $entries.Add("imp/${rel}:$($f.LastWriteTimeUtc.Ticks):$($f.Length)") | Out-Null
        }
    }
    $entries.Sort([System.StringComparer]::Ordinal)
    return ($entries -join "|")
}

function Read-SyncState {
    param([string]$StatePath)
    if (-not (Test-Path -LiteralPath $StatePath -PathType Leaf)) {
        return $null
    }
    try {
        $raw = [System.IO.File]::ReadAllText($StatePath, $utf8NoBom)
        if ([string]::IsNullOrWhiteSpace($raw)) { return $null }
        return ($raw | ConvertFrom-Json)
    } catch {
        return $null
    }
}

function Get-CurrentSnapshot {
    param(
        [string]$CanonicalExe,
        [string]$LanesExe,
        [string]$DesktopLnk,
        [string]$StartMenuLnk,
        [string]$TaskbarDir,
        [string]$ImplicitTaskbarDir
    )

    $lanesNewer = $false
    if (Test-Path -LiteralPath $LanesExe -PathType Leaf) {
        $lanesFi = [System.IO.FileInfo]::new($LanesExe)
        if ($lanesFi.Length -ge 1048576) {
            if (-not (Test-Path -LiteralPath $CanonicalExe -PathType Leaf)) {
                $lanesNewer = $true
            } else {
                $canonFi = [System.IO.FileInfo]::new($CanonicalExe)
                if ($lanesFi.LastWriteTimeUtc -gt $canonFi.LastWriteTimeUtc.AddSeconds(1)) {
                    $lanesNewer = $true
                }
            }
        }
    }

    return [ordered]@{
        canonicalExe  = $CanonicalExe
        canonicalSig  = Get-FileSignature -Path $CanonicalExe
        lanesSig      = Get-FileSignature -Path $LanesExe
        desktopSig    = Get-FileSignature -Path $DesktopLnk
        startMenuSig  = Get-FileSignature -Path $StartMenuLnk
        taskbarDirSig = Get-TaskbarDirSignature -TaskbarDir $TaskbarDir -ImplicitDir $ImplicitTaskbarDir
        lanesNewer    = $lanesNewer
    }
}

function Test-SyncDecision {
    param($Prev, $Snap, [bool]$ForceRun)

    if ($Snap.canonicalSig -eq "missing" -and $Snap.lanesSig -eq "missing") {
        return [pscustomobject]@{ ShouldSync = $false; Recreate = $false; Reason = "no-binary" }
    }

    if ($ForceRun) {
        return [pscustomobject]@{ ShouldSync = $true; Recreate = $true; Reason = "force" }
    }

    if ($null -eq $Prev) {
        return [pscustomobject]@{ ShouldSync = $true; Recreate = $true; Reason = "initial-sync" }
    }

    if ($Snap.lanesNewer) {
        return [pscustomobject]@{ ShouldSync = $true; Recreate = $true; Reason = "target-lanes-newer" }
    }

    if (($Prev.canonicalSig -ne $Snap.canonicalSig) -or ($Prev.lanesSig -ne $Snap.lanesSig) -or ($Prev.canonicalExe -ne $Snap.canonicalExe)) {
        return [pscustomobject]@{ ShouldSync = $true; Recreate = $true; Reason = "binary-changed" }
    }

    if (($Snap.desktopSig -eq "missing") -or ($Snap.startMenuSig -eq "missing")) {
        return [pscustomobject]@{ ShouldSync = $true; Recreate = $true; Reason = "shortcut-missing" }
    }

    if (($Prev.desktopSig -ne $Snap.desktopSig) -or ($Prev.startMenuSig -ne $Snap.startMenuSig)) {
        return [pscustomobject]@{ ShouldSync = $true; Recreate = $false; Reason = "desktop-or-startmenu-changed" }
    }

    if ($Prev.taskbarDirSig -ne $Snap.taskbarDirSig) {
        return [pscustomobject]@{ ShouldSync = $true; Recreate = $false; Reason = "taskbar-dir-changed" }
    }

    return [pscustomobject]@{ ShouldSync = $false; Recreate = $false; Reason = "up-to-date" }
}

$manualLines = New-Object System.Collections.Generic.List[string]

try {
    # 1. Drain stdin safely when invoked as an agent hook
    $skipHook = $false
    if ([Console]::IsInputRedirected) {
        $inputText = ""
        try {
            $reader = [System.IO.StreamReader]::new([Console]::OpenStandardInput(), $utf8NoBom, $true)
            try {
                $inputText = $reader.ReadToEnd()
            } finally {
                $reader.Dispose()
            }
        } catch {
            try { $inputText = [Console]::In.ReadToEnd() } catch { $inputText = "" }
        }

        if (-not [string]::IsNullOrWhiteSpace($inputText)) {
            $payload = $null
            try { $payload = $inputText | ConvertFrom-Json } catch {}

            if ($null -ne $payload) {
                if ($agentKind -eq "claude") {
                    $stopActiveProp = $payload.PSObject.Properties["stop_hook_active"]
                    if ($null -ne $stopActiveProp -and $stopActiveProp.Value -eq $true) {
                        $skipHook = $true
                    }
                    if (-not $skipHook -and $null -ne (Get-NonEmptyStringProp $payload @("agent_id", "agentId"))) {
                        $skipHook = $true
                    }
                } elseif ($agentKind -eq "agy") {
                    if ($null -ne (Get-NonEmptyStringProp $payload @("parentConversationId", "parent_conversation_id", "agentName", "agent_name"))) {
                        $skipHook = $true
                    }
                    if (-not $skipHook) {
                        $convId = Get-NonEmptyStringProp $payload @("conversationId", "conversation_id")
                        $rootId = Get-NonEmptyStringProp $payload @("rootConversationId", "root_conversation_id")
                        if ($rootId -and $convId -and (-not $rootId.Equals($convId, [System.StringComparison]::OrdinalIgnoreCase))) {
                            $skipHook = $true
                        }
                    }
                }
            }
        }
    }

    if (-not $skipHook) {
        $repoRoot = Split-Path -Parent $PSScriptRoot
        $installScript = Join-Path $PSScriptRoot "install-shortcut.ps1"
        $canonicalExe = Join-Path $repoRoot "src-tauri\target\release\velox.exe"
        $lanesExe = Join-Path $repoRoot "src-tauri\target-lanes\release\velox.exe"
        $desktopLnk = Join-Path ([Environment]::GetFolderPath("Desktop")) "Velox.lnk"
        $startMenuLnk = Join-Path ([Environment]::GetFolderPath("Programs")) "Velox.lnk"
        $taskbarDir = Join-Path $env:APPDATA "Microsoft\Internet Explorer\Quick Launch\User Pinned\TaskBar"
        $implicitTaskbarDir = Join-Path $env:APPDATA "Microsoft\Internet Explorer\Quick Launch\User Pinned\ImplicitAppShortcuts"

        $baseDir = if (-not [string]::IsNullOrWhiteSpace($env:VELOX_CONFIG_DIR)) {
            $env:VELOX_CONFIG_DIR
        } else {
            Join-Path $env:APPDATA "velox"
        }
        $statePath = Join-Path $baseDir "shortcut-sync-state.json"

        $prevState = Read-SyncState -StatePath $statePath
        $snap = Get-CurrentSnapshot -CanonicalExe $canonicalExe -LanesExe $lanesExe -DesktopLnk $desktopLnk -StartMenuLnk $startMenuLnk -TaskbarDir $taskbarDir -ImplicitTaskbarDir $implicitTaskbarDir
        $decision = Test-SyncDecision -Prev $prevState -Snap $snap -ForceRun:([bool]$Force)

        if ($decision.ShouldSync -and (Test-Path -LiteralPath $installScript -PathType Leaf)) {
            $mutex = New-Object System.Threading.Mutex($false, "Local\VeloxShortcutSyncMutex")
            $acquired = $false
            try {
                try {
                    $acquired = $mutex.WaitOne(5000)
                } catch [System.Threading.AbandonedMutexException] {
                    $acquired = $true
                }

                if ($acquired) {
                    # Double-check after acquiring mutex in case another tab just completed the sync.
                    $prevState = Read-SyncState -StatePath $statePath
                    $snap = Get-CurrentSnapshot -CanonicalExe $canonicalExe -LanesExe $lanesExe -DesktopLnk $desktopLnk -StartMenuLnk $startMenuLnk -TaskbarDir $taskbarDir -ImplicitTaskbarDir $implicitTaskbarDir
                    $decision = Test-SyncDecision -Prev $prevState -Snap $snap -ForceRun:([bool]$Force)

                    if ($decision.ShouldSync) {
                        $scriptArgs = @{}
                        if ($decision.Recreate) {
                            $scriptArgs["Recreate"] = $true
                            $scriptArgs["PromoteLanes"] = $true
                        }

                        $runOutput = @(& $installScript @scriptArgs *>&1 | ForEach-Object { $_.ToString() })
                        foreach ($line in $runOutput) {
                            $manualLines.Add($line) | Out-Null
                        }

                        # Recompute snapshot after sync and persist atomically
                        $postSnap = Get-CurrentSnapshot -CanonicalExe $canonicalExe -LanesExe $lanesExe -DesktopLnk $desktopLnk -StartMenuLnk $startMenuLnk -TaskbarDir $taskbarDir -ImplicitTaskbarDir $implicitTaskbarDir
                        $stateRecord = [ordered]@{
                            canonicalExe  = $postSnap.canonicalExe
                            canonicalSig  = $postSnap.canonicalSig
                            lanesSig      = $postSnap.lanesSig
                            desktopSig    = $postSnap.desktopSig
                            startMenuSig  = $postSnap.startMenuSig
                            taskbarDirSig = $postSnap.taskbarDirSig
                            lastReason    = $decision.Reason
                            lastAgent     = $agentKind
                            updatedAtUtc  = [DateTimeOffset]::UtcNow.ToString("o")
                        }

                        if (-not (Test-Path -LiteralPath $baseDir -PathType Container)) {
                            New-Item -ItemType Directory -Path $baseDir -Force | Out-Null
                        }
                        $tmpState = "$statePath.tmp.$PID"
                        $jsonState = $stateRecord | ConvertTo-Json -Depth 4
                        [System.IO.File]::WriteAllText($tmpState, $jsonState, $utf8NoBom)
                        Move-Item -LiteralPath $tmpState -Destination $statePath -Force

                        $summary = ($runOutput | Where-Object { $_ -match '^\[(PROMOTE|CREATE|UPDATE|RECREATE|REFRESH-IN-PLACE|CLEANUP)' }) -join " ; "
                        if ([string]::IsNullOrWhiteSpace($summary)) {
                            $summary = "checked (no shortcut changes needed)"
                        }
                        Write-HookLog "reason=$($decision.Reason) recreate=$($decision.Recreate) -> $summary"
                    }
                }
            } finally {
                if ($acquired) {
                    try { $mutex.ReleaseMutex() } catch {}
                }
                $mutex.Dispose()
            }
        } elseif ($agentKind -eq "manual") {
            $manualLines.Add("[OK] Velox shortcuts already up-to-date (reason=$($decision.Reason)).") | Out-Null
        }
    }
} catch {
    Write-HookLog "ERROR: $($_.Exception.Message)"
    if ($agentKind -eq "manual") {
        $manualLines.Add("[ERROR] $($_.Exception.Message)") | Out-Null
    }
}

# Emit exact stdout required by the calling agent contract
if ($agentKind -eq "agy") {
    [Console]::Out.WriteLine('{"decision":"allow"}')
} elseif ($agentKind -eq "manual") {
    foreach ($l in $manualLines) {
        Write-Output $l
    }
}

exit 0
