param([string]$AgentKind = "")

try {
    [Console]::InputEncoding = [System.Text.UTF8Encoding]::new($false)
    [Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
} catch {}

function Exit-Hook {
    if ($AgentKind -eq "agy") {
        Write-Output "{}"
    }
    exit 0
}

$veloxSessionId = $env:VELOX_SESSION_ID
if ([string]::IsNullOrWhiteSpace($veloxSessionId)) { Exit-Hook }
$safeVeloxId = ($veloxSessionId.Trim() -replace '[^A-Za-z0-9_-]', '')
if ([string]::IsNullOrWhiteSpace($safeVeloxId)) { Exit-Hook }

$utf8NoBom = [System.Text.UTF8Encoding]::new($false)
try {
    $stdinReader = [System.IO.StreamReader]::new([Console]::OpenStandardInput(), $utf8NoBom, $true)
    try {
        $inputText = $stdinReader.ReadToEnd()
    } finally {
        $stdinReader.Dispose()
    }
} catch {
    $inputText = [Console]::In.ReadToEnd()
}
if ([string]::IsNullOrWhiteSpace($inputText)) { Exit-Hook }

try {
    $payload = $inputText | ConvertFrom-Json
} catch {
    Exit-Hook
}
if ($null -eq $payload) { Exit-Hook }

# AGY prompt and stop events: Velox decides what the agent is told (nothing unless
# auto-orchestration is on). Any failure stays silent so it never gets in the agent's way.
# Claude Code calls the same endpoint directly through an HTTP hook.
function Invoke-Orchestration {
    if ([string]::IsNullOrWhiteSpace($env:VELOX_GATEWAY_URL)) { return $null }
    try {
        $bytes = $utf8NoBom.GetBytes($inputText)
        $req = [System.Net.HttpWebRequest]::Create($env:VELOX_GATEWAY_URL.TrimEnd("/") + "/hooks/agy")
        $req.Method = "POST"
        $req.ContentType = "application/json; charset=utf-8"
        $req.Accept = "application/json"
        $req.Headers.Add("X-Velox-Session", $safeVeloxId)
        $req.Timeout = 3000
        $req.ReadWriteTimeout = 3000
        $req.Proxy = $null
        $stream = $req.GetRequestStream()
        try { $stream.Write($bytes, 0, $bytes.Length) } finally { $stream.Dispose() }
        $resp = $req.GetResponse()
        try {
            $reader = [System.IO.StreamReader]::new($resp.GetResponseStream(), $utf8NoBom)
            $text = $reader.ReadToEnd()
        } finally {
            $resp.Dispose()
        }
        if ([string]::IsNullOrWhiteSpace($text)) { return $null }
        return $text
    } catch {
        return $null
    }
}

$agentSessionId = $null
$transcriptPath = $null
$cwd = $null
$source = $null
$profile = $null

function Get-NonEmptyStringProp {
    param($Obj, [string[]]$Names)
    foreach ($name in $Names) {
        $prop = $Obj.PSObject.Properties[$name]
        if ($null -ne $prop -and $prop.Value -is [string] -and -not [string]::IsNullOrWhiteSpace($prop.Value)) {
            return $prop.Value.Trim()
        }
    }
    return $null
}

if ($AgentKind -eq "claude") {
    if ($null -ne (Get-NonEmptyStringProp $payload @("agent_id", "agentId"))) { Exit-Hook }
    $hookEvent = Get-NonEmptyStringProp $payload @("hook_event_name", "hookEventName")
    if ($hookEvent -and $hookEvent -ne "SessionStart") { Exit-Hook }
    $agentSessionId = Get-NonEmptyStringProp $payload @("session_id", "sessionId")
    $transcriptPath = Get-NonEmptyStringProp $payload @("transcript_path", "transcriptPath")
    $cwd = Get-NonEmptyStringProp $payload @("cwd")
    $source = Get-NonEmptyStringProp $payload @("source")

    if (-not [string]::IsNullOrWhiteSpace($env:CLAUDE_CONFIG_DIR)) {
        $leaf = Split-Path -Path $env:CLAUDE_CONFIG_DIR.TrimEnd('\', '/') -Leaf
        if ($leaf -match '^\.claude-([A-Za-z0-9_-]+)$') {
            $profile = $Matches[1]
        }
    }
    if (-not $profile -and $transcriptPath -and $transcriptPath -match '[\\/]\.claude-([A-Za-z0-9_-]+)[\\/]') {
        $profile = $Matches[1]
    }
} elseif ($AgentKind -eq "agy") {
    # Ignore AGY subagent conversations so invoke_subagent never hijacks the parent tab's resume ID.
    if ($null -ne (Get-NonEmptyStringProp $payload @("parentConversationId", "parent_conversation_id"))) { Exit-Hook }
    if ($null -ne (Get-NonEmptyStringProp $payload @("agentName", "agent_name"))) { Exit-Hook }
    $agentSessionId = Get-NonEmptyStringProp $payload @("conversationId", "conversation_id")
    $rootId = Get-NonEmptyStringProp $payload @("rootConversationId", "root_conversation_id")
    if ($rootId -and $agentSessionId -and -not $rootId.Equals($agentSessionId, [System.StringComparison]::OrdinalIgnoreCase)) {
        Exit-Hook
    }
    $transcriptPath = Get-NonEmptyStringProp $payload @("transcriptPath", "transcript_path")
    if ($payload.workspacePaths -and $payload.workspacePaths.Count -gt 0 -and $payload.workspacePaths[0] -is [string]) {
        $cwd = $payload.workspacePaths[0]
    }
    $source = "pre-invocation"

    # Isolated AGY account (Velox preset or agy2-style launcher): its own app data dir
    # ~/.gemini/antigravity-cli-<name>, named by VELOX_AGY_PROFILE.
    $isolatedProfile = $null
    $agyDataDir = "antigravity-cli"
    if ($env:VELOX_AGY_PROFILE -and $env:VELOX_AGY_PROFILE.Trim() -match '^[A-Za-z0-9_-]+$') {
        $isolatedProfile = $env:VELOX_AGY_PROFILE.Trim()
        $agyDataDir = "antigravity-cli-$isolatedProfile"
    }

    # Defense-in-depth: AGY subagent transcripts start at step 0 with a SYSTEM_MESSAGE instead of USER_INPUT.
    $probePath = $transcriptPath
    if (-not $probePath -or -not (Test-Path -LiteralPath $probePath -PathType Leaf)) {
        $probePath = Join-Path $HOME ".gemini\$agyDataDir\brain\$agentSessionId\.system_generated\logs\transcript.jsonl"
    }
    if ($probePath -and (Test-Path -LiteralPath $probePath -PathType Leaf)) {
        try {
            $reader = [System.IO.StreamReader]::new($probePath)
            try {
                $firstLine = $reader.ReadLine()
            } finally {
                $reader.Dispose()
            }
            if ($firstLine -and $firstLine.Contains('"step_index":0') -and $firstLine.Contains('"source":"SYSTEM"') -and $firstLine.Contains('"type":"SYSTEM_MESSAGE"')) {
                Exit-Hook
            }
        } catch {}
    }

    $activeProfilePath = Join-Path $HOME ".gemini\antigravity-cli\profiles\.active"
    if ($isolatedProfile) {
        $profile = $isolatedProfile
    } elseif (Test-Path -LiteralPath $activeProfilePath -PathType Leaf) {
        try {
            $active = (Get-Content -LiteralPath $activeProfilePath -Raw -ErrorAction SilentlyContinue).Trim()
            if ($active -match '^[A-Za-z0-9_-]+$') {
                $profile = $active
            }
        } catch {}
    }
} else {
    Exit-Hook
}

if ([string]::IsNullOrWhiteSpace($agentSessionId)) { Exit-Hook }

$linksDir = $env:VELOX_AGENT_LINKS_DIR
if ([string]::IsNullOrWhiteSpace($linksDir)) {
    $baseDir = if (-not [string]::IsNullOrWhiteSpace($env:VELOX_CONFIG_DIR)) {
        $env:VELOX_CONFIG_DIR
    } else {
        Join-Path $env:APPDATA "velox"
    }
    $linksDir = Join-Path $baseDir "agent-links"
}

try {
    if (-not (Test-Path -LiteralPath $linksDir -PathType Container)) {
        New-Item -ItemType Directory -Path $linksDir -Force | Out-Null
    }
    $linkPath = Join-Path $linksDir "$safeVeloxId.json"
    $record = [ordered]@{
        veloxSessionId = $safeVeloxId
        agent = $AgentKind
        agentSessionId = $agentSessionId
        transcriptPath = $transcriptPath
        cwd = $cwd
        profile = $profile
        source = $source
        updatedAtMs = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
    }
    $json = $record | ConvertTo-Json -Compress
    $tmpPath = "$linkPath.tmp.$PID"
    [System.IO.File]::WriteAllText($tmpPath, $json, [System.Text.UTF8Encoding]::new($false))
    Move-Item -LiteralPath $tmpPath -Destination $linkPath -Force
} catch {
    if ($tmpPath -and (Test-Path -LiteralPath $tmpPath -PathType Leaf)) {
        Remove-Item -LiteralPath $tmpPath -Force -ErrorAction SilentlyContinue
    }
}

if ($AgentKind -eq "agy") {
    $text = Invoke-Orchestration
    if ($text) {
        Write-Output $text
        exit 0
    }
}

Exit-Hook
