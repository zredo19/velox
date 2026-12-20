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

const TAIL_BYTES: usize = 64 * 1024;
/// Output rate window: tokens generated in the last 5 minutes, per minute.
const RATE_WINDOW_SECS: i64 = 5 * 60;
/// Never read more than this many new bytes per poll for the cost accumulator.
const COST_CHUNK_BYTES: u64 = 8 * 1024 * 1024;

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

/// A main-thread (non-sidechain) assistant entry, or None.
fn assistant_entry(line: &str) -> Option<Value> {
    if !line.contains("\"assistant\"") {
        return None;
    }
    let v: Value = serde_json::from_str(line).ok()?;
    if v.get("type").and_then(Value::as_str) != Some("assistant") {
        return None;
    }
    if v.get("isSidechain").and_then(Value::as_bool) == Some(true) {
        return None;
    }
    v.get("message")?;
    Some(v)
}

fn timestamp_of(entry: &Value) -> Option<DateTime<Utc>> {
    let raw = entry.get("timestamp")?.as_str()?;
    DateTime::parse_from_rfc3339(raw).ok().map(|t| t.with_timezone(&Utc))
}

/// Claude Code writes one line per content block, each repeating the message usage:
/// usage is counted once per `message.id`.
pub fn parse_tail(tail: &str, now: DateTime<Utc>) -> TailMetrics {
    let mut out = TailMetrics::default();
    let mut counted: HashSet<String> = HashSet::new();
    let mut window_tokens: u64 = 0;
    let since = now - chrono::Duration::seconds(RATE_WINDOW_SECS);

    for line in tail.lines() {
        let Some(entry) = assistant_entry(line) else { continue };
        let message = &entry["message"];
        if let Some(model) = message.get("model").and_then(Value::as_str) {
            if !model.starts_with('<') {
                out.model = Some(model.to_string());
            }
        }
        if let Some(usage) = usage_of(message) {
            out.context_tokens = Some(
                usage.input_tokens + usage.cache_read_input_tokens + usage.cache_creation_input_tokens,
            );
            let id = message.get("id").and_then(Value::as_str).unwrap_or("").to_string();
            let fresh = id.is_empty() || counted.insert(id);
            if fresh && timestamp_of(&entry).is_some_and(|t| t >= since && t <= now) {
                window_tokens += usage.output_tokens;
            }
            out.last_usage = Some(usage);
        }
        if let Some(blocks) = message.get("content").and_then(Value::as_array) {
            for block in blocks {
                if block.get("type").and_then(Value::as_str) == Some("tool_use") {
                    if let Some(name) = block.get("name").and_then(Value::as_str) {
                        out.last_tool = Some(name.to_string());
                        out.last_tool_at =
                            entry.get("timestamp").and_then(Value::as_str).map(str::to_string);
                    }
                }
            }
        }
    }
    out.tokens_out_per_min = window_tokens as f64 * 60.0 / RATE_WINDOW_SECS as f64;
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
        // msg_a (400, counted once) + msg_b (600) in the 5-minute window; the 9999-token
        // sidechain is ignored. 1000 tokens / 5 min = 200 per minute.
        let m = parse_tail(FIXTURE, at("2026-12-20T10:04:00Z"));
        assert!((m.tokens_out_per_min - 200.0).abs() < 1e-9);
        // An hour later nothing is inside the window.
        let later = parse_tail(FIXTURE, at("2026-12-20T11:30:00Z"));
        assert_eq!(later.tokens_out_per_min, 0.0);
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
