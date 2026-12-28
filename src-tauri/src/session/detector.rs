use crate::domain::agent::AgentKind;
use crate::domain::session::SessionStatus;
use regex::Regex;
use std::borrow::Cow;
use std::collections::{HashMap, HashSet};
use std::io::{BufRead, BufReader, ErrorKind};
use std::path::{Path, PathBuf};
use std::sync::{Arc, LazyLock, Mutex};
use std::time::SystemTime;

static ANSI_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"\x1B(?:\[[0-?]*[ -/]*[@-~]|\][^\x07\x1B]*(?:\x07|\x1B\\)|[@-Z\\-_])")
        .expect("valid ANSI regex")
});
static HORIZ_RULE_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^\s*[─━]{8,}").expect("valid HORIZ_RULE regex"));

const MAX_ACTIVITY_SCROLLBACK_BYTES: usize = 256 * 1024;

/// Live activity state read from an agent's rendered ConPTY screen.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AgentActivity {
    Working,
    Blocked,
    Idle,
}

fn join_lower(lines: &[&str]) -> String {
    lines.join("\n").to_lowercase()
}

fn has_any(text: &str, needles: &[&str]) -> bool {
    needles.iter().any(|n| text.contains(n))
}

/// Extracts the latest OSC window title (`ESC ] 0; ...` or `ESC ] 2; ...`) from raw PTY bytes.
pub fn last_osc_title(raw: &[u8]) -> String {
    let mut latest_range: Option<(usize, usize)> = None;
    let mut i = 0;
    while i + 4 <= raw.len() {
        if raw[i] == 0x1b && raw[i + 1] == b']' && (raw[i + 2] == b'0' || raw[i + 2] == b'2') && raw[i + 3] == b';' {
            let start = i + 4;
            let mut end = start;
            let mut next_i: Option<usize> = None;
            while end < raw.len() && end - start <= 512 {
                if raw[end] == 0x07 {
                    next_i = Some(end + 1);
                    break;
                }
                if raw[end] == 0x1b && end + 1 < raw.len() && raw[end + 1] == b'\\' {
                    next_i = Some(end + 2);
                    break;
                }
                end += 1;
            }
            if let Some(after) = next_i {
                if end > start {
                    latest_range = Some((start, end));
                }
                i = after;
            } else {
                // Unterminated or >512-byte OSC introducer: skip past it so subsequent valid
                // OSC titles in scrollback are still discovered.
                i = start;
            }
            continue;
        }
        i += 1;
    }
    match latest_range {
        Some((start, end)) => String::from_utf8_lossy(&raw[start..end]).into_owned(),
        None => String::new(),
    }
}

/// Renders visible terminal viewport lines for `raw_scrollback` via `vt100`.
pub fn render_screen_lines(raw_scrollback: &[u8], cols: u16, rows: u16) -> Vec<String> {
    let tail = if raw_scrollback.len() > MAX_ACTIVITY_SCROLLBACK_BYTES {
        &raw_scrollback[raw_scrollback.len() - MAX_ACTIVITY_SCROLLBACK_BYTES..]
    } else {
        raw_scrollback
    };
    let cols = cols.max(10);
    let rows = rows.max(2);
    let mut parser = vt100::Parser::new(rows, cols, 0);
    parser.process(tail);
    parser
        .screen()
        .rows(0, cols)
        .map(|row| row.trim_end().to_string())
        .collect()
}

fn detect_claude_activity(title: &str, lines: &[String]) -> Option<AgentActivity> {
    static BUSY_TITLE: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"^[\u{2800}-\u{28ff}\u{25d0}-\u{25d3}] ").unwrap());
    static IDLE_TITLE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^✳ ").unwrap());
    static INTERRUPT_LINE: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"^\s*[⏸⏵].*esc to interrupt(?:\s|·|$)").unwrap());
    static SPINNER_LINE: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"^\s*[*·✢✶✻✽]\s+\S.*…(?:\s+\(\d+[smh](?:\s|·)|\s*$)").unwrap()
    });
    static BG_SHELLS: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"^\s*[⏸⏵].*·\s+[1-9]\d*\s+shells?\s+(?:·|$)").unwrap());
    static BG_AGENTS: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"^\s*[*·✢✶✻✽]\s+Waiting for [1-9]\d* background agents? to finish\s*$")
            .unwrap()
    });
    static BOX_PROMPT: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^\s*[❯>]").unwrap());
    static EMPTY_PROMPT: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^\s*❯\s*$").unwrap());
    static PROCEED_CHOICE: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"(?im)^\s*❯?\s*\d\.\s*(?:yes|no)\b").unwrap());

    let filled: Vec<&str> = lines
        .iter()
        .map(String::as_str)
        .filter(|l| !l.trim().is_empty())
        .collect();
    let rules: Vec<usize> = lines
        .iter()
        .enumerate()
        .filter_map(|(i, l)| HORIZ_RULE_RE.is_match(l).then_some(i))
        .collect();
    let footer_slice: Vec<&str> = if let Some(&last_rule) = rules.last() {
        lines[last_rule + 1..].iter().map(String::as_str).collect()
    } else {
        lines.iter().map(String::as_str).collect()
    };
    let footer = join_lower(&footer_slice);
    let all_refs: Vec<&str> = lines.iter().map(String::as_str).collect();
    let screen = join_lower(&all_refs);

    let last_three = &filled[filled.len().saturating_sub(3)..];
    if join_lower(last_three).contains("showing detailed transcript") {
        return None;
    }

    if footer.contains("esc to cancel")
        && (footer.contains("enter to confirm")
            || (footer.contains("enter to select")
                && has_any(
                    &footer,
                    &[
                        "arrow keys",
                        "arrows to navigate",
                        "↑/↓ to navigate",
                        "↑↓ to navigate",
                    ],
                )))
    {
        return Some(AgentActivity::Blocked);
    }

    if BUSY_TITLE.is_match(title) {
        return Some(AgentActivity::Working);
    }
    let recent = &filled[filled.len().saturating_sub(12)..];
    if recent
        .iter()
        .any(|l| INTERRUPT_LINE.is_match(l) || SPINNER_LINE.is_match(l))
    {
        return Some(AgentActivity::Working);
    }
    let last_five = &filled[filled.len().saturating_sub(5)..];
    if last_five.iter().any(|l| BG_SHELLS.is_match(l)) {
        return Some(AgentActivity::Working);
    }
    if recent.iter().any(|l| BG_AGENTS.is_match(l)) {
        return Some(AgentActivity::Working);
    }

    if rules.len() >= 2 {
        let start = rules[rules.len() - 2] + 1;
        let end = rules[rules.len() - 1];
        if start < end && lines[start..end].iter().any(|l| BOX_PROMPT.is_match(l)) {
            return Some(AgentActivity::Idle);
        }
    }

    if screen.contains("do you want to proceed?") && PROCEED_CHOICE.is_match(&screen) {
        return Some(AgentActivity::Blocked);
    }

    if !lines.iter().any(|l| EMPTY_PROMPT.is_match(l))
        && (has_any(
            &screen,
            &[
                "waiting for permission",
                "do you want to allow this connection?",
                "tab to amend",
                "ctrl+e to explain",
                "review your answers",
                "skip interview and plan immediately",
            ],
        ) || (has_any(&screen, &["do you want to", "would you like to"])
            && has_any(&screen, &["yes", "❯"])))
    {
        return Some(AgentActivity::Blocked);
    }

    if IDLE_TITLE.is_match(title) {
        Some(AgentActivity::Idle)
    } else {
        None
    }
}

fn detect_agy_activity(title: &str, lines: &[String]) -> Option<AgentActivity> {
    static AGY_BUSY_TITLE: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"^[\u{2801}-\u{28ff}\u{25d0}-\u{25d3}]\s").unwrap());
    // Any non-blank braille spinner glyph followed by whitespace and non-whitespace text.
    // Covers tool calls ("⣟  Running command..."), thinking summaries ("⢿  Let me check..."),
    // and non-"-ing" status labels.
    static AGY_SPINNER: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"^\s*[\u{2801}-\u{28ff}]+\s+\S").unwrap());
    static AGY_BG_TASKS_BOTTOM: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"(?i)·\s*[1-9]\d*\s+(?:running\s+)?(?:background\s+)?(?:tasks?(?:\(s\))?|subagents?(?:\(s\))?|agents?(?:\(s\))?|shells?(?:\(s\))?)").unwrap()
    });
    static AGY_BG_TASKS_FOOTER: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"(?i)\b[1-9]\d*\s+(?:running\s+)?(?:background\s+)?(?:tasks?(?:\(s\))?|subagents?(?:\(s\))?|agents?(?:\(s\))?|shells?(?:\(s\))?)").unwrap()
    });
    static AGY_RUNNING_TASK_ROW: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"(?i)^\s*[●○◉◎\u{25d0}-\u{25d3}]\s+\[\d{2}:\d{2}:\d{2}\].*\brunning\b").unwrap()
    });
    static AGY_WAITING_BG: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(
            r"(?i)\bwaiting for [1-9]\d*\s+(?:background\s+)?(?:tasks?|subagents?|agents?|shells?)\b",
        )
        .unwrap()
    });
    static AGY_NAV_CONFIRM: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"navigate.*enter\s+(?:to\s+)?(?:confirm|select)").unwrap());
    static AGY_PROCEED_CHOICE: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"(?im)^\s*[>❯]?\s*\d+\.\s*(?:yes|no|allow|deny)\b").unwrap());
    static AGY_PROMPT_LINE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"^\s*>").unwrap());

    let all_refs: Vec<&str> = lines.iter().map(String::as_str).collect();
    let screen = join_lower(&all_refs);
    let filled: Vec<&str> = lines
        .iter()
        .map(String::as_str)
        .filter(|l| !l.trim().is_empty())
        .collect();
    let rules: Vec<usize> = lines
        .iter()
        .enumerate()
        .filter_map(|(i, l)| HORIZ_RULE_RE.is_match(l).then_some(i))
        .collect();
    let footer_slice: Vec<&str> = if let Some(&last_rule) = rules.last() {
        lines[last_rule + 1..].iter().map(String::as_str).collect()
    } else {
        filled[filled.len().saturating_sub(4)..].to_vec()
    };
    let footer = join_lower(&footer_slice);
    let bottom = &filled[filled.len().saturating_sub(5)..];
    let bottom_lower = join_lower(bottom);

    // Locate the ">" input box between consecutive horizontal rules (scanning bottom-up so a
    // running background-tasks panel framed by an extra bottom rule does not hide the prompt).
    let mut prompt_box_top_rule: Option<usize> = None;
    if rules.len() >= 2 {
        for r in (0..rules.len() - 1).rev() {
            let start = rules[r] + 1;
            let end = rules[r + 1];
            if start < end && lines[start..end].iter().any(|l| AGY_PROMPT_LINE.is_match(l)) {
                prompt_box_top_rule = Some(rules[r]);
                break;
            }
        }
    }

    // Blocked prompts take priority over working cues.
    if screen.contains("requesting permission for:")
        && has_any(
            &screen,
            &["do you want to proceed?", "tab amend", "edit command"],
        )
    {
        return Some(AgentActivity::Blocked);
    }
    if AGY_NAV_CONFIRM.is_match(&bottom_lower) || AGY_NAV_CONFIRM.is_match(&footer) {
        return Some(AgentActivity::Blocked);
    }
    if footer.contains("esc to cancel")
        && has_any(
            &footer,
            &[
                "enter to confirm",
                "enter to select",
                "tab to amend",
                "space to toggle",
            ],
        )
    {
        return Some(AgentActivity::Blocked);
    }
    if screen.contains("do you want to proceed?") && AGY_PROCEED_CHOICE.is_match(&screen) {
        return Some(AgentActivity::Blocked);
    }

    // Unambiguous working cues.
    if AGY_BUSY_TITLE.is_match(title) {
        return Some(AgentActivity::Working);
    }
    if has_any(
        &footer,
        &[
            "esc to cancel",
            "esc to interrupt",
            "esc cancel",
            "esc interrupt",
            "ctrl+c to cancel",
        ],
    ) {
        return Some(AgentActivity::Working);
    }
    if AGY_BG_TASKS_FOOTER.is_match(&footer)
        || bottom.iter().any(|l| AGY_BG_TASKS_BOTTOM.is_match(l))
    {
        return Some(AgentActivity::Working);
    }
    let task_panel: Vec<&str> = match prompt_box_top_rule {
        Some(top) => lines[top + 1..].iter().map(String::as_str).collect(),
        None => bottom.to_vec(),
    };
    if task_panel
        .iter()
        .any(|l| AGY_RUNNING_TASK_ROW.is_match(l))
    {
        return Some(AgentActivity::Working);
    }

    // Inspect only the live region directly above the input box so stale braille glyphs quoted
    // earlier in chat history cannot keep a finished session stuck in Working.
    let live_zone: Vec<&str> = match prompt_box_top_rule {
        Some(top) => {
            let above: Vec<&str> = lines[..top]
                .iter()
                .map(String::as_str)
                .filter(|l| !l.trim().is_empty())
                .collect();
            above[above.len().saturating_sub(4)..].to_vec()
        }
        None => filled[filled.len().saturating_sub(10)..].to_vec(),
    };
    if live_zone
        .iter()
        .any(|l| AGY_SPINNER.is_match(l) || AGY_WAITING_BG.is_match(l))
    {
        return Some(AgentActivity::Working);
    }

    // Only report Idle when the mounted ">" input box is visible with zero active cues.
    // Partial redraws / expanded views return None so callers keep the prior state.
    prompt_box_top_rule.map(|_| AgentActivity::Idle)
}

/// Classifies agent activity directly from rendered terminal lines and window title.
pub fn detect_activity_from_lines(
    kind: AgentKind,
    title: &str,
    lines: &[String],
) -> Option<AgentActivity> {
    match kind {
        AgentKind::Claude => detect_claude_activity(title, lines),
        AgentKind::Agy => detect_agy_activity(title, lines),
        AgentKind::Shell => Some(AgentActivity::Idle),
        AgentKind::Codex | AgentKind::OpenCode => {
            let filled: Vec<&str> = lines
                .iter()
                .map(String::as_str)
                .filter(|l| !l.trim().is_empty())
                .collect();
            let bottom = join_lower(&filled[filled.len().saturating_sub(8)..]);
            if has_any(&bottom, &["permission required", "allow command?", "[y/n]"]) {
                Some(AgentActivity::Blocked)
            } else if has_any(&bottom, &["esc interrupt", "esc to interrupt"]) {
                Some(AgentActivity::Working)
            } else {
                Some(AgentActivity::Idle)
            }
        }
    }
}

/// Renders raw ConPTY scrollback through `vt100` and classifies current agent activity.
pub fn detect_screen_activity(
    kind: AgentKind,
    raw_scrollback: &[u8],
    cols: u16,
    rows: u16,
) -> Option<AgentActivity> {
    let title = last_osc_title(raw_scrollback);
    let lines = render_screen_lines(raw_scrollback, cols, rows);
    detect_activity_from_lines(kind, &title, &lines)
}

/// Returns `true` when the agent inside a PTY is ready to accept direct prompt input
/// (TUI/shell prompt is mounted and not blocked on a permission/selection prompt).
pub fn is_agent_ready_for_input(
    kind: AgentKind,
    raw_scrollback: &[u8],
    cols: u16,
    rows: u16,
) -> bool {
    let title = last_osc_title(raw_scrollback);
    let lines = render_screen_lines(raw_scrollback, cols, rows);
    let activity = detect_activity_from_lines(kind, &title, &lines);
    if activity == Some(AgentActivity::Blocked) {
        return false;
    }

    match kind {
        AgentKind::Shell => lines.iter().any(|l| !l.trim().is_empty()),
        AgentKind::Claude => matches!(
            activity,
            Some(AgentActivity::Idle | AgentActivity::Working)
        ),
        AgentKind::Agy => {
            let has_rule = lines.iter().any(|l| HORIZ_RULE_RE.is_match(l));
            let has_agy_cue = lines.iter().any(|l| {
                let t = l.trim();
                t == ">"
                    || t.starts_with("> ")
                    || l.contains("Antigravity")
                    || l.contains("Gemini")
            });
            has_rule && has_agy_cue
        }
        AgentKind::Codex | AgentKind::OpenCode => lines.iter().any(|l| {
            let t = l.trim();
            t.starts_with('›')
                || t == ">"
                || t.starts_with("> ")
                || l.to_ascii_lowercase().contains("ask anything")
                || HORIZ_RULE_RE.is_match(l)
        }),
    }
}

fn strip_ansi_cow(input: &str) -> Cow<'_, str> {
    if !input.as_bytes().contains(&0x1b) {
        return Cow::Borrowed(input);
    }
    ANSI_RE.replace_all(input, "")
}

/// Remove CSI and OSC ANSI terminal escape sequences from text.
pub fn strip_ansi(input: &str) -> String {
    strip_ansi_cow(input).into_owned()
}

/// Heuristically classify agent lifecycle status from a streamed PTY chunk.
pub fn detect_status_from_output(kind: AgentKind, raw_chunk: &[u8]) -> Option<SessionStatus> {
    static AGY_CHUNK_SPINNER: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"(?m)^\s*[\u{2801}-\u{28ff}]+\s+\S").unwrap());
    static AGY_CHUNK_NAV: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"navigate.*enter\s+(?:to\s+)?(?:confirm|select)").unwrap());

    // Only inspect the tail of large output bursts (builds/diffs) to keep PTY reads cheap,
    // aligned to a UTF-8 char boundary so split multi-byte chars do not become U+FFFD.
    let slice = if raw_chunk.len() > 4096 {
        let mut start = raw_chunk.len() - 4096;
        let limit = (start + 3).min(raw_chunk.len());
        while start < limit && (raw_chunk[start] & 0xC0) == 0x80 {
            start += 1;
        }
        &raw_chunk[start..]
    } else {
        raw_chunk
    };
    let text = String::from_utf8_lossy(slice);
    let clean = strip_ansi_cow(&text);
    let trimmed = clean.trim();
    if trimmed.is_empty() {
        return None;
    }

    let lower = trimmed.to_ascii_lowercase();

    if kind == AgentKind::Agy {
        let is_agy_blocked = lower.contains("allow once")
            || lower.contains("do you want to proceed")
            || lower.contains("requesting permission for:")
            || lower.contains("[y/n]")
            || lower.contains("(y/n)")
            || lower.contains("permission required")
            || AGY_CHUNK_NAV.is_match(&lower)
            || (lower.contains("esc to cancel")
                && has_any(
                    &lower,
                    &[
                        "enter to confirm",
                        "enter to select",
                        "tab to amend",
                        "space to toggle",
                    ],
                ));
        if is_agy_blocked {
            return Some(SessionStatus::Blocked);
        }

        // In Antigravity CLI, "esc to cancel" in the footer and braille spinners mean actively
        // working, and ">" stays painted inside the input box even mid-turn.
        if has_any(
            &lower,
            &[
                "esc to cancel",
                "esc to interrupt",
                "ctrl+c to cancel",
                "task(s)",
                "subagent(s)",
            ],
        ) || AGY_CHUNK_SPINNER.is_match(trimmed)
        {
            return Some(SessionStatus::Running);
        }

        if trimmed.chars().filter(|c| !c.is_control()).count() >= 4 {
            return Some(SessionStatus::Running);
        }
        return None;
    }

    if lower.contains("allow once")
        || lower.contains("do you want to proceed")
        || lower.contains("[y/n]")
        || lower.contains("(y/n)")
        || lower.contains("permission required")
        || lower.contains("esc to cancel")
    {
        return Some(SessionStatus::Blocked);
    }

    if trimmed.contains('❯')
        || lower.contains("ask anything")
        || trimmed.lines().any(|line| {
            let l = line.trim();
            l == ">" || l.starts_with("> ") || l.starts_with("PS ")
        })
    {
        return Some(SessionStatus::Idle);
    }

    if trimmed.chars().filter(|c| !c.is_control()).count() >= 4 {
        return Some(SessionStatus::Running);
    }

    None
}

pub fn is_uuid(s: &str) -> bool {
    let trimmed = s.trim();
    trimmed.len() == 36 && uuid::Uuid::try_parse(trimmed).is_ok()
}

fn normalize_path(p: &str) -> String {
    p.trim()
        .replace('/', "\\")
        .trim_end_matches('\\')
        .to_ascii_lowercase()
}

/// Claude config dirs that may hold transcripts for a given Velox profile.
pub fn claude_config_bases(profile: Option<&str>) -> Vec<PathBuf> {
    let Some(home) = dirs::home_dir() else {
        return Vec::new();
    };
    match profile {
        Some(p) => vec![home.join(format!(".claude-{p}"))],
        None => std::iter::once(home.join(".claude"))
            .chain(
                crate::domain::agent::claude_profile_names(&home)
                    .into_iter()
                    .map(|p| home.join(format!(".claude-{p}"))),
            )
            .collect(),
    }
}

/// Claude stores transcripts in `projects/<cwd with every non-alphanumeric char replaced by '-'>`.
pub fn claude_project_dir_name(cwd: &str) -> String {
    cwd.trim()
        .trim_end_matches(['\\', '/'])
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() { c } else { '-' })
        .collect()
}

/// Project directories (across profile bases) whose name matches `cwd`.
fn claude_project_dirs_for_cwd(profile: Option<&str>, cwd: &str) -> Vec<PathBuf> {
    let encoded = claude_project_dir_name(cwd).to_ascii_lowercase();
    let with_suffix = format!("{encoded}.");
    let mut out = Vec::new();
    for base in claude_config_bases(profile) {
        let Ok(entries) = std::fs::read_dir(base.join("projects")) else {
            continue;
        };
        for entry in entries.flatten() {
            let path = entry.path();
            if !path.is_dir() {
                continue;
            }
            let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
                continue;
            };
            let lower = name.to_ascii_lowercase();
            if lower == encoded || lower.starts_with(&with_suffix) {
                out.push(path);
            }
        }
    }
    out
}

enum TranscriptCheck {
    HasMessages,
    Empty,
    TransientError(String),
}

fn inspect_claude_transcript(path: &Path) -> TranscriptCheck {
    let file = match std::fs::File::open(path) {
        Ok(f) => f,
        Err(err) if err.kind() == ErrorKind::NotFound => return TranscriptCheck::Empty,
        Err(err) => return TranscriptCheck::TransientError(err.to_string()),
    };
    let has_messages = BufReader::new(file)
        .lines()
        .map_while(Result::ok)
        .any(|line| {
            line.contains("\"type\":\"user\"")
                || line.contains("\"type\": \"user\"")
                || line.contains("\"type\":\"assistant\"")
                || line.contains("\"type\": \"assistant\"")
        });
    if has_messages {
        TranscriptCheck::HasMessages
    } else {
        TranscriptCheck::Empty
    }
}

/// Extract a Claude profile name (`personal`, `trabajo`, ...) from a config dir or transcript
/// path containing a `.claude-<profile>` segment. Returns `None` for the default `.claude` dir.
pub fn claude_profile_from_transcript_path(path: &str) -> Option<String> {
    for component in Path::new(path).components() {
        let Some(name) = component.as_os_str().to_str() else {
            continue;
        };
        if let Some(profile) = name.strip_prefix(".claude-") {
            if !profile.is_empty()
                && profile
                    .chars()
                    .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
            {
                return Some(profile.to_string());
            }
        }
    }
    None
}

fn find_claude_transcript_in_bases(
    bases: &[PathBuf],
    file_name: &str,
) -> Option<(PathBuf, Option<String>)> {
    for base in bases {
        let Ok(entries) = std::fs::read_dir(base.join("projects")) else {
            continue;
        };
        for entry in entries.flatten() {
            let candidate = entry.path().join(file_name);
            if candidate.is_file() {
                let owner = base
                    .file_name()
                    .and_then(|n| n.to_str())
                    .and_then(|n| n.strip_prefix(".claude-"))
                    .map(ToOwned::to_owned);
                return Some((candidate, owner));
            }
        }
    }
    None
}

/// Locate the transcript file for a Claude session ID, checking `profile` first and falling back
/// to all Claude config directories so a profile switch inside a tab never loses its conversation.
/// Returns `(transcript_path, owning_profile)`.
pub fn find_claude_transcript_with_profile(
    profile: Option<&str>,
    session_id: &str,
) -> Option<(PathBuf, Option<String>)> {
    let file_name = format!("{session_id}.jsonl");
    let primary = claude_config_bases(profile);
    if let Some(hit) = find_claude_transcript_in_bases(&primary, &file_name) {
        return Some(hit);
    }
    if profile.is_some() {
        let fallback: Vec<PathBuf> = claude_config_bases(None)
            .into_iter()
            .filter(|b| !primary.contains(b))
            .collect();
        return find_claude_transcript_in_bases(&fallback, &file_name);
    }
    None
}

/// Locate the transcript file for a Claude session ID in any project dir of the profile.
pub fn find_claude_transcript(profile: Option<&str>, session_id: &str) -> Option<PathBuf> {
    find_claude_transcript_with_profile(profile, session_id).map(|(path, _)| path)
}

fn agy_root() -> Option<PathBuf> {
    Some(dirs::home_dir()?.join(".gemini").join("antigravity-cli"))
}

/// Every AGY app data dir: the default one plus each isolated account
/// (`~/.gemini/antigravity-cli-<name>`). Conversation ids are UUIDs, unique across them.
pub(crate) fn agy_roots() -> Vec<PathBuf> {
    dirs::home_dir()
        .map(|home| crate::domain::agent::agy_app_data_dirs(&home))
        .unwrap_or_default()
}

/// Read the active Antigravity credential profile name from `~/.gemini/antigravity-cli/profiles/.active`.
pub fn read_active_agy_profile() -> Option<String> {
    let raw = std::fs::read_to_string(agy_root()?.join("profiles").join(".active")).ok()?;
    let trimmed = raw.trim();
    if !trimmed.is_empty()
        && trimmed
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
    {
        Some(trimmed.to_string())
    } else {
        None
    }
}

/// Whether an AGY transcript file belongs to a subagent conversation (whose step 0 is a
/// `SYSTEM` / `SYSTEM_MESSAGE` dispatch from its parent instead of `USER_INPUT`).
pub fn is_agy_subagent_transcript(path: &Path) -> bool {
    let Ok(file) = std::fs::File::open(path) else {
        return false;
    };
    let Some(Ok(first_line)) = BufReader::new(file).lines().next() else {
        return false;
    };
    let Ok(val) = serde_json::from_str::<serde_json::Value>(&first_line) else {
        return false;
    };
    val.get("step_index").and_then(|v| v.as_u64()) == Some(0)
        && val.get("source").and_then(|v| v.as_str()) == Some("SYSTEM")
        && val.get("type").and_then(|v| v.as_str()) == Some("SYSTEM_MESSAGE")
}

/// Whether `session_id` points at an AGY subagent conversation on disk.
pub fn is_agy_subagent_conversation(session_id: &str) -> bool {
    if !is_uuid(session_id) {
        return false;
    }
    for root in agy_roots() {
        let logs = root
            .join("brain")
            .join(session_id)
            .join(".system_generated")
            .join("logs");
        let compact = logs.join("transcript.jsonl");
        if compact.is_file() {
            return is_agy_subagent_transcript(&compact);
        }
        let full = logs.join("transcript_full.jsonl");
        if full.is_file() {
            return is_agy_subagent_transcript(&full);
        }
    }
    false
}

pub fn agy_conversation_exists(session_id: &str) -> bool {
    is_uuid(session_id)
        && agy_roots().iter().any(|root| {
            root.join("conversations")
                .join(format!("{session_id}.db"))
                .is_file()
        })
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AgyHistoryEntry {
    pub timestamp_ms: i64,
    pub workspace: String,
    pub conversation_id: Option<String>,
}

/// `(path, len, mtime)` of one `history.jsonl`, the cache key for its parsed entries.
type AgyHistoryStamp = (PathBuf, u64, SystemTime);

struct AgyHistoryCache {
    stamps: Vec<AgyHistoryStamp>,
    entries: Arc<Vec<AgyHistoryEntry>>,
}

static AGY_HISTORY_CACHE: Mutex<Option<AgyHistoryCache>> = Mutex::new(None);

fn parse_agy_history(raw: &str) -> impl Iterator<Item = AgyHistoryEntry> + '_ {
    raw.lines()
        .filter_map(|line| serde_json::from_str::<serde_json::Value>(line).ok())
        .map(|v| AgyHistoryEntry {
            timestamp_ms: v.get("timestamp").and_then(|t| t.as_i64()).unwrap_or(0),
            workspace: v
                .get("workspace")
                .and_then(|w| w.as_str())
                .map(normalize_path)
                .unwrap_or_default(),
            conversation_id: v
                .get("conversationId")
                .and_then(|c| c.as_str())
                .filter(|c| is_uuid(c))
                .map(ToOwned::to_owned),
        })
}

/// Parse every AGY `history.jsonl` (one entry per prompt; the default account's and each
/// isolated account's) into one list in time order, caching parsed entries by each file's
/// `(path, len, mtime)` so unchanged files are not re-read on 6s ticks.
pub fn read_agy_history_cached() -> Option<Arc<Vec<AgyHistoryEntry>>> {
    let paths: Vec<PathBuf> = agy_roots()
        .into_iter()
        .map(|root| root.join("history.jsonl"))
        .filter(|p| p.is_file())
        .collect();
    if paths.is_empty() {
        return None;
    }
    let stamps: Option<Vec<AgyHistoryStamp>> = paths
        .iter()
        .map(|p| {
            let meta = std::fs::metadata(p).ok()?;
            Some((p.clone(), meta.len(), meta.modified().ok()?))
        })
        .collect();

    if let Some(stamps) = stamps.as_ref() {
        let cache = AGY_HISTORY_CACHE.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(entry) = cache.as_ref() {
            if &entry.stamps == stamps {
                return Some(Arc::clone(&entry.entries));
            }
        }
    }

    let mut merged: Vec<AgyHistoryEntry> = Vec::new();
    let mut files_read = 0;
    for path in &paths {
        if let Ok(raw) = std::fs::read_to_string(path) {
            merged.extend(parse_agy_history(&raw));
            files_read += 1;
        }
    }
    if files_read == 0 {
        return None;
    }
    if files_read > 1 {
        // Each file is in prompt order; interleave them by time (stable for equal stamps).
        merged.sort_by_key(|e| e.timestamp_ms);
    }
    let entries = Arc::new(merged);

    if let Some(stamps) = stamps {
        let mut cache = AGY_HISTORY_CACHE.lock().unwrap_or_else(|e| e.into_inner());
        *cache = Some(AgyHistoryCache {
            stamps,
            entries: Arc::clone(&entries),
        });
    }

    Some(entries)
}

/// Every AGY `history.jsonl` (one entry per prompt), merged in time order.
pub fn read_agy_history() -> Option<Vec<AgyHistoryEntry>> {
    read_agy_history_cached().map(|arc| (*arc).clone())
}

/// Folder (normalized) where each AGY conversation was first used.
fn agy_origins(history: &[AgyHistoryEntry]) -> HashMap<String, String> {
    let mut origins = HashMap::new();
    for entry in history {
        if let Some(conv) = &entry.conversation_id {
            if !entry.workspace.is_empty() {
                origins
                    .entry(conv.clone())
                    .or_insert_with(|| entry.workspace.clone());
            }
        }
    }
    origins
}

/// Whether a conversation was started in `cwd` (Claude: transcript lives in that folder's project
/// dir; AGY: first prompt was sent from that folder).
pub fn agent_session_belongs_to_cwd(
    kind: AgentKind,
    profile: Option<&str>,
    cwd: &str,
    session_id: &str,
) -> bool {
    match kind {
        AgentKind::Claude => {
            let file_name = format!("{session_id}.jsonl");
            claude_project_dirs_for_cwd(profile, cwd)
                .iter()
                .any(|dir| dir.join(&file_name).is_file())
        }
        AgentKind::Agy => read_agy_history().is_some_and(|h| {
            agy_origins(&h).get(session_id) == Some(&normalize_path(cwd))
        }),
        _ => false,
    }
}

/// Result of checking whether a persisted `agent_session_id` can be safely resumed.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Resumability {
    Resumable,
    NotResumable(String),
}

/// Check whether `session_id` points at a conversation the CLI can resume with content, returning
/// an explicit reason when not resumable. Transient file-read locks on an existing transcript keep
/// it marked `Resumable` so we never orphan a conversation over a temporary I/O hiccup.
pub fn check_agent_session_resumable(
    kind: AgentKind,
    profile: Option<&str>,
    session_id: &str,
) -> Resumability {
    match kind {
        AgentKind::Claude => {
            if !is_uuid(session_id) {
                return Resumability::NotResumable("invalid Claude UUID".to_string());
            }
            let Some(path) = find_claude_transcript(profile, session_id) else {
                return Resumability::NotResumable(format!(
                    "Claude transcript {session_id}.jsonl not found (profile={profile:?})"
                ));
            };
            match inspect_claude_transcript(&path) {
                TranscriptCheck::HasMessages => Resumability::Resumable,
                TranscriptCheck::Empty => Resumability::NotResumable(format!(
                    "Claude transcript {} has no user/assistant messages",
                    path.display()
                )),
                TranscriptCheck::TransientError(err) => {
                    tracing::warn!(
                        path = %path.display(),
                        %err,
                        "Transient read error inspecting Claude transcript; keeping session ID for resume"
                    );
                    Resumability::Resumable
                }
            }
        }
        AgentKind::Agy => {
            if !is_uuid(session_id) {
                return Resumability::NotResumable("invalid AGY UUID".to_string());
            }
            if is_agy_subagent_conversation(session_id) {
                return Resumability::NotResumable(format!(
                    "AGY conversation {session_id} belongs to a subagent"
                ));
            }
            if agy_conversation_exists(session_id) {
                Resumability::Resumable
            } else {
                Resumability::NotResumable(format!(
                    "AGY conversation DB {session_id}.db not found"
                ))
            }
        }
        AgentKind::Codex | AgentKind::OpenCode => {
            if session_id.trim().is_empty() {
                Resumability::NotResumable("empty session id".to_string())
            } else {
                Resumability::Resumable
            }
        }
        AgentKind::Shell => Resumability::NotResumable("shell session".to_string()),
    }
}

/// Live unlinked AGY tab eligible for unique Enter-timestamp matching against `history.jsonl`.
#[derive(Debug, Clone)]
pub struct AgyMatchCandidate {
    pub velox_session_id: String,
    pub started_at_ms: i64,
    pub enter_timestamps_ms: Vec<i64>,
}

const AGY_ENTER_LOOKBACK_MS: i64 = 6_000;
const AGY_ENTER_FUTURE_TOLERANCE_MS: i64 = 500;

/// Pair unlinked live AGY tabs with `history.jsonl` prompts using the exact Enter timestamps Velox
/// sent to each PTY. Assigns a conversation ID ONLY when **exactly one** candidate tab received
/// Enter within `[-500ms, +6000ms]` before that prompt's `timestamp_ms`. Ambiguous simultaneous
/// prompts across multiple tabs are left unassigned so the AGY hook resolves them safely.
pub fn match_agy_history_entries(
    history: &[AgyHistoryEntry],
    unlinked_tabs: &[AgyMatchCandidate],
    claimed_conv_ids: &HashSet<String>,
    conv_exists: impl Fn(&str) -> bool,
) -> HashMap<String, String> {
    let mut assignments = HashMap::new();
    if unlinked_tabs.is_empty() {
        return assignments;
    }

    let min_relevant_entry_ms = unlinked_tabs
        .iter()
        .flat_map(|tab| {
            let min_enter = tab.started_at_ms - AGY_ENTER_FUTURE_TOLERANCE_MS;
            tab.enter_timestamps_ms
                .iter()
                .copied()
                .filter(move |&enter_ms| enter_ms >= min_enter)
        })
        .min()
        .map(|min_enter| min_enter - AGY_ENTER_FUTURE_TOLERANCE_MS);

    let Some(min_entry_ms) = min_relevant_entry_ms else {
        return assignments;
    };

    let mut assigned_tabs: HashSet<&str> = HashSet::new();
    let mut claimed: HashSet<String> = claimed_conv_ids.clone();

    for entry in history.iter().rev() {
        if entry.timestamp_ms > 0 && entry.timestamp_ms < min_entry_ms {
            break;
        }
        let Some(conv_id) = entry.conversation_id.as_deref() else {
            continue;
        };
        if claimed.contains(conv_id) {
            continue;
        }

        // Match timestamp windows BEFORE calling `conv_exists` so out-of-window or ambiguous
        // entries never pay disk stat / transcript JSON parse overhead.
        let mut unique_tab: Option<&str> = None;
        let mut ambiguous = false;
        for tab in unlinked_tabs {
            if assigned_tabs.contains(tab.velox_session_id.as_str()) {
                continue;
            }
            let in_window = tab.enter_timestamps_ms.iter().any(|&enter_ms| {
                enter_ms >= tab.started_at_ms - AGY_ENTER_FUTURE_TOLERANCE_MS
                    && entry.timestamp_ms >= enter_ms - AGY_ENTER_FUTURE_TOLERANCE_MS
                    && entry.timestamp_ms - enter_ms <= AGY_ENTER_LOOKBACK_MS
            });
            if in_window {
                if unique_tab.is_some() {
                    ambiguous = true;
                    break;
                }
                unique_tab = Some(tab.velox_session_id.as_str());
            }
        }

        if !ambiguous {
            if let Some(tab_id) = unique_tab {
                if conv_exists(conv_id) {
                    assigned_tabs.insert(tab_id);
                    claimed.insert(conv_id.to_string());
                    assignments.insert(tab_id.to_string(), conv_id.to_string());
                    if assigned_tabs.len() == unlinked_tabs.len() {
                        break;
                    }
                }
            }
        }
    }

    assignments
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn claude_project_dir_name_matches_claude_encoding() {
        assert_eq!(claude_project_dir_name(r"D:\Workspace"), "D--Workspace");
        assert_eq!(
            claude_project_dir_name(r"D:\Workspace\winhands background\"),
            "D--Workspace-winhands-background"
        );
    }

    #[test]
    fn strip_ansi_removes_csi_and_osc_sequences() {
        let input = "\x1B[31mHello\x1B[0m \x1B]0;Window Title\x07World";
        assert_eq!(strip_ansi(input), "Hello World");
    }

    #[test]
    fn detect_status_identifies_blocked_approval_prompts() {
        assert_eq!(
            detect_status_from_output(
                AgentKind::Claude,
                b"\x1b[33mDo you want to proceed [Y/n]\x1b[0m"
            ),
            Some(SessionStatus::Blocked)
        );
        assert_eq!(
            detect_status_from_output(AgentKind::OpenCode, b"Permission required: Allow once"),
            Some(SessionStatus::Blocked)
        );
    }

    #[test]
    fn detect_status_identifies_idle_and_running_output() {
        assert_eq!(
            detect_status_from_output(AgentKind::OpenCode, b"Ask anything..."),
            Some(SessionStatus::Idle)
        );
        assert_eq!(
            detect_status_from_output(AgentKind::Claude, b"Compiling velox v0.1.0"),
            Some(SessionStatus::Running)
        );
    }

    #[test]
    fn detect_screen_activity_handles_claude_and_agy_states() {
        let claude_ready = "\
─────────────\n\
❯ \n\
─────────────\n\
  bypass permissions on\n";
        let raw_claude_idle = claude_ready.as_bytes();
        assert_eq!(
            detect_screen_activity(AgentKind::Claude, raw_claude_idle, 80, 12),
            Some(AgentActivity::Idle)
        );
        assert!(is_agent_ready_for_input(AgentKind::Claude, raw_claude_idle, 80, 12));

        let agy_ps_boot = b"Windows PowerShell\r\nPS D:\\Workspace\\velox> ";
        assert!(!is_agent_ready_for_input(AgentKind::Agy, agy_ps_boot, 100, 24));

        let agy_ready = "\
        Antigravity CLI 1.5.3\n\
────────────────────────────────────────────────────────────\n\
>\n\
────────────────────────────────────────────────────────────\n";
        assert_eq!(
            detect_screen_activity(AgentKind::Agy, agy_ready.as_bytes(), 100, 24),
            Some(AgentActivity::Idle)
        );
        assert!(is_agent_ready_for_input(AgentKind::Agy, agy_ready.as_bytes(), 100, 24));

        let agy_trust_blocked = "\
Do you trust the contents of this project?\n\
> Yes, I trust this folder\n\
  ↑/↓ Navigate · enter Confirm\n";
        assert_eq!(
            detect_screen_activity(AgentKind::Agy, agy_trust_blocked.as_bytes(), 100, 24),
            Some(AgentActivity::Blocked)
        );
        assert!(!is_agent_ready_for_input(
            AgentKind::Agy,
            agy_trust_blocked.as_bytes(),
            100,
            24
        ));

        let osc = b"\x1b]0;\xe2\xa0\x8b Working\x07";
        assert_eq!(last_osc_title(osc), "⠋ Working");
        assert_eq!(
            detect_screen_activity(AgentKind::Claude, osc, 80, 12),
            Some(AgentActivity::Working)
        );
    }

    #[test]
    fn agy_enter_matching_assigns_unique_candidate_and_skips_ambiguous_tabs() {
        let conv1 = "11111111-1111-4111-8111-111111111111";
        let conv2 = "22222222-2222-4222-8222-222222222222";
        let conv_claimed = "33333333-3333-4333-8333-333333333333";

        let history = vec![
            AgyHistoryEntry {
                timestamp_ms: 10_200,
                workspace: r"d:\workspace".to_string(),
                conversation_id: Some(conv1.to_string()),
            },
            AgyHistoryEntry {
                timestamp_ms: 25_300,
                workspace: r"d:\workspace\velox".to_string(),
                conversation_id: Some(conv2.to_string()),
            },
            AgyHistoryEntry {
                timestamp_ms: 40_100,
                workspace: r"d:\workspace".to_string(),
                conversation_id: Some(conv_claimed.to_string()),
            },
        ];

        let tabs = vec![
            AgyMatchCandidate {
                velox_session_id: "agy-tab-1".to_string(),
                started_at_ms: 9_000,
                enter_timestamps_ms: vec![10_000],
            },
            AgyMatchCandidate {
                velox_session_id: "agy-tab-2".to_string(),
                started_at_ms: 9_000,
                enter_timestamps_ms: vec![25_000],
            },
        ];

        let mut claimed = HashSet::new();
        claimed.insert(conv_claimed.to_string());

        let matched = match_agy_history_entries(&history, &tabs, &claimed, |_| true);
        assert_eq!(matched.get("agy-tab-1").map(String::as_str), Some(conv1));
        assert_eq!(matched.get("agy-tab-2").map(String::as_str), Some(conv2));

        // Simultaneous Enters within the same window are ambiguous: assign neither.
        let ambiguous_tabs = vec![
            AgyMatchCandidate {
                velox_session_id: "agy-tab-a".to_string(),
                started_at_ms: 9_000,
                enter_timestamps_ms: vec![10_000],
            },
            AgyMatchCandidate {
                velox_session_id: "agy-tab-b".to_string(),
                started_at_ms: 9_000,
                enter_timestamps_ms: vec![10_050],
            },
        ];
        let ambiguous_history = vec![AgyHistoryEntry {
            timestamp_ms: 10_250,
            workspace: r"d:\workspace".to_string(),
            conversation_id: Some(conv1.to_string()),
        }];
        let matched_ambiguous =
            match_agy_history_entries(&ambiguous_history, &ambiguous_tabs, &HashSet::new(), |_| {
                true
            });
        assert!(
            matched_ambiguous.is_empty(),
            "ambiguous simultaneous prompts must not guess tab ownership"
        );
    }

    #[test]
    fn claude_profile_from_transcript_path_extracts_profile_or_none() {
        assert_eq!(
            claude_profile_from_transcript_path(
                r"C:\Users\Asus\.claude-personal\projects\D--Workspace\abc.jsonl"
            ),
            Some("personal".to_string())
        );
        assert_eq!(
            claude_profile_from_transcript_path(
                r"C:\Users\Asus\.claude-trabajo\projects\D--Workspace\abc.jsonl"
            ),
            Some("trabajo".to_string())
        );
        assert_eq!(
            claude_profile_from_transcript_path(
                r"C:\Users\Asus\.claude\projects\D--Workspace\abc.jsonl"
            ),
            None
        );
    }

    #[test]
    fn is_agy_subagent_transcript_distinguishes_subagent_from_user_chat() {
        let dir = std::env::temp_dir().join(format!("velox-agy-sub-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();

        let sub_path = dir.join("sub.jsonl");
        std::fs::write(
            &sub_path,
            "{\"step_index\":0,\"source\":\"SYSTEM\",\"type\":\"SYSTEM_MESSAGE\",\"content\":\"[Message] sender=parent\"}\n",
        )
        .unwrap();
        assert!(is_agy_subagent_transcript(&sub_path));

        let user_path = dir.join("user.jsonl");
        std::fs::write(
            &user_path,
            "{\"step_index\":0,\"source\":\"USER_EXPLICIT\",\"type\":\"USER_INPUT\",\"content\":\"hola\"}\n",
        )
        .unwrap();
        assert!(!is_agy_subagent_transcript(&user_path));

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn last_osc_title_skips_unterminated_and_oversized_sequences() {
        let mut raw = Vec::new();
        raw.extend_from_slice(b"\x1b]0;first-title\x07");
        // Unterminated OSC title >512 bytes should NOT overwrite latest or abort scanning.
        raw.extend_from_slice(b"\x1b]2;");
        raw.extend_from_slice(&vec![b'x'; 600]);
        // Subsequent valid OSC title MUST still be detected.
        raw.extend_from_slice(b"\x1b]0;\xe2\x9c\xb3 Idle Title\x07");
        assert_eq!(last_osc_title(&raw), "✳ Idle Title");

        // Unterminated OSC at end of buffer must preserve previous valid title.
        let raw2 = b"\x1b]0;good\x07\x1b]2;unterminated-tail";
        assert_eq!(last_osc_title(raw2), "good");
    }

    #[test]
    fn detect_agy_working_during_thinking_non_ing_tool_calls_footer_and_bg_tasks() {
        // 1. Thinking summary whose first word does NOT end in "-ing"
        let agy_thinking = "\
152.9k in | 19.2k out | 15.3k thinking\n\
● Read(src/lib/agentActivity.ts) (ctrl+o to expand)\n\
⢿  Let me check the detector regex before changing anything.\n\
────────────────────────────────────────────────────────────\n\
>\n\
────────────────────────────────────────────────────────────\n\
esc to cancel                           Gemini 4 Neon · xhigh\n";
        assert_eq!(
            detect_screen_activity(AgentKind::Agy, agy_thinking.as_bytes(), 120, 24),
            Some(AgentActivity::Working)
        );

        // 2. Footer "esc to cancel" alone (e.g. pause between tool calls / streaming text with no spinner)
        let agy_between_tools = "\
● Bash(cargo test) (ctrl+o to expand)\n\
  test result: ok.\n\
────────────────────────────────────────────────────────────\n\
>\n\
────────────────────────────────────────────────────────────\n\
esc to cancel                           Gemini 4 Neon · xhigh\n";
        assert_eq!(
            detect_screen_activity(AgentKind::Agy, agy_between_tools.as_bytes(), 120, 24),
            Some(AgentActivity::Working)
        );

        // 3. Spinner with Tip line right above input box (even if footer wasn't painted yet)
        let agy_spinner_with_tip = "\
● Edit(src/themes/sceneLoop.ts) (ctrl+o to expand)\n\
⣾  First, verify frame pacing when unfocused.\n\
└ Tip: Use /fork to branch the conversation.\n\
────────────────────────────────────────────────────────────\n\
>\n\
────────────────────────────────────────────────────────────\n";
        assert_eq!(
            detect_screen_activity(AgentKind::Agy, agy_spinner_with_tip.as_bytes(), 120, 24),
            Some(AgentActivity::Working)
        );

        // 4. Main turn paused/finished, BUT 3 background tasks are STILL running in the 3-rule panel
        let agy_bg_tasks = "\
I launched the build and tests in the background.\n\
────────────────────────────────────────────────────────────\n\
>\n\
────────────────────────────────────────────────────────────\n\
  ● [23:26:20] pnpm build ... running\n\
  ● [23:25:35] cargo test ... running\n\
────────────────────────────────────────────────────────────\n\
? for shortcuts          Gemini 4 Neon · xhigh · 2 task(s) · /tasks\n";
        assert_eq!(
            detect_screen_activity(AgentKind::Agy, agy_bg_tasks.as_bytes(), 120, 24),
            Some(AgentActivity::Working)
        );

        // 5. Active background subagent counter in footer
        let agy_bg_subagent = "\
Waiting on research worker.\n\
────────────────────────────────────────────────────────────\n\
>\n\
────────────────────────────────────────────────────────────\n\
? for shortcuts          Gemini 4 Neon · xhigh · 1 subagent(s)\n";
        assert_eq!(
            detect_screen_activity(AgentKind::Agy, agy_bg_subagent.as_bytes(), 120, 24),
            Some(AgentActivity::Working)
        );

        // 6. Busy OSC window title
        let agy_osc_busy = b"\x1b]0;\xe2\xa0\x8b Thinking\x07";
        assert_eq!(
            detect_screen_activity(AgentKind::Agy, agy_osc_busy, 100, 24),
            Some(AgentActivity::Working)
        );
    }

    #[test]
    fn detect_agy_blocked_and_indeterminate_redraw_never_false_idle() {
        // Permission dialog with esc to cancel + enter to confirm must be Blocked, not Working
        let agy_dialog_blocked = "\
Choose an approach:\n\
  1. Keep current\n\
  2. Refactor\n\
────────────────────────────────────────────────────────────\n\
esc to cancel · enter to select\n";
        assert_eq!(
            detect_screen_activity(AgentKind::Agy, agy_dialog_blocked.as_bytes(), 100, 24),
            Some(AgentActivity::Blocked)
        );

        // Mid-redraw / partial frame without ">" prompt box must return None (keep prior state)
        let agy_partial_redraw = "\
● Bash(cargo test --manifest-path src-tauri/Cargo.toml)\n\
  Compiling velox v0.1.0\n\
  Finished `test` profile\n";
        assert_eq!(
            detect_screen_activity(AgentKind::Agy, agy_partial_redraw.as_bytes(), 100, 24),
            None
        );

        // Truly idle screen with mounted prompt box AND stale braille text far up in history
        let agy_idle_with_old_braille = "\
⢿  Old quoted spinner text from earlier explanation\n\
line 1 of final answer\n\
line 2 of final answer\n\
line 3 of final answer\n\
line 4 of final answer\n\
All tests passed and commits are ready.\n\
────────────────────────────────────────────────────────────\n\
>\n\
────────────────────────────────────────────────────────────\n\
? for shortcuts                         Gemini 4 Neon · xhigh\n";
        assert_eq!(
            detect_screen_activity(AgentKind::Agy, agy_idle_with_old_braille.as_bytes(), 120, 24),
            Some(AgentActivity::Idle)
        );
    }

    #[test]
    fn detect_status_from_output_handles_agy_chunks_without_false_blocked_or_idle() {
        // "esc to cancel" + ">" in an agy TUI redraw is Running, NOT Blocked or Idle
        let agy_working_chunk = b"\x1b[2K\r>\r\n\xe2\x94\x80\xe2\x94\x80\xe2\x94\x80\r\nesc to cancel   Gemini 4 Neon";
        assert_eq!(
            detect_status_from_output(AgentKind::Agy, agy_working_chunk),
            Some(SessionStatus::Running)
        );

        // Braille spinner with non-"-ing" thought text is Running
        let agy_thought_chunk = "⢿  Let me verify the file contents".as_bytes();
        assert_eq!(
            detect_status_from_output(AgentKind::Agy, agy_thought_chunk),
            Some(SessionStatus::Running)
        );

        // Real permission prompt in agy IS Blocked
        let agy_perm_chunk = b"Requesting permission for: run_command\r\nDo you want to proceed?";
        assert_eq!(
            detect_status_from_output(AgentKind::Agy, agy_perm_chunk),
            Some(SessionStatus::Blocked)
        );
    }
}
