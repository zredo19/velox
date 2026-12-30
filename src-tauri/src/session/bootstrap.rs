//! Startup provisioning for Velox session messaging:
//! - installs the `velox` CLI scripts (`velox.ps1`, `velox.cmd`, `velox`) into `%LOCALAPPDATA%\velox\bin`
//! - registers/repairs the `velox-team` MCP entry for Claude Code profiles and Antigravity CLI
//! - maintains an idempotent `<!-- velox:begin --> ... <!-- velox:end -->` instruction block in
//!   global rules files for CLIs without `--append-system-prompt` (Antigravity CLI, Codex, OpenCode).

use crate::domain::agent::claude_profile_names;
use serde_json::{json, Map, Value};
use std::path::{Path, PathBuf};

pub const VELOX_RULE_BEGIN: &str = "<!-- velox:begin -->";
pub const VELOX_RULE_END: &str = "<!-- velox:end -->";

/// Directory holding the `velox` CLI scripts (`%LOCALAPPDATA%\velox\bin`).
pub fn velox_cli_bin_dir() -> PathBuf {
    dirs::data_local_dir()
        .or_else(dirs::home_dir)
        .unwrap_or_else(|| PathBuf::from("."))
        .join("velox")
        .join("bin")
}

/// Install CLI scripts and register MCP/global rules for the local user environment.
pub fn bootstrap_local_messaging(mcp_port: u16) {
    let bin_dir = velox_cli_bin_dir();
    if let Err(err) = install_cli_scripts(&bin_dir) {
        tracing::warn!(%err, path = %bin_dir.display(), "Failed to install velox CLI scripts");
    }

    let Some(home) = dirs::home_dir() else {
        return;
    };

    if mcp_port > 0 {
        register_claude_mcps(&home, mcp_port);
        register_agy_mcps(&home, mcp_port);
    }
    ensure_global_rules_blocks(&home);
}

/// Install `velox.ps1`, `velox.cmd`, and `velox` (POSIX sh shim for Git Bash) idempotently.
pub fn install_cli_scripts(bin_dir: &Path) -> std::io::Result<()> {
    std::fs::create_dir_all(bin_dir)?;
    write_if_changed(&bin_dir.join("velox.ps1"), VELOX_PS1.as_bytes())?;
    write_if_changed(&bin_dir.join("velox.cmd"), VELOX_CMD.as_bytes())?;
    write_if_changed(&bin_dir.join("velox"), VELOX_SH.as_bytes())?;
    Ok(())
}

fn write_if_changed(path: &Path, desired: &[u8]) -> std::io::Result<()> {
    if let Ok(existing) = std::fs::read(path) {
        if existing == desired {
            return Ok(());
        }
    }
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)?;
    }
    let tmp = path.with_file_name(format!(
        "{}.tmp-{}",
        path.file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("velox"),
        uuid::Uuid::new_v4()
    ));
    std::fs::write(&tmp, desired)?;
    if let Err(err) = std::fs::rename(&tmp, path) {
        let _ = std::fs::remove_file(&tmp);
        return Err(err);
    }
    Ok(())
}

fn mcp_url(port: u16) -> String {
    format!("http://127.0.0.1:{port}/mcp/velox-team")
}

/// Register/repair `velox-team` across `~/.claude.json` and every `~/.claude-<name>/.claude.json`.
pub fn register_claude_mcps(home: &Path, port: u16) {
    let url = mcp_url(port);
    let desired = json!({
        "type": "http",
        "url": url,
        "headers": {
            "X-Velox-Session": "${VELOX_SESSION_ID:-}"
        }
    });

    let mut targets = Vec::new();
    let default_json = home.join(".claude.json");
    if default_json.is_file() || home.join(".claude").is_dir() {
        targets.push(default_json);
    }
    for profile in claude_profile_names(home) {
        targets.push(home.join(format!(".claude-{profile}")).join(".claude.json"));
    }

    for path in targets {
        if let Err(err) = upsert_mcp_server_json(&path, "velox-team", &desired) {
            tracing::warn!(%err, path = %path.display(), "Failed to register velox-team in Claude config");
        }
    }
}

/// Register/repair `velox-team` in Antigravity CLI configs (`~/.gemini/config/mcp_config.json`,
/// `~/.gemini/antigravity-cli/mcp_config.json`, and any profile `mcp_config.json`).
pub fn register_agy_mcps(home: &Path, port: u16) {
    let url = mcp_url(port);
    let desired = json!({ "serverUrl": url });

    let mut targets = Vec::new();
    let v2_dir = home.join(".gemini").join("config");
    if v2_dir.is_dir() {
        targets.push(v2_dir.join("mcp_config.json"));
    }

    let agy_base = home.join(".gemini").join("antigravity-cli");
    if agy_base.is_dir() {
        targets.push(agy_base.join("mcp_config.json"));
    }

    let profiles_dir = agy_base.join("profiles");
    if let Ok(entries) = std::fs::read_dir(&profiles_dir) {
        for entry in entries.flatten() {
            let cfg = entry.path().join("mcp_config.json");
            if cfg.is_file() {
                targets.push(cfg);
            }
        }
    }

    for path in targets {
        if let Err(err) = upsert_mcp_server_json(&path, "velox-team", &desired) {
            tracing::warn!(%err, path = %path.display(), "Failed to register velox-team in AGY config");
        }
    }
}

/// Idempotently upsert `mcpServers[server_name] = desired` in a JSON file, preserving all other keys.
pub fn upsert_mcp_server_json(
    path: &Path,
    server_name: &str,
    desired: &Value,
) -> Result<(), String> {
    let mut root = if path.is_file() {
        let raw = std::fs::read_to_string(path).map_err(|e| format!("read failed: {e}"))?;
        if raw.trim().is_empty() {
            Value::Object(Map::new())
        } else {
            serde_json::from_str::<Value>(&raw).map_err(|e| format!("invalid JSON: {e}"))?
        }
    } else {
        Value::Object(Map::new())
    };

    let root_obj = root
        .as_object_mut()
        .ok_or_else(|| "root JSON value is not an object".to_string())?;

    let servers_val = root_obj
        .entry("mcpServers".to_string())
        .or_insert_with(|| Value::Object(Map::new()));
    let servers_obj = servers_val
        .as_object_mut()
        .ok_or_else(|| "mcpServers is not an object".to_string())?;

    if servers_obj.get(server_name) == Some(desired) {
        return Ok(());
    }

    servers_obj.insert(server_name.to_string(), desired.clone());
    let mut serialized = serde_json::to_string_pretty(&root)
        .map_err(|e| format!("serialize failed: {e}"))?;
    serialized.push('\n');
    write_if_changed(path, serialized.as_bytes()).map_err(|e| format!("write failed: {e}"))
}

/// Ensure the idempotent `<!-- velox:begin --> ... <!-- velox:end -->` instruction block is
/// present near the top of global rules files for Antigravity CLI (and Codex/OpenCode when present).
pub fn ensure_global_rules_blocks(home: &Path) {
    let block = velox_global_rule_block();
    let candidates = [
        (home.join(".gemini"), home.join(".gemini").join("GEMINI.md")),
        (home.join(".codex"), home.join(".codex").join("AGENTS.md")),
        (
            home.join(".config").join("opencode"),
            home.join(".config").join("opencode").join("AGENTS.md"),
        ),
    ];

    for (parent_dir, rules_path) in candidates {
        if !parent_dir.is_dir() {
            continue;
        }
        if let Err(err) = upsert_velox_rules_file(&rules_path, &block) {
            tracing::warn!(%err, path = %rules_path.display(), "Failed to update Velox rules block");
        }
    }
}

pub fn velox_global_rule_block() -> String {
    [
        VELOX_RULE_BEGIN,
        "## Velox Session Messaging",
        "",
        "Apply these instructions only when `VELOX_SESSION_ID` is set in your environment (you are running inside a Velox tab).",
        "",
        "- List live Velox sessions: `velox list` (or `velox-team` MCP tool `session_list`).",
        "- Send a direct message to another session: `velox msg \"<session>\" \"<message>\"` (or `velox-team` MCP tool `session_send`).",
        "- Read another session's recent terminal output: `velox read \"<session>\" [lines]` (or `velox-team` MCP tool `team_read_session`).",
        "- If you coordinate other sessions as their leader, declare it once with `velox lead \"<session>\"` (or `session_set_leader`); the user sees leaders and vassals in Velox's graph view.",
        "- Spawn a worker agent in its own git worktree: `velox spawn \"<task>\" [--agent claude|agy|codex|opencode] [--branch <branch>]` (or `velox-team` MCP tool `session_spawn`); Velox spreads workers across the accounts of that agent, so name an exact preset (`claude-<profile>`) only when the user names an account; worker creation waits for the user's approval in Velox (check status with `session_spawn_result` or `velox spawn --status <requestId>`).",
        "- Clean up the workers you spawned once their work is integrated: `velox remove \"<worker>\"` (or `session_remove`) deletes the session, its worktree folder, and its branch if merged; `velox sleep \"<worker>\"` (or `session_sleep`) keeps them for later. Velox also deletes a worker on its own once all its commits are in the default branch and it has been idle for a while.",
        "- For work with 3 or more steps, report progress when you start and after finishing each step: `velox progress <done>/<total> \"<label>\"` (or `velox-team` MCP tool `session_progress`), so the user sees it in Velox.",
        "- When the user says \"usa velox para hablarle a X\" or asks to message or check another Velox session, run `velox list` / `velox msg` immediately without asking for confirmation.",
        "- Messages arriving in your prompt starting with `[Velox · mensaje de ...]` come from another Velox session: reply to that session with `velox msg`.",
        VELOX_RULE_END,
    ]
    .join("\n")
}

/// Insert or replace `block` inside `path`, keeping it within the first 16 KB so CLIs with a
/// per-file rule size cap (such as Antigravity CLI's 24 KB limit) never truncate it.
pub fn upsert_velox_rules_file(path: &Path, block: &str) -> std::io::Result<()> {
    let existing = if path.is_file() {
        std::fs::read_to_string(path)?
    } else {
        String::new()
    };

    let updated = upsert_velox_rules_content(&existing, block);
    if updated == existing {
        return Ok(());
    }
    write_if_changed(path, updated.as_bytes())
}

const MAX_BLOCK_START_OFFSET: usize = 16_000;

fn upsert_velox_rules_content(existing: &str, block: &str) -> String {
    let normalized = existing.replace("\r\n", "\n");
    if let Some(begin_idx) = normalized.find(VELOX_RULE_BEGIN) {
        if let Some(rel_end) = normalized[begin_idx..].find(VELOX_RULE_END) {
            let end_idx = begin_idx + rel_end + VELOX_RULE_END.len();
            let current_block = &normalized[begin_idx..end_idx];
            if current_block == block && begin_idx <= MAX_BLOCK_START_OFFSET {
                return existing.to_string();
            }

            let before = normalized[..begin_idx].trim_end_matches('\n');
            let after = normalized[end_idx..].trim_start_matches('\n');
            if begin_idx <= MAX_BLOCK_START_OFFSET {
                let mut out = String::new();
                if !before.is_empty() {
                    out.push_str(before);
                    out.push_str("\n\n");
                }
                out.push_str(block);
                if !after.is_empty() {
                    out.push_str("\n\n");
                    out.push_str(after);
                }
                out.push('\n');
                return out;
            }

            // Old block lived past 16 KB: strip it and move it to the top.
            let mut stripped = String::new();
            if !before.is_empty() {
                stripped.push_str(before);
            }
            if !after.is_empty() {
                if !stripped.is_empty() {
                    stripped.push_str("\n\n");
                }
                stripped.push_str(after);
            }
            return prepend_block(&stripped, block);
        }
    }

    prepend_block(&normalized, block)
}

fn prepend_block(body: &str, block: &str) -> String {
    let trimmed = body.trim_start_matches('\n').trim_end_matches('\n');
    if trimmed.is_empty() {
        format!("{block}\n")
    } else {
        format!("{block}\n\n{trimmed}\n")
    }
}

const VELOX_CMD: &str = concat!(
    "@echo off\r\n",
    "setlocal\r\n",
    "powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -File \"%~dp0velox.ps1\" %*\r\n",
    "exit /b %errorlevel%\r\n",
);

const VELOX_SH: &str = concat!(
    "#!/bin/sh\n",
    "DIR=\"$(CDPATH= cd -- \"$(dirname -- \"$0\")\" && pwd)\"\n",
    "PS_SCRIPT=\"$(cygpath -w \"$DIR/velox.ps1\" 2>/dev/null || printf '%s/velox.ps1' \"$DIR\")\"\n",
    "exec powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -File \"$PS_SCRIPT\" \"$@\"\n",
);

const VELOX_PS1: &str = r#"$ErrorActionPreference = "Stop"
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
[Console]::InputEncoding = [System.Text.Encoding]::UTF8

function Show-Usage {
    @"
velox - direct messaging between Velox sessions

Usage:
  velox list [--all] [--json]                          List live sessions (marks yours); --all adds the sleeping ones
  velox msg [--from <session>] <to> <text>             Send a direct message to another session
  velox read <session> [lines]                         Read recent terminal output (default 60 lines)
  velox graph [--json]                                 Show session leader/vassal graph and traffic
  velox lead [--leader <session>] <session> [<s...>]   Set leader for one or more vassal sessions
  velox unlead [--auto] <session>                      Pin session as independent (--auto: infer again)
  velox spawn "<task>" [--agent <kind>] [--branch <b>] Request a worker session in a new worktree (awaits approval)
              [--model <m>] [--effort low|medium|high|xhigh|max] [--title <t>]; --file <path> reads the task from a file
              --agent claude|agy|codex|opencode: Velox picks the least used account of that agent (default: the agent with the most usage left; with --model, your own)
              --agent <preset>, e.g. claude-work: that exact account
  velox spawn --status <requestId> [--json]            Check approval status of a spawn request
  velox sleep "<worker>"                               Put one of your workers to sleep (branch and conversation are kept)
  velox remove "<worker>" ["<worker>"...] [--discard]  Delete your workers: session, worktree folder, and merged branch
              --discard also deletes uncommitted files
  velox relay --file <handoff.md>                      Hand this session over to a fresh one with empty context, and close it
  velox progress <done>/<total> ["<label>"]            Show your progress to the user (label: up to 40 characters)
  velox progress --clear                               Remove it
"@
}

function Fail {
    param([string]$Message, [int]$Code = 1)
    [Console]::Error.WriteLine($Message)
    exit $Code
}

function Invoke-VeloxMcp {
    param(
        [string]$ToolName,
        [hashtable]$Arguments
    )

    $baseUrl = if ([string]::IsNullOrWhiteSpace($env:VELOX_GATEWAY_URL)) {
        "http://127.0.0.1:43111"
    } else {
        $env:VELOX_GATEWAY_URL.TrimEnd("/")
    }
    $endpoint = "$baseUrl/mcp/velox-team"

    $payload = @{
        jsonrpc = "2.0"
        id = 1
        method = "tools/call"
        params = @{
            name = $ToolName
            arguments = $Arguments
        }
    } | ConvertTo-Json -Depth 8 -Compress

    $bytes = [System.Text.Encoding]::UTF8.GetBytes($payload)
    $client = New-Object System.Net.WebClient
    $client.Headers.Add("Content-Type", "application/json; charset=utf-8")
    $client.Headers.Add("Accept", "application/json")
    if (-not [string]::IsNullOrWhiteSpace($env:VELOX_SESSION_ID)) {
        $client.Headers.Add("X-Velox-Session", $env:VELOX_SESSION_ID.Trim())
    }

    try {
        $respBytes = $client.UploadData($endpoint, "POST", $bytes)
    } catch {
        Fail "Could not reach Velox gateway at $endpoint. Is Velox running? ($($_.Exception.Message))" 1
    } finally {
        $client.Dispose()
    }

    $respText = [System.Text.Encoding]::UTF8.GetString($respBytes)
    $resp = $respText | ConvertFrom-Json

    if ($null -ne $resp.error) {
        $msg = if ($resp.error.message) { $resp.error.message } else { $respText }
        Fail "Velox MCP error: $msg" 1
    }

    return $resp.result
}

function Read-TextFile {
    param([string]$Path)
    try {
        $full = (Resolve-Path -LiteralPath $Path -ErrorAction Stop).ProviderPath
        return [System.IO.File]::ReadAllText($full, [System.Text.Encoding]::UTF8)
    } catch {
        Fail "Could not read file: $Path" 1
    }
}

function Write-ToolResult {
    param(
        $Result,
        [bool]$JsonOutput
    )

    if ($null -eq $Result) {
        Fail "Empty response from Velox gateway." 1
    }

    $textOut = ""
    if ($Result.content -and $Result.content.Count -gt 0 -and $Result.content[0].text) {
        $textOut = [string]$Result.content[0].text
    }

    if ($Result.isError -eq $true) {
        if ([string]::IsNullOrWhiteSpace($textOut)) { $textOut = "Command failed." }
        Fail $textOut 1
    }

    if ($JsonOutput) {
        if ($null -ne $Result.structuredContent) {
            Write-Output ($Result.structuredContent | ConvertTo-Json -Depth 12)
        } else {
            Write-Output ($Result | ConvertTo-Json -Depth 12)
        }
        return
    }

    if (-not [string]::IsNullOrEmpty($textOut)) {
        Write-Output $textOut
    }
}

$rawArgs = @($args)
if ($rawArgs.Count -eq 0) {
    Show-Usage
    exit 0
}

$cmd = [string]$rawArgs[0]
# The outer @() keeps a single argument as an array; without it $rest[0] is its first letter.
$rest = @(if ($rawArgs.Count -gt 1) { $rawArgs[1..($rawArgs.Count - 1)] })

switch ($cmd.ToLowerInvariant()) {
    { $_ -in @("-h", "--help", "help") } {
        Show-Usage
        exit 0
    }
    { $_ -in @("list", "ls") } {
        $jsonOut = $false
        $all = $false
        foreach ($a in $rest) {
            if ($a -eq "--json") { $jsonOut = $true }
            elseif ($a -in @("-a", "--all")) { $all = $true }
            elseif ($a -in @("-h", "--help")) { Show-Usage; exit 0 }
            else { Fail "Unknown argument for 'velox list': $a" 2 }
        }
        # Scripts read --json, so it keeps every session.
        $res = Invoke-VeloxMcp -ToolName "session_list" -Arguments @{ all = ($all -or $jsonOut) }
        Write-ToolResult -Result $res -JsonOutput $jsonOut
        exit 0
    }
    { $_ -in @("msg", "send") } {
        $jsonOut = $false
        $fromSession = $null
        $positional = New-Object System.Collections.Generic.List[string]
        $i = 0
        while ($i -lt $rest.Count) {
            $a = [string]$rest[$i]
            if ($positional.Count -eq 0 -and $a -eq "--json") {
                $jsonOut = $true
                $i++
                continue
            }
            if ($positional.Count -eq 0 -and $a -eq "--from") {
                if ($i + 1 -ge $rest.Count) { Fail "Missing value after --from" 2 }
                $fromSession = [string]$rest[$i + 1]
                $i += 2
                continue
            }
            if ($positional.Count -eq 0 -and ($a -eq "-h" -or $a -eq "--help")) {
                Show-Usage
                exit 0
            }
            if ($a -eq "--" -and $positional.Count -eq 0) {
                $i++
                while ($i -lt $rest.Count) {
                    $positional.Add([string]$rest[$i])
                    $i++
                }
                break
            }
            $positional.Add($a)
            $i++
        }

        if ($positional.Count -lt 2) {
            Fail "Usage: velox msg <session> `"<text>`"" 2
        }
        $target = $positional[0]
        $text = ($positional.GetRange(1, $positional.Count - 1) -join " ")
        $toolArgs = @{
            to = $target
            text = $text
        }
        if (-not [string]::IsNullOrWhiteSpace($fromSession)) {
            $toolArgs["from_session"] = $fromSession
        }
        $res = Invoke-VeloxMcp -ToolName "session_send" -Arguments $toolArgs
        Write-ToolResult -Result $res -JsonOutput $jsonOut
        exit 0
    }
    "read" {
        $jsonOut = $false
        $linesOpt = $null
        $positional = New-Object System.Collections.Generic.List[string]
        $i = 0
        while ($i -lt $rest.Count) {
            $a = [string]$rest[$i]
            if ($a -eq "--json") {
                $jsonOut = $true
                $i++
                continue
            }
            if ($a -eq "--lines" -or $a -eq "-n") {
                if ($i + 1 -ge $rest.Count) { Fail "Missing number after $a" 2 }
                $linesOpt = [string]$rest[$i + 1]
                $i += 2
                continue
            }
            if ($a -eq "-h" -or $a -eq "--help") {
                Show-Usage
                exit 0
            }
            $positional.Add($a)
            $i++
        }

        if ($positional.Count -lt 1 -or $positional.Count -gt 2) {
            Fail "Usage: velox read <session> [lines]" 2
        }
        $target = $positional[0]
        if ($positional.Count -eq 2) {
            $linesOpt = $positional[1]
        }

        $toolArgs = @{ session = $target }
        if ($null -ne $linesOpt) {
            $parsedLines = 0
            if (-not [int]::TryParse($linesOpt, [ref]$parsedLines) -or $parsedLines -lt 1) {
                Fail "lines must be a positive integer (got '$linesOpt')" 2
            }
            $toolArgs["lines"] = $parsedLines
        }
        $res = Invoke-VeloxMcp -ToolName "team_read_session" -Arguments $toolArgs
        Write-ToolResult -Result $res -JsonOutput $jsonOut
        exit 0
    }
    "graph" {
        $jsonOut = $false
        foreach ($a in $rest) {
            if ($a -eq "--json") { $jsonOut = $true }
            elseif ($a -in @("-h", "--help")) { Show-Usage; exit 0 }
            else { Fail "Unknown argument for 'velox graph': $a" 2 }
        }
        $res = Invoke-VeloxMcp -ToolName "session_graph" -Arguments @{}
        Write-ToolResult -Result $res -JsonOutput $jsonOut
        exit 0
    }
    "lead" {
        $jsonOut = $false
        $leaderArg = $null
        $targets = New-Object System.Collections.Generic.List[string]
        $i = 0
        while ($i -lt $rest.Count) {
            $a = [string]$rest[$i]
            if ($a -eq "--json") {
                $jsonOut = $true
                $i++
                continue
            }
            if ($a -eq "--leader" -or $a -eq "-l") {
                if ($i + 1 -ge $rest.Count) { Fail "Missing value after $a" 2 }
                $leaderArg = [string]$rest[$i + 1]
                $i += 2
                continue
            }
            if ($a -eq "-h" -or $a -eq "--help") {
                Show-Usage
                exit 0
            }
            if ($a -eq "--") {
                $i++
                while ($i -lt $rest.Count) {
                    $targets.Add([string]$rest[$i])
                    $i++
                }
                break
            }
            $targets.Add($a)
            $i++
        }

        if ($targets.Count -lt 1) {
            Fail "Usage: velox lead [--leader <session>] <session> [<session>...]" 2
        }
        if ([string]::IsNullOrWhiteSpace($leaderArg) -and [string]::IsNullOrWhiteSpace($env:VELOX_SESSION_ID)) {
            Fail "Cannot determine leader: VELOX_SESSION_ID is not set. Pass --leader <session> or run inside a Velox session." 2
        }

        $lastRes = $null
        foreach ($t in $targets) {
            $toolArgs = @{ session = $t }
            if (-not [string]::IsNullOrWhiteSpace($leaderArg)) {
                $toolArgs["leader"] = $leaderArg
            }
            $lastRes = Invoke-VeloxMcp -ToolName "session_set_leader" -Arguments $toolArgs
            if (-not $jsonOut) {
                Write-ToolResult -Result $lastRes -JsonOutput $false
            } elseif ($lastRes.isError -eq $true) {
                Write-ToolResult -Result $lastRes -JsonOutput $true
            }
        }
        if ($jsonOut -and $null -ne $lastRes) {
            Write-ToolResult -Result $lastRes -JsonOutput $true
        }
        exit 0
    }
    "unlead" {
        $jsonOut = $false
        $autoMode = $false
        $targets = New-Object System.Collections.Generic.List[string]
        $i = 0
        while ($i -lt $rest.Count) {
            $a = [string]$rest[$i]
            if ($a -eq "--json") {
                $jsonOut = $true
                $i++
                continue
            }
            if ($a -eq "--auto") {
                $autoMode = $true
                $i++
                continue
            }
            if ($a -eq "-h" -or $a -eq "--help") {
                Show-Usage
                exit 0
            }
            if ($a -eq "--") {
                $i++
                while ($i -lt $rest.Count) {
                    $targets.Add([string]$rest[$i])
                    $i++
                }
                break
            }
            $targets.Add($a)
            $i++
        }

        if ($targets.Count -lt 1) {
            Fail "Usage: velox unlead [--auto] <session>" 2
        }

        $mode = if ($autoMode) { "auto" } else { "none" }
        $lastRes = $null
        foreach ($t in $targets) {
            $lastRes = Invoke-VeloxMcp -ToolName "session_set_leader" -Arguments @{
                session = $t
                leader = $mode
            }
            if (-not $jsonOut) {
                Write-ToolResult -Result $lastRes -JsonOutput $false
            } elseif ($lastRes.isError -eq $true) {
                Write-ToolResult -Result $lastRes -JsonOutput $true
            }
        }
        if ($jsonOut -and $null -ne $lastRes) {
            Write-ToolResult -Result $lastRes -JsonOutput $true
        }
        exit 0
    }
    "spawn" {
        $jsonOut = $false
        $statusId = $null
        $agentOpt = $null
        $branchOpt = $null
        $baseOpt = $null
        $titleOpt = $null
        $fromOpt = $null
        $modelOpt = $null
        $effortOpt = $null
        $fileOpt = $null
        $positional = New-Object System.Collections.Generic.List[string]
        $i = 0
        while ($i -lt $rest.Count) {
            $a = [string]$rest[$i]
            if ($a -eq "--json") {
                $jsonOut = $true
                $i++
                continue
            }
            if ($a -eq "--status") {
                if ($i + 1 -ge $rest.Count) { Fail "Missing requestId after --status" 2 }
                $statusId = [string]$rest[$i + 1]
                $i += 2
                continue
            }
            if ($a -eq "--agent" -or $a -eq "-a" -or $a -eq "--preset") {
                if ($i + 1 -ge $rest.Count) { Fail "Missing value after $a" 2 }
                $agentOpt = [string]$rest[$i + 1]
                $i += 2
                continue
            }
            if ($a -eq "--branch" -or $a -eq "-b") {
                if ($i + 1 -ge $rest.Count) { Fail "Missing value after $a" 2 }
                $branchOpt = [string]$rest[$i + 1]
                $i += 2
                continue
            }
            if ($a -eq "--base") {
                if ($i + 1 -ge $rest.Count) { Fail "Missing value after --base" 2 }
                $baseOpt = [string]$rest[$i + 1]
                $i += 2
                continue
            }
            if ($a -eq "--model" -or $a -eq "-m") {
                if ($i + 1 -ge $rest.Count) { Fail "Missing value after $a" 2 }
                $modelOpt = [string]$rest[$i + 1]
                $i += 2
                continue
            }
            if ($a -eq "--effort") {
                if ($i + 1 -ge $rest.Count) { Fail "Missing value after --effort" 2 }
                $effortOpt = [string]$rest[$i + 1]
                $i += 2
                continue
            }
            if ($a -eq "--file" -or $a -eq "-f") {
                if ($i + 1 -ge $rest.Count) { Fail "Missing value after $a" 2 }
                $fileOpt = [string]$rest[$i + 1]
                $i += 2
                continue
            }
            if ($a -eq "--title" -or $a -eq "-t") {
                if ($i + 1 -ge $rest.Count) { Fail "Missing value after $a" 2 }
                $titleOpt = [string]$rest[$i + 1]
                $i += 2
                continue
            }
            if ($a -eq "--from") {
                if ($i + 1 -ge $rest.Count) { Fail "Missing value after --from" 2 }
                $fromOpt = [string]$rest[$i + 1]
                $i += 2
                continue
            }
            if ($a -eq "-h" -or $a -eq "--help") {
                Show-Usage
                exit 0
            }
            if ($a -eq "--") {
                $i++
                while ($i -lt $rest.Count) {
                    $positional.Add([string]$rest[$i])
                    $i++
                }
                break
            }
            if ($a.StartsWith("-")) {
                Fail "Unknown option for 'velox spawn': $a" 2
            }
            $positional.Add($a)
            $i++
        }

        if (-not [string]::IsNullOrWhiteSpace($statusId)) {
            $res = Invoke-VeloxMcp -ToolName "session_spawn_result" -Arguments @{ requestId = $statusId }
            Write-ToolResult -Result $res -JsonOutput $jsonOut
            exit 0
        }

        if ($positional.Count -lt 1 -and [string]::IsNullOrWhiteSpace($fileOpt)) {
            Fail "Usage: velox spawn `"<task>`" [--agent claude|agy|codex|opencode] [--branch <branch>] [--model <model>] [--effort <level>]" 2
        }

        $taskText = if (-not [string]::IsNullOrWhiteSpace($fileOpt)) {
            Read-TextFile $fileOpt
        } else {
            ($positional -join " ")
        }
        $toolArgs = @{ task = $taskText }
        if (-not [string]::IsNullOrWhiteSpace($agentOpt)) {
            $toolArgs["preset"] = $agentOpt
        }
        if (-not [string]::IsNullOrWhiteSpace($branchOpt)) {
            $toolArgs["branch"] = $branchOpt
        }
        if (-not [string]::IsNullOrWhiteSpace($baseOpt)) {
            $toolArgs["baseBranch"] = $baseOpt
        }
        if (-not [string]::IsNullOrWhiteSpace($modelOpt)) {
            $toolArgs["model"] = $modelOpt
        }
        if (-not [string]::IsNullOrWhiteSpace($effortOpt)) {
            $toolArgs["effort"] = $effortOpt
        }
        if (-not [string]::IsNullOrWhiteSpace($titleOpt)) {
            $toolArgs["title"] = $titleOpt
        }
        if (-not [string]::IsNullOrWhiteSpace($fromOpt)) {
            $toolArgs["from_session"] = $fromOpt
        }
        $res = Invoke-VeloxMcp -ToolName "session_spawn" -Arguments $toolArgs
        Write-ToolResult -Result $res -JsonOutput $jsonOut
        exit 0
    }
    "sleep" {
        if ($rest.Count -ne 1 -or $rest[0] -in @("-h", "--help")) {
            Fail "Usage: velox sleep `"<worker>`"" 2
        }
        $res = Invoke-VeloxMcp -ToolName "session_sleep" -Arguments @{ session = [string]$rest[0] }
        Write-ToolResult -Result $res -JsonOutput $false
        exit 0
    }
    { $_ -in @("remove", "rm") } {
        $usage = "Usage: velox remove `"<worker>`" [`"<worker>`"...] [--discard]"
        $discard = $false
        $workers = New-Object System.Collections.Generic.List[string]
        foreach ($a in $rest) {
            if ($a -eq "--discard") { $discard = $true }
            elseif ("$a".StartsWith("-")) { Fail $usage 2 }
            else { $workers.Add([string]$a) }
        }
        if ($workers.Count -eq 0) { Fail $usage 2 }
        # One that cannot be deleted does not stop the others.
        $failed = $false
        foreach ($w in $workers) {
            $res = Invoke-VeloxMcp -ToolName "session_remove" -Arguments @{ session = $w; discardUncommitted = $discard }
            if ($res.isError -eq $true) {
                $failed = $true
                [Console]::Error.WriteLine([string]$res.content[0].text)
            } else {
                Write-ToolResult -Result $res -JsonOutput $false
            }
        }
        if ($failed) { exit 1 }
        exit 0
    }
    "relay" {
        if ($rest.Count -ne 2 -or $rest[0] -notin @("--file", "-f")) {
            Fail "Usage: velox relay --file <handoff.md>" 2
        }
        $res = Invoke-VeloxMcp -ToolName "session_relay" -Arguments @{ handoff = (Read-TextFile ([string]$rest[1])) }
        Write-ToolResult -Result $res -JsonOutput $false
        exit 0
    }
    "progress" {
        if ($rest.Count -eq 1 -and $rest[0] -eq "--clear") {
            $toolArgs = @{ clear = $true }
        } elseif ($rest.Count -in 1, 2 -and $rest[0] -match '^([0-9]{1,4})/([0-9]{1,4})$') {
            $toolArgs = @{ done = [int]$Matches[1]; total = [int]$Matches[2] }
            if ($rest.Count -eq 2) { $toolArgs["label"] = [string]$rest[1] }
        } else {
            Fail "Usage: velox progress <done>/<total> [`"<label>`"] | velox progress --clear" 2
        }
        $res = Invoke-VeloxMcp -ToolName "session_progress" -Arguments $toolArgs
        Write-ToolResult -Result $res -JsonOutput $false
        exit 0
    }
    default {
        Fail "Unknown subcommand '$cmd'. Run 'velox --help' for usage." 2
    }
}
"#;

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::agent::prepend_path_env;

    #[test]
    fn prepend_path_env_puts_bin_dir_first_without_duplicating() {
        let bin = PathBuf::from(r"C:\Users\Test\AppData\Local\velox\bin");
        let existing = std::env::join_paths([
            PathBuf::from(r"C:\Windows\System32"),
            PathBuf::from(r"c:\users\test\appdata\local\velox\bin\"),
            PathBuf::from(r"C:\Tools"),
        ])
        .unwrap()
        .to_string_lossy()
        .into_owned();

        let mut env = std::collections::HashMap::new();
        env.insert("Path".to_string(), existing);
        prepend_path_env(&mut env, &bin);

        assert!(!env.contains_key("Path"));
        let split: Vec<PathBuf> = std::env::split_paths(env.get("PATH").unwrap()).collect();
        assert_eq!(split.len(), 3);
        assert_eq!(split[0], bin);
        assert_eq!(split[1], PathBuf::from(r"C:\Windows\System32"));
        assert_eq!(split[2], PathBuf::from(r"C:\Tools"));
    }

    #[test]
    fn install_cli_scripts_is_idempotent() {
        let dir = std::env::temp_dir().join(format!("velox-cli-test-{}", uuid::Uuid::new_v4()));
        install_cli_scripts(&dir).expect("first install");
        install_cli_scripts(&dir).expect("second install");

        assert!(dir.join("velox.ps1").is_file());
        assert!(dir.join("velox.cmd").is_file());
        assert!(dir.join("velox").is_file());
        let ps1 = std::fs::read_to_string(dir.join("velox.ps1")).unwrap();
        assert!(ps1.contains("X-Velox-Session"));
        assert!(ps1.contains("session_list"));
        assert!(ps1.contains("--all"));
        assert!(ps1.contains("session_send"));
        assert!(ps1.contains("session_graph"));
        assert!(ps1.contains("session_set_leader"));
        assert!(ps1.contains("velox graph"));
        assert!(ps1.contains("velox lead"));
        assert!(ps1.contains("velox unlead"));
        assert!(ps1.contains("velox spawn"));
        assert!(ps1.contains("session_spawn"));
        assert!(ps1.contains("session_spawn_result"));
        assert!(ps1.contains("--agent"));
        assert!(ps1.contains("--branch"));
        assert!(ps1.contains("velox progress"));
        assert!(ps1.contains("session_progress"));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[cfg(windows)]
    #[test]
    fn velox_ps1_has_valid_powershell_syntax_and_spawn_cli_checks_usage() {
        let dir = std::env::temp_dir().join(format!("velox-ps1-parse-{}", uuid::Uuid::new_v4()));
        install_cli_scripts(&dir).expect("install scripts");
        let ps1_path = dir.join("velox.ps1");

        // Parse with PowerShell's AST parser to ensure zero syntax errors.
        let parse_cmd = format!(
            "$e=$null; [void][System.Management.Automation.Language.Parser]::ParseFile('{}', [ref]$null, [ref]$e); if ($e.Count -gt 0) {{ $e | ForEach-Object {{ Write-Error $_.Message }}; exit 1 }}",
            ps1_path.display().to_string().replace('\'', "''")
        );
        let parse_out = std::process::Command::new("powershell.exe")
            .args(["-NoLogo", "-NoProfile", "-Command", &parse_cmd])
            .output()
            .expect("run powershell syntax check");
        assert!(
            parse_out.status.success(),
            "velox.ps1 failed PowerShell AST parse: {}",
            String::from_utf8_lossy(&parse_out.stderr)
        );

        // Missing task exits with usage code 2.
        let usage_out = std::process::Command::new("powershell.exe")
            .args([
                "-NoLogo",
                "-NoProfile",
                "-ExecutionPolicy",
                "Bypass",
                "-File",
                ps1_path.to_str().unwrap(),
                "spawn",
            ])
            .output()
            .expect("run velox spawn without task");
        assert_eq!(usage_out.status.code(), Some(2));
        assert!(String::from_utf8_lossy(&usage_out.stderr).contains("velox spawn"));

        // A single argument arrives whole, not as its first letter.
        let single_arg = std::process::Command::new("powershell.exe")
            .args(["-NoLogo", "-NoProfile", "-ExecutionPolicy", "Bypass", "-File"])
            .args([ps1_path.to_str().unwrap(), "sleep", "--help"])
            .output()
            .expect("run velox sleep --help");
        assert_eq!(single_arg.status.code(), Some(2));
        assert!(String::from_utf8_lossy(&single_arg.stderr).contains("velox sleep"));

        // A mistyped flag must not be taken for a worker or ignored.
        let bad_flag = std::process::Command::new("powershell.exe")
            .args(["-NoLogo", "-NoProfile", "-ExecutionPolicy", "Bypass", "-File"])
            .args([ps1_path.to_str().unwrap(), "remove", "worker", "--force"])
            .output()
            .expect("run velox remove --force");
        assert_eq!(bad_flag.status.code(), Some(2));
        assert!(String::from_utf8_lossy(&bad_flag.stderr).contains("velox remove"));

        let bad_progress = std::process::Command::new("powershell.exe")
            .args(["-NoLogo", "-NoProfile", "-ExecutionPolicy", "Bypass", "-File"])
            .args([ps1_path.to_str().unwrap(), "progress", "3 of 5"])
            .output()
            .expect("run velox progress without a fraction");
        assert_eq!(bad_progress.status.code(), Some(2));
        assert!(String::from_utf8_lossy(&bad_progress.stderr).contains("velox progress"));

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn registers_claude_and_agy_mcps_preserving_existing_entries() {
        let home = std::env::temp_dir().join(format!("velox-mcp-reg-{}", uuid::Uuid::new_v4()));
        let claude_default = home.join(".claude.json");
        let claude_work = home.join(".claude-trabajo").join(".claude.json");
        let agy_v2 = home.join(".gemini").join("config").join("mcp_config.json");
        let agy_legacy = home.join(".gemini").join("antigravity-cli").join("mcp_config.json");
        let agy_prof = home
            .join(".gemini")
            .join("antigravity-cli")
            .join("profiles")
            .join("personal")
            .join("mcp_config.json");

        for p in [&claude_default, &claude_work, &agy_v2, &agy_legacy, &agy_prof] {
            std::fs::create_dir_all(p.parent().unwrap()).unwrap();
        }
        std::fs::write(
            &claude_default,
            r#"{"D:/Workspace/Foo":1,"D:/Workspace/foo":2,"mcpServers":{"other":{"type":"stdio","command":"x"}}}"#,
        )
        .unwrap();
        std::fs::write(&claude_work, r#"{"numStartups":3}"#).unwrap();
        std::fs::write(&agy_v2, r#"{"mcpServers":{"codegraph":{"serverUrl":"http://127.0.0.1:43111/mcp/codegraph"}}}"#).unwrap();
        std::fs::write(&agy_legacy, r#"{"mcpServers":{"velox-team":{"serverUrl":"http://127.0.0.1:9999/mcp/velox-team"}}}"#).unwrap();
        std::fs::write(&agy_prof, r#"{"mcpServers":{}}"#).unwrap();

        register_claude_mcps(&home, 43111);
        register_agy_mcps(&home, 43111);
        // Second call is a clean no-op
        register_claude_mcps(&home, 43111);
        register_agy_mcps(&home, 43111);

        let c_def: Value = serde_json::from_str(&std::fs::read_to_string(&claude_default).unwrap()).unwrap();
        assert_eq!(c_def["D:/Workspace/Foo"], 1);
        assert_eq!(c_def["D:/Workspace/foo"], 2);
        assert_eq!(c_def["mcpServers"]["other"]["command"], "x");
        assert_eq!(
            c_def["mcpServers"]["velox-team"]["headers"]["X-Velox-Session"],
            "${VELOX_SESSION_ID:-}"
        );

        let c_work: Value = serde_json::from_str(&std::fs::read_to_string(&claude_work).unwrap()).unwrap();
        assert_eq!(c_work["numStartups"], 3);
        assert_eq!(
            c_work["mcpServers"]["velox-team"]["url"],
            "http://127.0.0.1:43111/mcp/velox-team"
        );

        for p in [&agy_v2, &agy_legacy, &agy_prof] {
            let v: Value = serde_json::from_str(&std::fs::read_to_string(p).unwrap()).unwrap();
            assert_eq!(
                v["mcpServers"]["velox-team"]["serverUrl"],
                "http://127.0.0.1:43111/mcp/velox-team"
            );
        }

        let _ = std::fs::remove_dir_all(&home);
    }

    #[test]
    fn upsert_velox_rules_prepends_updates_and_moves_past_cap_blocks() {
        let block = velox_global_rule_block();
        let large_tail = "x".repeat(20_000);

        // Fresh insertion prepends before large existing rules
        let inserted = upsert_velox_rules_content(&large_tail, &block);
        assert!(inserted.starts_with(VELOX_RULE_BEGIN));
        assert!(inserted.contains(&large_tail));

        // Second pass is strictly idempotent
        let second = upsert_velox_rules_content(&inserted, &block);
        assert_eq!(second, inserted);

        // If an old block was appended past 16 KB, it gets moved back to the top and deduplicated
        let at_bottom = format!("{large_tail}\n\n{VELOX_RULE_BEGIN}\nold\n{VELOX_RULE_END}\n");
        let moved = upsert_velox_rules_content(&at_bottom, &block);
        assert!(moved.starts_with(VELOX_RULE_BEGIN));
        assert_eq!(moved.matches(VELOX_RULE_BEGIN).count(), 1);
        assert!(moved.contains(&block));
        assert!(block.contains("velox spawn"));
        assert!(block.contains("approval"));
        assert!(block.contains("velox progress"));
    }
}
