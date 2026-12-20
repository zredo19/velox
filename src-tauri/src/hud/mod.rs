//! HUD show-off mode metrics: per-session Claude transcript figures (model, last-turn usage,
//! context size, output rate, last tool, API-equivalent cost today) and process-tree CPU %.
//! Reads only the transcript tail for the live figures; today's cost is accumulated
//! incrementally from the bytes appended since the previous poll.

pub mod pricing;

use chrono::{DateTime, Local, NaiveDate, Utc};
use serde::Serialize;
use serde_json::Value;
use std::collections::{HashMap, HashSet};
use std::fs::File;
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use sysinfo::{Pid, ProcessRefreshKind, ProcessesToUpdate, System};

use crate::domain::agent::AgentKind;
use crate::domain::session::{SessionRecord, SessionStatus};

const TAIL_BYTES: usize = 256 * 1024;
/// Output rate window: tokens and tool calls generated in the last 5 minutes, per minute.
const RATE_WINDOW_SECS: i64 = 5 * 60;
/// Never read more than this many new bytes per poll for the cost accumulator.
const COST_CHUNK_BYTES: u64 = 8 * 1024 * 1024;
const MAX_RECENT_TOOLS: usize = 24;
const MAX_TURN_DURATIONS: usize = 12;
const MAX_FILES_TOUCHED: usize = 40;
const MAX_TARGET_CHARS: usize = 40;

#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HudToolCall {
    pub name: String,
    /// Short sanitized target: file basename, command head, or search pattern. Never full content.
    pub target: String,
    /// Epoch ms.
    pub at: i64,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HudUsage {
    pub input_tokens: u64,
    pub output_tokens: u64,
    pub cache_read_input_tokens: u64,
    pub cache_creation_input_tokens: u64,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HudSessionMetrics {
    pub session_id: String,
    pub model: Option<String>,
    pub last_usage: Option<HudUsage>,
    /// input + cache_read + cache_creation of the newest assistant entry.
    pub context_tokens: Option<u64>,
    pub tokens_out_per_min: Option<f64>,
    pub last_tool: Option<String>,
    /// RFC 3339.
    pub last_tool_at: Option<String>,
    /// API-equivalent USD for today's turns; None when no price is known for the model.
    pub cost_today_usd: Option<f64>,
    /// Share of the whole machine used by the session's process tree, 0..100.
    pub cpu_pct: Option<f32>,
    /// Last 24 non-sidechain tool_use calls, oldest first.
    pub recent_tools: Vec<HudToolCall>,
    /// cache_read / (input + cache_read + cache_creation) of the last assistant entry, 0..1.
    pub cache_hit_pct: Option<f64>,
    /// Last 12 turn durations in ms, oldest first.
    pub turn_ms: Vec<u64>,
    /// Recent unique files touched (basename), max 40, oldest to most recently touched.
    pub files_touched: Vec<String>,
    /// Latest `gitBranch` field seen in the transcript tail, if any.
    pub branch: Option<String>,
    /// Non-sidechain tool_use calls per minute over the 5-minute tail window.
    pub tool_calls_per_min: Option<f64>,
}

#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HudMetrics {
    pub sessions: Vec<HudSessionMetrics>,
    /// Sum over the sessions' process trees, 0..100.
    pub cpu_pct: Option<f32>,
}

/// Live figures parsed from a transcript tail.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct TailMetrics {
    pub model: Option<String>,
    pub last_usage: Option<HudUsage>,
    pub context_tokens: Option<u64>,
    pub tokens_out_per_min: f64,
    pub last_tool: Option<String>,
    pub last_tool_at: Option<String>,
    pub recent_tools: Vec<HudToolCall>,
    pub cache_hit_pct: Option<f64>,
    pub turn_ms: Vec<u64>,
    pub files_touched: Vec<String>,
    pub branch: Option<String>,
    pub tool_calls_per_min: f64,
}

fn u64_at(v: &Value, key: &str) -> u64 {
    v.get(key).and_then(Value::as_u64).unwrap_or(0)
}

fn usage_of(message: &Value) -> Option<HudUsage> {
    let u = message.get("usage")?;
    Some(HudUsage {
        input_tokens: u64_at(u, "input_tokens"),
        output_tokens: u64_at(u, "output_tokens"),
        cache_read_input_tokens: u64_at(u, "cache_read_input_tokens"),
        cache_creation_input_tokens: u64_at(u, "cache_creation_input_tokens"),
    })
}

fn timestamp_of(entry: &Value) -> Option<DateTime<Utc>> {
    let raw = entry.get("timestamp")?.as_str()?;
    DateTime::parse_from_rfc3339(raw).ok().map(|t| t.with_timezone(&Utc))
}

fn collapse_whitespace(raw: &str) -> String {
    raw.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn truncate_chars(raw: &str, max_chars: usize) -> String {
    let mut chars = raw.chars();
    let taken: String = chars.by_ref().take(max_chars).collect();
    if chars.next().is_none() {
        return taken;
    }
    if max_chars <= 1 {
        return "…".to_string();
    }
    let prefix: String = raw.chars().take(max_chars - 1).collect();
    format!("{prefix}…")
}

fn file_basename(raw: &str) -> Option<String> {
    let base = raw
        .trim()
        .rsplit(['/', '\\'])
        .find(|seg| !seg.is_empty())?;
    Some(truncate_chars(base, MAX_TARGET_CHARS))
}

/// Extract a short sanitized target and optional touched-file basename. Never returns file bodies or prompts.
fn sanitize_tool_target(name: &str, input: Option<&Value>) -> (String, Option<String>) {
    let Some(inp) = input else {
        return (String::new(), None);
    };
    match name {
        "Read" | "Edit" | "Write" | "MultiEdit" | "NotebookEdit" => {
            let file = inp
                .get("file_path")
                .or_else(|| inp.get("notebook_path"))
                .or_else(|| inp.get("path"))
                .and_then(Value::as_str)
                .and_then(file_basename);
            match file {
                Some(b) => (b.clone(), Some(b)),
                None => (String::new(), None),
            }
        }
        "Bash" | "PowerShell" => {
            let head = inp
                .get("command")
                .and_then(Value::as_str)
                .and_then(|c| c.lines().next())
                .map(collapse_whitespace)
                .filter(|s| !s.is_empty())
                .map(|s| truncate_chars(&s, MAX_TARGET_CHARS))
                .unwrap_or_default();
            (head, None)
        }
        "Grep" | "Glob" => {
            let pattern = inp
                .get("pattern")
                .and_then(Value::as_str)
                .map(collapse_whitespace)
                .filter(|s| !s.is_empty())
                .map(|s| truncate_chars(&s, MAX_TARGET_CHARS))
                .unwrap_or_default();
            (pattern, None)
        }
        "Agent" | "Task" => {
            let desc = inp
                .get("description")
                .and_then(Value::as_str)
                .map(collapse_whitespace)
                .filter(|s| !s.is_empty())
                .map(|s| truncate_chars(&s, MAX_TARGET_CHARS))
                .unwrap_or_default();
            (desc, None)
        }
        "WebSearch" => {
            let query = inp
                .get("query")
                .and_then(Value::as_str)
                .map(collapse_whitespace)
                .filter(|s| !s.is_empty())
                .map(|s| truncate_chars(&s, MAX_TARGET_CHARS))
                .unwrap_or_default();
            (query, None)
        }
        "WebFetch" => {
            let url = inp
                .get("url")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(|s| truncate_chars(s, MAX_TARGET_CHARS))
                .unwrap_or_default();
            (url, None)
        }
        _ => {
            if let Some(base) = inp
                .get("file_path")
                .or_else(|| inp.get("path"))
                .and_then(Value::as_str)
                .and_then(file_basename)
            {
                return (base, None);
            }
            if let Some(pat) = inp
                .get("pattern")
                .and_then(Value::as_str)
                .map(collapse_whitespace)
                .filter(|s| !s.is_empty())
                .map(|s| truncate_chars(&s, MAX_TARGET_CHARS))
            {
                return (pat, None);
            }
            (String::new(), None)
        }
    }
}

fn push_capped<T>(buf: &mut Vec<T>, item: T, cap: usize) {
    buf.push(item);
    if buf.len() > cap {
        let excess = buf.len() - cap;
        buf.drain(0..excess);
    }
}

fn push_unique_file(files: &mut Vec<String>, file: String) {
    if file.is_empty() {
        return;
    }
    if let Some(pos) = files.iter().position(|f| f == &file) {
        files.remove(pos);
    }
    push_capped(files, file, MAX_FILES_TOUCHED);
}

fn is_plain_user_prompt(entry: &Value) -> bool {
    if entry.get("isSidechain").and_then(Value::as_bool) == Some(true) {
        return false;
    }
    let Some(content) = entry.get("message").and_then(|m| m.get("content")) else {
        return false;
    };
    match content {
        Value::String(s) => !s.trim().is_empty(),
        Value::Array(blocks) => !blocks
            .iter()
            .any(|b| b.get("type").and_then(Value::as_str) == Some("tool_result")),
        _ => false,
    }
}

/// Claude Code writes one line per content block, each repeating the message usage:
/// usage is counted once per `message.id`, and tool calls once per `tool_use.id`.
pub fn parse_tail(tail: &str, now: DateTime<Utc>) -> TailMetrics {
    let mut out = TailMetrics::default();
    let mut counted_messages: HashSet<String> = HashSet::new();
    let mut seen_tools: HashSet<String> = HashSet::new();
    let mut window_tokens: u64 = 0;
    let mut window_tools: u64 = 0;
    let mut explicit_turns: Vec<u64> = Vec::new();
    let mut derived_turns: Vec<u64> = Vec::new();
    let mut turn_start: Option<DateTime<Utc>> = None;
    let mut last_assistant_ts: Option<DateTime<Utc>> = None;
    let since = now - chrono::Duration::seconds(RATE_WINDOW_SECS);

    for line in tail.lines() {
        if !line.contains("\"assistant\"")
            && !line.contains("\"user\"")
            && !line.contains("\"turn_duration\"")
            && !line.contains("\"gitBranch\"")
        {
            continue;
        }
        let Ok(entry) = serde_json::from_str::<Value>(line) else { continue };

        if let Some(branch) = entry
            .get("gitBranch")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            out.branch = Some(branch.to_string());
        }

        let entry_type = entry.get("type").and_then(Value::as_str);
        let ts = timestamp_of(&entry);

        if entry_type == Some("system")
            && entry.get("subtype").and_then(Value::as_str) == Some("turn_duration")
        {
            let dur = entry.get("durationMs").and_then(|v| {
                v.as_u64()
                    .or_else(|| v.as_f64().filter(|f| f.is_finite() && *f >= 0.0).map(|f| f.round() as u64))
            });
            if let Some(ms) = dur {
                push_capped(&mut explicit_turns, ms, MAX_TURN_DURATIONS);
            }
            continue;
        }

        if entry_type == Some("user") {
            if is_plain_user_prompt(&entry) {
                if let (Some(start), Some(end)) = (turn_start, last_assistant_ts) {
                    if end > start {
                        let ms = (end - start).num_milliseconds();
                        if ms > 0 {
                            push_capped(&mut derived_turns, ms as u64, MAX_TURN_DURATIONS);
                        }
                    }
                }
                turn_start = ts;
                last_assistant_ts = None;
            }
            continue;
        }

        if entry_type != Some("assistant") {
            continue;
        }
        if entry.get("isSidechain").and_then(Value::as_bool) == Some(true) {
            continue;
        }
        let Some(message) = entry.get("message") else { continue };
        if turn_start.is_some() && ts.is_some() {
            last_assistant_ts = ts;
        }

        if let Some(model) = message.get("model").and_then(Value::as_str) {
            if !model.starts_with('<') {
                out.model = Some(model.to_string());
            }
        }
        if let Some(usage) = usage_of(message) {
            let ctx =
                usage.input_tokens + usage.cache_read_input_tokens + usage.cache_creation_input_tokens;
            out.context_tokens = Some(ctx);
            out.cache_hit_pct = (ctx > 0)
                .then(|| (usage.cache_read_input_tokens as f64 / ctx as f64).clamp(0.0, 1.0));
            let id = message.get("id").and_then(Value::as_str).unwrap_or("").to_string();
            let fresh = id.is_empty() || counted_messages.insert(id);
            if fresh && ts.is_some_and(|t| t >= since && t <= now) {
                window_tokens += usage.output_tokens;
            }
            out.last_usage = Some(usage);
        }
        if let Some(blocks) = message.get("content").and_then(Value::as_array) {
            for block in blocks {
                if block.get("type").and_then(Value::as_str) != Some("tool_use") {
                    continue;
                }
                let Some(name) = block.get("name").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()) else {
                    continue;
                };
                let tool_id = block.get("id").and_then(Value::as_str).unwrap_or("");
                let fresh_tool = tool_id.is_empty() || seen_tools.insert(tool_id.to_string());
                if !fresh_tool {
                    continue;
                }
                let (target, touched_file) = sanitize_tool_target(name, block.get("input"));
                if let Some(file) = touched_file {
                    push_unique_file(&mut out.files_touched, file);
                }
                let at_ms = ts.map(|t| t.timestamp_millis()).unwrap_or(0);
                push_capped(
                    &mut out.recent_tools,
                    HudToolCall { name: name.to_string(), target, at: at_ms },
                    MAX_RECENT_TOOLS,
                );
                if ts.is_some_and(|t| t >= since && t <= now) {
                    window_tools += 1;
                }
                out.last_tool = Some(name.to_string());
                out.last_tool_at =
                    entry.get("timestamp").and_then(Value::as_str).map(str::to_string);
            }
        }
    }
    out.turn_ms = if !explicit_turns.is_empty() { explicit_turns } else { derived_turns };
    out.tokens_out_per_min = window_tokens as f64 * 60.0 / RATE_WINDOW_SECS as f64;
    out.tool_calls_per_min = window_tools as f64 * 60.0 / RATE_WINDOW_SECS as f64;
    out
}

/// Read at most the last `max_bytes` of `path` as lossy UTF-8, dropping a leading partial line.
fn read_tail_utf8(path: &Path, max_bytes: usize) -> Option<String> {
    let mut file = File::open(path).ok()?;
    let len = file.metadata().ok()?.len();
    if len == 0 {
        return None;
    }
    let truncated = len > max_bytes as u64;
    if truncated {
        file.seek(SeekFrom::End(-(max_bytes as i64))).ok()?;
    }
    let mut buf = Vec::with_capacity(len.min(max_bytes as u64) as usize);
    file.take(max_bytes as u64).read_to_end(&mut buf).ok()?;
    let text = String::from_utf8_lossy(&buf);
    if truncated {
        text.split_once('\n').map(|(_, rest)| rest.to_string())
    } else {
        Some(text.into_owned())
    }
}

/// Today's API-equivalent cost of one transcript, fed incrementally.
#[derive(Debug, Default)]
pub struct CostAccumulator {
    offset: u64,
    day: Option<NaiveDate>,
    usd: f64,
    priced_any: bool,
    seen: HashSet<String>,
}

impl CostAccumulator {
    /// Feed complete lines; entries are counted when their local date is `today`.
    pub fn feed(&mut self, text: &str, today: NaiveDate) {
        if self.day != Some(today) {
            self.day = Some(today);
            self.usd = 0.0;
            self.priced_any = false;
            self.seen.clear();
        }
        for line in text.lines() {
            if !line.contains("\"usage\"") {
                continue;
            }
            let Some(entry) = assistant_entry_any(line) else { continue };
            let Some(ts) = timestamp_of(&entry) else { continue };
            if ts.with_timezone(&Local).date_naive() != today {
                continue;
            }
            let message = &entry["message"];
            if let Some(id) = message.get("id").and_then(Value::as_str) {
                if !self.seen.insert(id.to_string()) {
                    continue;
                }
            }
            let Some(model) = message.get("model").and_then(Value::as_str) else { continue };
            let Some(u) = message.get("usage") else { continue };
            if let Some(cost) = pricing::turn_cost_usd(model, u) {
                self.usd += cost;
                self.priced_any = true;
            }
        }
    }

    pub fn total(&self) -> Option<f64> {
        self.priced_any.then_some(self.usd)
    }

    /// Read what was appended since the last call (complete lines only).
    fn advance(&mut self, path: &Path, today: NaiveDate) {
        let Ok(mut file) = File::open(path) else { return };
        let Ok(len) = file.metadata().map(|m| m.len()) else { return };
        if len < self.offset {
            *self = CostAccumulator::default();
        }
        if len == self.offset || file.seek(SeekFrom::Start(self.offset)).is_err() {
            self.feed("", today);
            return;
        }
        let want = (len - self.offset).min(COST_CHUNK_BYTES);
        let mut buf = Vec::with_capacity(want as usize);
        if file.take(want).read_to_end(&mut buf).is_err() {
            return;
        }
        let Some(end) = buf.iter().rposition(|&b| b == b'\n') else { return };
        self.offset += end as u64 + 1;
        self.feed(&String::from_utf8_lossy(&buf[..=end]), today);
    }
}

/// Assistant entries including sidechains (subagent turns are billed too).
fn assistant_entry_any(line: &str) -> Option<Value> {
    if !line.contains("\"assistant\"") {
        return None;
    }
    let v: Value = serde_json::from_str(line).ok()?;
    (v.get("type").and_then(Value::as_str) == Some("assistant")).then_some(v)
}

struct Sampler {
    sys: System,
    costs: HashMap<PathBuf, CostAccumulator>,
    transcripts: HashMap<String, PathBuf>,
    cpus: f32,
}

fn sampler() -> &'static Mutex<Sampler> {
    static SAMPLER: OnceLock<Mutex<Sampler>> = OnceLock::new();
    SAMPLER.get_or_init(|| {
        Mutex::new(Sampler {
            sys: System::new(),
            costs: HashMap::new(),
            transcripts: HashMap::new(),
            cpus: std::thread::available_parallelism().map(|n| n.get() as f32).unwrap_or(1.0),
        })
    })
}

fn is_claude(s: &SessionRecord) -> bool {
    s.active_agent.unwrap_or(s.agent_kind) == AgentKind::Claude
}

/// Collect metrics for the requested sessions. Blocking (file IO + process scan).
pub fn collect(sessions: &[SessionRecord], ids: &[String]) -> HudMetrics {
    let mut guard = sampler().lock().unwrap_or_else(|e| e.into_inner());
    let s = &mut *guard;
    let now = Utc::now();
    let today = Local::now().date_naive();

    let wanted: Vec<&SessionRecord> = ids
        .iter()
        .filter_map(|id| sessions.iter().find(|r| &r.id == id))
        .collect();

    // CPU: one refresh of every process (cpu only), then a BFS per session tree.
    let awake_pids: Vec<u32> = wanted
        .iter()
        .filter(|r| !matches!(r.status, SessionStatus::Sleeping | SessionStatus::Exited))
        .filter_map(|r| r.pid)
        .collect();
    let mut children: HashMap<u32, Vec<u32>> = HashMap::new();
    if !awake_pids.is_empty() {
        s.sys.refresh_processes_specifics(
            ProcessesToUpdate::All,
            true,
            ProcessRefreshKind::nothing().with_cpu(),
        );
        for (pid, p) in s.sys.processes() {
            if let Some(parent) = p.parent() {
                children.entry(parent.as_u32()).or_default().push(pid.as_u32());
            }
        }
    }

    let mut out = HudMetrics::default();
    let mut cpu_total = 0.0f32;
    let mut cpu_known = false;
    let mut live_paths: HashSet<PathBuf> = HashSet::new();

    for rec in wanted {
        let mut m = HudSessionMetrics { session_id: rec.id.clone(), ..Default::default() };

        if let Some(root) = rec
            .pid
            .filter(|_| !matches!(rec.status, SessionStatus::Sleeping | SessionStatus::Exited))
        {
            let mut sum = 0.0f32;
            let mut stack = vec![root];
            let mut visited = HashSet::new();
            while let Some(pid) = stack.pop() {
                if !visited.insert(pid) {
                    continue;
                }
                if let Some(p) = s.sys.process(Pid::from_u32(pid)) {
                    sum += p.cpu_usage();
                }
                if let Some(kids) = children.get(&pid) {
                    stack.extend(kids.iter().copied());
                }
            }
            let pct = (sum / s.cpus).clamp(0.0, 100.0);
            m.cpu_pct = Some(pct);
            cpu_total += pct;
            cpu_known = true;
        }

        if is_claude(rec) {
            if let Some(agent_id) = rec.agent_session_id.as_deref() {
                let key = format!("{}|{}", rec.profile.as_deref().unwrap_or(""), agent_id);
                let path = match s.transcripts.get(&key) {
                    Some(p) if p.exists() => Some(p.clone()),
                    _ => crate::session::detector::find_claude_transcript(rec.profile.as_deref(), agent_id),
                };
                if let Some(path) = path {
                    s.transcripts.insert(key, path.clone());
                    if let Some(tail) = read_tail_utf8(&path, TAIL_BYTES) {
                        let t = parse_tail(&tail, now);
                        m.model = t.model;
                        m.last_usage = t.last_usage;
                        m.context_tokens = t.context_tokens;
                        m.tokens_out_per_min = Some(t.tokens_out_per_min);
                        m.last_tool = t.last_tool;
                        m.last_tool_at = t.last_tool_at;
                        m.recent_tools = t.recent_tools;
                        m.cache_hit_pct = t.cache_hit_pct;
                        m.turn_ms = t.turn_ms;
                        m.files_touched = t.files_touched;
                        m.branch = t.branch;
                        m.tool_calls_per_min = Some(t.tool_calls_per_min);
                    }
                    let acc = s.costs.entry(path.clone()).or_default();
                    acc.advance(&path, today);
                    m.cost_today_usd = acc.total();
                    live_paths.insert(path);
                }
            }
        }
        out.sessions.push(m);
    }

    s.costs.retain(|p, _| live_paths.contains(p));
    out.cpu_pct = cpu_known.then_some(cpu_total.min(100.0));
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    const FIXTURE: &str = include_str!("../../../tests/fixtures/hud/claude-transcript.jsonl");

    fn at(raw: &str) -> DateTime<Utc> {
        DateTime::parse_from_rfc3339(raw).unwrap().with_timezone(&Utc)
    }

    #[test]
    fn hud_parse_tail_reads_model_usage_context_and_last_tool() {
        let m = parse_tail(FIXTURE, at("2026-12-20T10:04:00Z"));
        assert_eq!(m.model.as_deref(), Some("claude-opus-5-5"));
        assert_eq!(
            m.last_usage,
            Some(HudUsage {
                input_tokens: 50,
                output_tokens: 600,
                cache_read_input_tokens: 21000,
                cache_creation_input_tokens: 2000,
            })
        );
        assert_eq!(m.context_tokens, Some(50 + 21000 + 2000));
        assert_eq!(m.last_tool.as_deref(), Some("Bash"));
        assert_eq!(m.last_tool_at.as_deref(), Some("2026-12-20T10:03:00.000Z"));
    }

    #[test]
    fn hud_parse_tail_rate_dedupes_message_ids_and_skips_sidechains() {
        // msg_a (400, counted once) + msg_r2 (200) + msg_b (600) in the 5-minute window;
        // the 9999-token sidechain is ignored. 1200 tokens / 5 min = 240 per minute.
        let m = parse_tail(FIXTURE, at("2026-12-20T10:04:00Z"));
        assert!((m.tokens_out_per_min - 240.0).abs() < 1e-9);
        // 7 non-sidechain tool_use calls / 5 min = 1.4 per minute.
        assert!((m.tool_calls_per_min - 1.4).abs() < 1e-9);
        // An hour later nothing is inside the window.
        let later = parse_tail(FIXTURE, at("2026-12-20T11:30:00Z"));
        assert_eq!(later.tokens_out_per_min, 0.0);
        assert_eq!(later.tool_calls_per_min, 0.0);
    }

    #[test]
    fn hud_parse_tail_extracts_r2_tools_cache_turns_files_and_branch() {
        let m = parse_tail(FIXTURE, at("2026-12-20T10:04:00Z"));
        assert_eq!(m.branch.as_deref(), Some("feat/hud-mode"));
        let expected_hit = 21000.0 / (50.0 + 21000.0 + 2000.0);
        assert!((m.cache_hit_pct.unwrap() - expected_hit).abs() < 1e-9);
        assert_eq!(m.turn_ms, vec![14200, 28500]);
        assert_eq!(m.files_touched, vec!["a.rs", "mod.rs"]);
        assert_eq!(m.recent_tools.len(), 7);
        assert_eq!(m.recent_tools[0].name, "Read");
        assert_eq!(m.recent_tools[0].target, "a.rs");
        assert_eq!(m.recent_tools[1].name, "Edit");
        assert_eq!(m.recent_tools[1].target, "mod.rs");
        assert_eq!(m.recent_tools[2].name, "Grep");
        assert_eq!(m.recent_tools[2].target, "HudMetrics");
        assert_eq!(m.recent_tools[3].name, "Glob");
        assert_eq!(m.recent_tools[3].target, "**/*.ts");
        assert_eq!(m.recent_tools[4].name, "Agent");
        assert_eq!(m.recent_tools[4].target, "scan data layer");
        assert_eq!(m.recent_tools[5].name, "Bash");
        assert!(m.recent_tools[5].target.chars().count() <= MAX_TARGET_CHARS);
        assert!(!m.recent_tools[5].target.contains("secret"));
        assert_eq!(m.recent_tools[6].name, "Bash");
        assert_eq!(m.recent_tools[6].target, "cargo test");
        let serialized = serde_json::to_string(&m.recent_tools).unwrap();
        assert!(!serialized.contains("SECRET PROMPT"));
        assert!(!serialized.contains("secret old body"));
        assert!(!serialized.contains("sidechain-only"));
    }

    #[test]
    fn hud_parse_tail_derives_turn_durations_and_caps_collections() {
        let mut lines = Vec::new();
        for i in 0..30 {
            let sec = i;
            let file = format!("src/f{i}.rs");
            lines.push(format!(
                r#"{{"type":"assistant","timestamp":"2026-12-20T10:00:{sec:02}.000Z","message":{{"id":"m{i}","model":"claude-opus-5-5","role":"assistant","content":[{{"type":"tool_use","id":"tool{i}","name":"Read","input":{{"file_path":"{file}"}}}}]}}}}"#
            ));
        }
        // Re-touch f0 so it moves to the end of files_touched.
        lines.push(
            r#"{"type":"assistant","timestamp":"2026-12-20T10:00:40.000Z","message":{"id":"m_retouch","model":"claude-opus-5-5","role":"assistant","content":[{"type":"tool_use","id":"tool_retouch","name":"Edit","input":{"file_path":"src/f0.rs"}}]}}"#
                .to_string(),
        );
        // Derived user -> assistant turn durations without system turn_duration entries.
        lines.push(
            r#"{"type":"user","timestamp":"2026-12-20T10:01:00.000Z","message":{"role":"user","content":"first prompt"}}"#
                .to_string(),
        );
        lines.push(
            r#"{"type":"assistant","timestamp":"2026-12-20T10:01:12.500Z","message":{"id":"md1","model":"claude-opus-5-5","role":"assistant","content":[{"type":"text","text":"done"}]}}"#
                .to_string(),
        );
        lines.push(
            r#"{"type":"user","timestamp":"2026-12-20T10:02:00.000Z","message":{"role":"user","content":"second prompt"}}"#
                .to_string(),
        );
        let m = parse_tail(&lines.join("\n"), at("2026-12-20T10:03:00Z"));
        assert_eq!(m.recent_tools.len(), MAX_RECENT_TOOLS);
        assert_eq!(m.files_touched.len(), 30);
        assert_eq!(m.files_touched.last().map(String::as_str), Some("f0.rs"));
        assert_eq!(m.turn_ms, vec![12_500]);
    }

    #[test]
    fn hud_parse_tail_tolerates_empty_and_garbage() {
        assert_eq!(parse_tail("", Utc::now()), TailMetrics::default());
        assert_eq!(parse_tail("{bad\nnope", Utc::now()).model, None);
    }

    #[test]
    fn hud_cost_accumulator_counts_today_once_per_message() {
        let today = at("2026-12-20T10:00:05Z").with_timezone(&Local).date_naive();
        let mut acc = CostAccumulator::default();
        acc.feed(FIXTURE, today);
        let expected = pricing::turn_cost_usd(
            "claude-opus-5-5",
            &serde_json::json!({"input_tokens":10,"output_tokens":400,"cache_read_input_tokens":20000,"cache_creation_input_tokens":1000}),
        )
        .unwrap()
            + pricing::turn_cost_usd(
                "claude-opus-5-5",
                &serde_json::json!({"input_tokens":20,"output_tokens":200,"cache_read_input_tokens":1000,"cache_creation_input_tokens":100}),
            )
            .unwrap()
            + pricing::turn_cost_usd(
                "claude-opus-5-5",
                &serde_json::json!({"input_tokens":50,"output_tokens":600,"cache_read_input_tokens":21000,"cache_creation_input_tokens":2000,"cache_creation":{"ephemeral_5m_input_tokens":0,"ephemeral_1h_input_tokens":2000}}),
            )
            .unwrap()
            + pricing::turn_cost_usd(
                "claude-haiku-5-5",
                &serde_json::json!({"input_tokens":5,"output_tokens":9999}),
            )
            .unwrap();
        let total = acc.total().unwrap();
        assert!((total - expected).abs() < 1e-12, "{total} vs {expected}");
        // Feeding the same lines again adds nothing (ids already seen).
        acc.feed(FIXTURE, today);
        assert!((acc.total().unwrap() - expected).abs() < 1e-12);
        // Another day starts from zero; nothing in the fixture is dated then.
        acc.feed(FIXTURE, today.succ_opt().unwrap());
        assert_eq!(acc.total(), None);
    }

    #[test]
    fn hud_cost_accumulator_reads_appended_complete_lines_only() {
        let dir = std::env::temp_dir().join(format!("velox-hud-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("t.jsonl");
        let lines: Vec<&str> = FIXTURE.lines().collect();
        let today = at("2026-12-20T10:00:05Z").with_timezone(&Local).date_naive();
        // First two lines plus half of the third.
        let partial = format!("{}\n{}\n{}", lines[0], lines[1], &lines[2][..20]);
        std::fs::write(&path, &partial).unwrap();
        let mut acc = CostAccumulator::default();
        acc.advance(&path, today);
        let first = acc.total().unwrap();
        assert!(first > 0.0);
        std::fs::write(&path, FIXTURE).unwrap();
        acc.advance(&path, today);
        assert!(acc.total().unwrap() > first);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
