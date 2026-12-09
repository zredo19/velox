//! Session leader/vassal hierarchy graph store, persistence, and traffic-based inference.
//!
//! Mirrors the IPC contract in `src/types/ipc.ts` (`SessionGraphSnapshot`, `SessionGraphNode`,
//! `SessionGraphLink`, `SessionGraphMessage`, `LeaderSource`).

use crate::domain::config::velox_config_dir;
use crate::domain::error::{VeloxError, VeloxResult};
use chrono::{DateTime, FixedOffset, Utc};
use serde::{Deserialize, Serialize};
use std::cmp::Ordering;
use std::collections::{BTreeMap, HashMap, HashSet};
use std::io::{ErrorKind, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering as AtomicOrdering};
use std::sync::Mutex;

const GRAPH_FILE_VERSION: u32 = 1;
const GRAPH_FILENAME: &str = "session-graph.json";
const MAX_RECENT_MESSAGES: usize = 100;

static NEXT_TMP_SEQ: AtomicU64 = AtomicU64::new(1);

/// How a session's leader was decided: set explicitly or inferred from message traffic.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum LeaderSource {
    Explicit,
    Inferred,
}

/// Terminal delivery status recorded in the session graph message history.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum GraphMessageStatus {
    Delivered,
    Failed,
}

/// One local session's place in the leader/vassal hierarchy.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionGraphNode {
    pub session_id: String,
    pub leader_id: Option<String>,
    pub leader_source: Option<LeaderSource>,
    pub independent: bool,
}

/// Aggregated direct-message traffic from one local session to another (directional).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionGraphLink {
    pub from_session_id: String,
    pub to_session_id: String,
    pub delivered: u64,
    pub failed: u64,
    pub first_at: String,
    pub last_at: String,
    pub last_preview: String,
}

/// One recorded direct message (terminal states only).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionGraphMessage {
    pub id: String,
    pub from_session_id: String,
    pub to_session_id: String,
    pub status: GraphMessageStatus,
    pub preview: String,
    pub at: String,
}

/// Complete session graph snapshot returned by `get_session_graph` and emitted via
/// `session-graph-updated`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionGraphSnapshot {
    pub nodes: Vec<SessionGraphNode>,
    pub links: Vec<SessionGraphLink>,
    pub recent: Vec<SessionGraphMessage>,
    pub updated_at: String,
}

impl SessionGraphSnapshot {
    pub fn empty() -> Self {
        Self {
            nodes: Vec::new(),
            links: Vec::new(),
            recent: Vec::new(),
            updated_at: Utc::now().to_rfc3339(),
        }
    }
}

fn default_version() -> u32 {
    GRAPH_FILE_VERSION
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PersistedGraph {
    #[serde(default = "default_version")]
    version: u32,
    #[serde(default)]
    explicit: BTreeMap<String, Option<String>>,
    #[serde(default)]
    links: Vec<SessionGraphLink>,
    #[serde(default)]
    recent: Vec<SessionGraphMessage>,
}

#[derive(Debug, Default)]
struct GraphState {
    /// Pinned leader choices: `Some(leader_id)` = explicit leader; `None` = pinned independent.
    explicit: HashMap<String, Option<String>>,
    links: Vec<SessionGraphLink>,
    /// Newest first, capped at `MAX_RECENT_MESSAGES`.
    recent: Vec<SessionGraphMessage>,
}

impl GraphState {
    fn from_persisted(mut p: PersistedGraph) -> Self {
        p.recent.truncate(MAX_RECENT_MESSAGES);
        Self {
            explicit: p.explicit.into_iter().collect(),
            links: p.links,
            recent: p.recent,
        }
    }

    fn to_persisted(&self) -> PersistedGraph {
        let explicit: BTreeMap<String, Option<String>> = self
            .explicit
            .iter()
            .map(|(k, v)| (k.clone(), v.clone()))
            .collect();
        PersistedGraph {
            version: GRAPH_FILE_VERSION,
            explicit,
            links: self.links.clone(),
            recent: self.recent.clone(),
        }
    }

    fn prune_to_existing(&mut self, existing: &HashSet<&str>) {
        self.explicit.retain(|sid, leader| {
            existing.contains(sid.as_str())
                && leader
                    .as_deref()
                    .is_none_or(|lid| existing.contains(lid) && lid != sid)
        });
        self.links.retain(|l| {
            l.from_session_id != l.to_session_id
                && existing.contains(l.from_session_id.as_str())
                && existing.contains(l.to_session_id.as_str())
        });
        self.recent.retain(|m| {
            m.from_session_id != m.to_session_id
                && existing.contains(m.from_session_id.as_str())
                && existing.contains(m.to_session_id.as_str())
        });
    }
}

/// Thread-safe, disk-backed store for the session hierarchy graph.
pub struct SessionGraphStore {
    path: Option<PathBuf>,
    state: Mutex<GraphState>,
}

impl SessionGraphStore {
    /// Opens the default store at `velox_config_dir().join("session-graph.json")`.
    pub fn open_default() -> Self {
        Self::with_path(velox_config_dir().join(GRAPH_FILENAME))
    }

    /// Creates an in-memory-only store (used by unit tests that should not touch disk).
    pub fn in_memory() -> Self {
        Self {
            path: None,
            state: Mutex::new(GraphState::default()),
        }
    }

    /// Opens or initializes a store persisted at `path`.
    /// Corrupt JSON is backed up to `<path>.bak` and replaced with an empty state (never panics).
    pub fn with_path(path: PathBuf) -> Self {
        let initial = load_from_path(&path);
        Self {
            path: Some(path),
            state: Mutex::new(initial),
        }
    }

    /// Records a terminal direct message (`Delivered` or `Failed`).
    /// Ignores self-messages, empty IDs, and duplicate message IDs already in `recent`.
    /// Returns `true` when the message was recorded.
    #[allow(clippy::too_many_arguments)]
    pub fn record_message(
        &self,
        id: String,
        from: String,
        to: String,
        status: GraphMessageStatus,
        preview: String,
        at: String,
        existing_ids: Option<&[String]>,
    ) -> bool {
        if id.trim().is_empty() || from.trim().is_empty() || to.trim().is_empty() || from == to {
            return false;
        }

        let persisted = {
            let mut state = self.state.lock().unwrap_or_else(|e| e.into_inner());
            if state.recent.iter().any(|m| m.id == id) {
                return false;
            }

            if let Some(link) = state
                .links
                .iter_mut()
                .find(|l| l.from_session_id == from && l.to_session_id == to)
            {
                match status {
                    GraphMessageStatus::Delivered => link.delivered += 1,
                    GraphMessageStatus::Failed => link.failed += 1,
                }
                if compare_rfc3339(&at, &link.first_at) == Ordering::Less {
                    link.first_at = at.clone();
                }
                if compare_rfc3339(&at, &link.last_at) != Ordering::Less {
                    link.last_at = at.clone();
                    link.last_preview = preview.clone();
                }
            } else {
                state.links.push(SessionGraphLink {
                    from_session_id: from.clone(),
                    to_session_id: to.clone(),
                    delivered: u64::from(status == GraphMessageStatus::Delivered),
                    failed: u64::from(status == GraphMessageStatus::Failed),
                    first_at: at.clone(),
                    last_at: at.clone(),
                    last_preview: preview.clone(),
                });
            }

            state.recent.insert(
                0,
                SessionGraphMessage {
                    id,
                    from_session_id: from,
                    to_session_id: to,
                    status,
                    preview,
                    at,
                },
            );
            state.recent.truncate(MAX_RECENT_MESSAGES);

            if let Some(ids) = existing_ids {
                let existing: HashSet<&str> = ids.iter().map(String::as_str).collect();
                state.prune_to_existing(&existing);
            }

            state.to_persisted()
        };

        self.persist(&persisted);
        true
    }

    /// Pins `leader_id` as the explicit leader of `session_id`, or pins "no leader" (independent)
    /// when `leader_id` is `None`.
    pub fn set_leader(
        &self,
        session_id: &str,
        leader_id: Option<&str>,
        existing_ids: &[String],
    ) -> VeloxResult<SessionGraphSnapshot> {
        let existing: HashSet<&str> = existing_ids.iter().map(String::as_str).collect();
        if !existing.contains(session_id) {
            return Err(VeloxError::InvalidInput(format!(
                "Unknown session: {session_id}"
            )));
        }

        if let Some(lid) = leader_id {
            if !existing.contains(lid) {
                return Err(VeloxError::InvalidInput(format!(
                    "Unknown leader session: {lid}"
                )));
            }
            if lid == session_id {
                return Err(VeloxError::InvalidInput(
                    "A session cannot lead itself".to_string(),
                ));
            }
        }

        let (persisted, snap) = {
            let mut state = self.state.lock().unwrap_or_else(|e| e.into_inner());

            if let Some(lid) = leader_id {
                // Reject cycles among explicit relations (excluding any previous edge of session_id).
                let mut cur: Option<&str> = Some(lid);
                let mut seen: HashSet<&str> = HashSet::new();
                while let Some(node) = cur {
                    if node == session_id {
                        return Err(VeloxError::InvalidInput(format!(
                            "Setting '{lid}' as leader of '{session_id}' would create a cycle"
                        )));
                    }
                    if !seen.insert(node) {
                        break;
                    }
                    cur = state
                        .explicit
                        .get(node)
                        .and_then(|opt| opt.as_deref())
                        .filter(|next| existing.contains(next));
                }
            }

            state
                .explicit
                .insert(session_id.to_string(), leader_id.map(str::to_string));
            state.prune_to_existing(&existing);
            let persisted = state.to_persisted();
            let snap = build_snapshot(&state, existing_ids);
            (persisted, snap)
        };

        self.persist(&persisted);
        Ok(snap)
    }

    /// Removes any pinned leader choice for `session_id` so its leader is inferred again.
    pub fn reset_leader(
        &self,
        session_id: &str,
        existing_ids: &[String],
    ) -> SessionGraphSnapshot {
        let existing: HashSet<&str> = existing_ids.iter().map(String::as_str).collect();
        let (persisted, snap) = {
            let mut state = self.state.lock().unwrap_or_else(|e| e.into_inner());
            state.explicit.remove(session_id);
            state.prune_to_existing(&existing);
            let persisted = state.to_persisted();
            let snap = build_snapshot(&state, existing_ids);
            (persisted, snap)
        };

        self.persist(&persisted);
        snap
    }

    /// Clears recorded `links` and `recent` history while keeping pinned explicit leaders intact.
    pub fn clear_history(&self, existing_ids: &[String]) -> SessionGraphSnapshot {
        let existing: HashSet<&str> = existing_ids.iter().map(String::as_str).collect();
        let (persisted, snap) = {
            let mut state = self.state.lock().unwrap_or_else(|e| e.into_inner());
            state.links.clear();
            state.recent.clear();
            state.prune_to_existing(&existing);
            let persisted = state.to_persisted();
            let snap = build_snapshot(&state, existing_ids);
            (persisted, snap)
        };

        self.persist(&persisted);
        snap
    }

    /// Builds a point-in-time snapshot for `existing_sessions` (preserving their order).
    pub fn snapshot(&self, existing_sessions: &[String]) -> SessionGraphSnapshot {
        let state = self.state.lock().unwrap_or_else(|e| e.into_inner());
        build_snapshot(&state, existing_sessions)
    }

    fn persist(&self, persisted: &PersistedGraph) {
        let Some(path) = self.path.as_deref() else {
            return;
        };
        if let Err(err) = save_atomic(path, persisted) {
            tracing::warn!(
                path = %path.display(),
                %err,
                "Failed to persist session-graph.json"
            );
        }
    }
}

fn build_snapshot(state: &GraphState, existing_sessions: &[String]) -> SessionGraphSnapshot {
    let existing: HashSet<&str> = existing_sessions.iter().map(String::as_str).collect();
    let hierarchy = compute_hierarchy(existing_sessions, &state.links, &state.explicit);

    let nodes: Vec<SessionGraphNode> = existing_sessions
        .iter()
        .map(|sid| {
            let (leader_id, leader_source) = hierarchy
                .get(sid)
                .cloned()
                .unwrap_or((None, None));
            let independent = matches!(state.explicit.get(sid), Some(None));
            SessionGraphNode {
                session_id: sid.clone(),
                leader_id,
                leader_source,
                independent,
            }
        })
        .collect();

    let links: Vec<SessionGraphLink> = state
        .links
        .iter()
        .filter(|l| {
            l.from_session_id != l.to_session_id
                && existing.contains(l.from_session_id.as_str())
                && existing.contains(l.to_session_id.as_str())
        })
        .cloned()
        .collect();

    let recent: Vec<SessionGraphMessage> = state
        .recent
        .iter()
        .filter(|m| {
            m.from_session_id != m.to_session_id
                && existing.contains(m.from_session_id.as_str())
                && existing.contains(m.to_session_id.as_str())
        })
        .cloned()
        .collect();

    SessionGraphSnapshot {
        nodes,
        links,
        recent,
        updated_at: Utc::now().to_rfc3339(),
    }
}

/// Pure hierarchy solver implementing the session graph contract:
/// 1. Explicit pinned choices win (`Some(leader)` = pinned leader, `None` = pinned independent).
/// 2. Remaining sessions infer a leader from delivered links (`delivered > 0`):
///    - `degree(x)` = count of distinct peers with which `x` exchanged delivered messages.
///    - For a pair `{A, B}` with traffic: higher degree is superior; on tie, whoever sent the
///      earliest message (`firstAt` of `A -> B` vs `B -> A`) is superior.
///    - Candidate leaders of `S` = peers `P` superior to `S`, ranked by:
///      higher `degree(P)` -> more total delivered messages between `P` and `S` -> earlier first
///      contact between `P` and `S` -> lexicographically smaller `P` id.
///    - Assigned in deterministic order (sorted session id), discarding any edge that would
///      introduce a cycle with already-assigned (explicit or inferred) edges.
pub fn compute_hierarchy(
    session_ids: &[String],
    links: &[SessionGraphLink],
    explicit: &HashMap<String, Option<String>>,
) -> HashMap<String, (Option<String>, Option<LeaderSource>)> {
    let valid: HashSet<&str> = session_ids.iter().map(String::as_str).collect();
    let mut result: HashMap<String, (Option<String>, Option<LeaderSource>)> = session_ids
        .iter()
        .map(|id| (id.clone(), (None, None)))
        .collect();

    let mut parents: HashMap<&str, &str> = HashMap::new();
    let mut fixed: HashSet<&str> = HashSet::new();

    // Deterministic order across sessions regardless of input ordering.
    let mut sorted_ids: Vec<&str> = valid.iter().copied().collect();
    sorted_ids.sort_unstable();

    // 1. Apply explicit pinned choices first.
    for &sid in &sorted_ids {
        let Some(choice) = explicit.get(sid) else {
            continue;
        };
        match choice {
            None => {
                // Pinned independent: no leader and inference is disabled.
                fixed.insert(sid);
            }
            Some(lid) => {
                let lid_str = lid.as_str();
                if valid.contains(lid_str)
                    && lid_str != sid
                    && !would_cycle(&parents, sid, lid_str)
                {
                    parents.insert(sid, lid_str);
                    fixed.insert(sid);
                    result.insert(
                        sid.to_string(),
                        (Some(lid.clone()), Some(LeaderSource::Explicit)),
                    );
                }
            }
        }
    }

    // 2. Aggregate delivered directed links between existing sessions.
    let mut directed: HashMap<(&str, &str), (u64, &str)> = HashMap::new();
    let mut neighbors: HashMap<&str, HashSet<&str>> = HashMap::new();

    for link in links {
        if link.delivered == 0 || link.from_session_id == link.to_session_id {
            continue;
        }
        let from = link.from_session_id.as_str();
        let to = link.to_session_id.as_str();
        if !valid.contains(from) || !valid.contains(to) {
            continue;
        }

        directed
            .entry((from, to))
            .and_modify(|(count, earliest)| {
                *count = count.saturating_add(link.delivered);
                if compare_rfc3339(&link.first_at, earliest) == Ordering::Less {
                    *earliest = link.first_at.as_str();
                }
            })
            .or_insert((link.delivered, link.first_at.as_str()));

        neighbors.entry(from).or_default().insert(to);
        neighbors.entry(to).or_default().insert(from);
    }

    let degree_of = |id: &str| -> usize { neighbors.get(id).map_or(0, HashSet::len) };

    let is_superior = |peer: &str, session: &str| -> bool {
        let deg_p = degree_of(peer);
        let deg_s = degree_of(session);
        if deg_p != deg_s {
            return deg_p > deg_s;
        }
        let p_to_s = directed.get(&(peer, session)).map(|(_, ts)| *ts);
        let s_to_p = directed.get(&(session, peer)).map(|(_, ts)| *ts);
        match (p_to_s, s_to_p) {
            (Some(_), None) => true,
            (None, Some(_)) | (None, None) => false,
            (Some(ts_p), Some(ts_s)) => compare_rfc3339(ts_p, ts_s) == Ordering::Less,
        }
    };

    let pair_stats = |peer: &str, session: &str| -> (u64, &str) {
        let a = directed.get(&(peer, session)).copied();
        let b = directed.get(&(session, peer)).copied();
        let total = a.map_or(0, |(c, _)| c).saturating_add(b.map_or(0, |(c, _)| c));
        let earliest = match (a, b) {
            (Some((_, ta)), Some((_, tb))) => {
                if compare_rfc3339(ta, tb) != Ordering::Greater {
                    ta
                } else {
                    tb
                }
            }
            (Some((_, ta)), None) => ta,
            (None, Some((_, tb))) => tb,
            (None, None) => "",
        };
        (total, earliest)
    };

    // 3. Infer leaders for unfixed sessions in deterministic id order, discarding cycle edges.
    for &sid in &sorted_ids {
        if fixed.contains(sid) {
            continue;
        }
        let Some(peers) = neighbors.get(sid) else {
            continue;
        };

        let mut candidates: Vec<(&str, usize, u64, &str)> = peers
            .iter()
            .copied()
            .filter(|&p| is_superior(p, sid))
            .map(|p| {
                let (total_msgs, first_contact) = pair_stats(p, sid);
                (p, degree_of(p), total_msgs, first_contact)
            })
            .collect();

        candidates.sort_by(|a, b| {
            b.1.cmp(&a.1)
                .then_with(|| b.2.cmp(&a.2))
                .then_with(|| compare_rfc3339(a.3, b.3))
                .then_with(|| a.0.cmp(b.0))
        });

        for (leader, _, _, _) in candidates {
            if !would_cycle(&parents, sid, leader) {
                parents.insert(sid, leader);
                result.insert(
                    sid.to_string(),
                    (Some(leader.to_string()), Some(LeaderSource::Inferred)),
                );
                break;
            }
        }
    }

    result
}

fn would_cycle(parents: &HashMap<&str, &str>, session_id: &str, leader_id: &str) -> bool {
    let mut cur: Option<&str> = Some(leader_id);
    let mut seen: HashSet<&str> = HashSet::new();
    while let Some(node) = cur {
        if node == session_id {
            return true;
        }
        if !seen.insert(node) {
            break;
        }
        cur = parents.get(node).copied();
    }
    false
}

fn compare_rfc3339(a: &str, b: &str) -> Ordering {
    match (
        DateTime::<FixedOffset>::parse_from_rfc3339(a),
        DateTime::<FixedOffset>::parse_from_rfc3339(b),
    ) {
        (Ok(da), Ok(db)) => da.cmp(&db),
        _ => a.cmp(b),
    }
}

fn load_from_path(path: &Path) -> GraphState {
    let raw = match std::fs::read_to_string(path) {
        Ok(raw) => raw,
        Err(err) if err.kind() == ErrorKind::NotFound => return GraphState::default(),
        Err(err) => {
            tracing::warn!(
                path = %path.display(),
                %err,
                "Failed to read session-graph.json; starting empty"
            );
            return GraphState::default();
        }
    };

    if raw.trim().is_empty() {
        return GraphState::default();
    }

    match serde_json::from_str::<PersistedGraph>(&raw) {
        Ok(parsed) => GraphState::from_persisted(parsed),
        Err(err) => {
            tracing::warn!(
                path = %path.display(),
                %err,
                "Corrupt session-graph.json; backing up to .bak and starting empty"
            );
            let bak = PathBuf::from(format!("{}.bak", path.display()));
            let _ = std::fs::remove_file(&bak);
            if let Err(rename_err) = std::fs::rename(path, &bak) {
                tracing::warn!(
                    path = %path.display(),
                    bak = %bak.display(),
                    err = %rename_err,
                    "Failed to rename corrupt session-graph.json to .bak"
                );
            }
            GraphState::default()
        }
    }
}

fn save_atomic(path: &Path, persisted: &PersistedGraph) -> std::io::Result<()> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)?;
    }
    let mut content = serde_json::to_string_pretty(persisted)
        .map_err(|e| std::io::Error::new(ErrorKind::InvalidData, e))?;
    content.push('\n');

    let seq = NEXT_TMP_SEQ.fetch_add(1, AtomicOrdering::Relaxed);
    let tmp = PathBuf::from(format!(
        "{}.{}.{seq}.tmp",
        path.display(),
        std::process::id()
    ));

    let write_res = (|| -> std::io::Result<()> {
        let mut file = std::fs::File::create(&tmp)?;
        file.write_all(content.as_bytes())?;
        file.sync_all()?;
        drop(file);
        std::fs::rename(&tmp, path)?;
        Ok(())
    })();

    if let Err(err) = write_res {
        let _ = std::fs::remove_file(&tmp);
        return Err(err);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn mk_link(from: &str, to: &str, delivered: u64, failed: u64, first_at: &str) -> SessionGraphLink {
        SessionGraphLink {
            from_session_id: from.into(),
            to_session_id: to.into(),
            delivered,
            failed,
            first_at: first_at.into(),
            last_at: first_at.into(),
            last_preview: "hello".into(),
        }
    }

    fn ids(list: &[&str]) -> Vec<String> {
        list.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn hub_leader_writes_to_vassals_and_they_reply() {
        let sessions = ids(&["L", "H1", "H2"]);
        let links = vec![
            mk_link("L", "H1", 2, 0, "2026-01-01T10:00:00Z"),
            mk_link("H1", "L", 2, 0, "2026-01-01T10:01:00Z"),
            mk_link("L", "H2", 1, 0, "2026-01-01T10:02:00Z"),
            mk_link("H2", "L", 1, 0, "2026-01-01T10:03:00Z"),
        ];
        let h = compute_hierarchy(&sessions, &links, &HashMap::new());

        assert_eq!(h["L"], (None, None));
        assert_eq!(h["H1"], (Some("L".into()), Some(LeaderSource::Inferred)));
        assert_eq!(h["H2"], (Some("L".into()), Some(LeaderSource::Inferred)));
    }

    #[test]
    fn vassals_reporting_first_still_infer_hub_as_leader_by_degree() {
        let sessions = ids(&["L", "H1", "H2"]);
        let links = vec![
            mk_link("H1", "L", 3, 0, "2026-01-01T10:00:00Z"),
            mk_link("H2", "L", 2, 0, "2026-01-01T10:01:00Z"),
        ];
        let h = compute_hierarchy(&sessions, &links, &HashMap::new());

        assert_eq!(h["L"], (None, None));
        assert_eq!(h["H1"], (Some("L".into()), Some(LeaderSource::Inferred)));
        assert_eq!(h["H2"], (Some("L".into()), Some(LeaderSource::Inferred)));
    }

    #[test]
    fn isolated_pair_infers_initiator_as_leader() {
        let sessions = ids(&["A", "B"]);
        let links = vec![
            mk_link("B", "A", 1, 0, "2026-01-01T10:00:00Z"),
            mk_link("A", "B", 5, 0, "2026-01-01T10:05:00Z"),
        ];
        let h = compute_hierarchy(&sessions, &links, &HashMap::new());

        assert_eq!(h["B"], (None, None));
        assert_eq!(h["A"], (Some("B".into()), Some(LeaderSource::Inferred)));
    }

    #[test]
    fn explicit_wins_over_inferred_and_independent_blocks_inference() {
        let sessions = ids(&["L", "H1", "H2"]);
        let links = vec![
            mk_link("L", "H1", 4, 0, "2026-01-01T10:00:00Z"),
            mk_link("L", "H2", 4, 0, "2026-01-01T10:00:00Z"),
        ];
        let mut explicit = HashMap::new();
        explicit.insert("H1".to_string(), Some("H2".to_string()));
        explicit.insert("H2".to_string(), None);

        let h = compute_hierarchy(&sessions, &links, &explicit);
        assert_eq!(h["L"], (None, None));
        assert_eq!(h["H1"], (Some("H2".into()), Some(LeaderSource::Explicit)));
        assert_eq!(h["H2"], (None, None));
    }

    #[test]
    fn equal_degree_triangle_produces_no_cycle() {
        let sessions = ids(&["A", "B", "C"]);
        let links = vec![
            mk_link("A", "B", 1, 0, "2026-01-01T10:00:00Z"),
            mk_link("B", "C", 1, 0, "2026-01-01T10:01:00Z"),
            mk_link("C", "A", 1, 0, "2026-01-01T10:02:00Z"),
        ];
        let h = compute_hierarchy(&sessions, &links, &HashMap::new());

        // Every node must reach a root (None) without cycling.
        for sid in &sessions {
            let mut cur = Some(sid.as_str());
            let mut steps = 0;
            while let Some(node) = cur {
                steps += 1;
                assert!(steps <= sessions.len(), "cycle detected starting at {sid}");
                cur = h[node].0.as_deref();
            }
        }
        // Exactly one root, two vassals.
        let roots = sessions.iter().filter(|s| h[*s].0.is_none()).count();
        assert_eq!(roots, 1);
    }

    #[test]
    fn failed_only_links_do_not_count_for_inference() {
        let sessions = ids(&["A", "B", "C"]);
        let links = vec![
            mk_link("A", "B", 0, 5, "2026-01-01T10:00:00Z"),
            mk_link("A", "C", 0, 2, "2026-01-01T10:01:00Z"),
        ];
        let h = compute_hierarchy(&sessions, &links, &HashMap::new());

        assert_eq!(h["A"], (None, None));
        assert_eq!(h["B"], (None, None));
        assert_eq!(h["C"], (None, None));
    }

    #[test]
    fn candidate_tiebreakers_degree_then_messages_then_oldest_then_id() {
        // S talks to both P1 and P2, each having degree 2 (P1 also talks to X1, P2 also talks to X2).
        let sessions = ids(&["S", "P1", "P2", "X1", "X2"]);

        // Tie on degree (2 vs 2) -> more messages with S wins (P2 has 5 vs P1's 2).
        let links_msgs = vec![
            mk_link("P1", "X1", 1, 0, "2026-01-01T09:00:00Z"),
            mk_link("P2", "X2", 1, 0, "2026-01-01T09:00:00Z"),
            mk_link("P1", "S", 2, 0, "2026-01-01T09:01:00Z"),
            mk_link("P2", "S", 3, 0, "2026-01-01T09:05:00Z"),
            mk_link("S", "P2", 2, 0, "2026-01-01T09:06:00Z"),
        ];
        let h1 = compute_hierarchy(&sessions, &links_msgs, &HashMap::new());
        assert_eq!(h1["S"], (Some("P2".into()), Some(LeaderSource::Inferred)));

        // Tie on degree & message count -> earlier first contact wins (P1 at 09:01 vs P2 at 09:05).
        let links_time = vec![
            mk_link("P1", "X1", 1, 0, "2026-01-01T09:00:00Z"),
            mk_link("P2", "X2", 1, 0, "2026-01-01T09:00:00Z"),
            mk_link("P1", "S", 2, 0, "2026-01-01T09:01:00Z"),
            mk_link("P2", "S", 2, 0, "2026-01-01T09:05:00Z"),
        ];
        let h2 = compute_hierarchy(&sessions, &links_time, &HashMap::new());
        assert_eq!(h2["S"], (Some("P1".into()), Some(LeaderSource::Inferred)));
    }

    #[test]
    fn explicit_cycle_and_invalid_inputs_are_rejected() {
        let store = SessionGraphStore::in_memory();
        let sessions = ids(&["A", "B", "C"]);

        // Unknown session / leader / self
        assert!(matches!(
            store.set_leader("missing", Some("A"), &sessions),
            Err(VeloxError::InvalidInput(_))
        ));
        assert!(matches!(
            store.set_leader("A", Some("missing"), &sessions),
            Err(VeloxError::InvalidInput(_))
        ));
        assert!(matches!(
            store.set_leader("A", Some("A"), &sessions),
            Err(VeloxError::InvalidInput(_))
        ));

        // Chain A -> B -> C, then reject C -> A
        store.set_leader("A", Some("B"), &sessions).unwrap();
        store.set_leader("B", Some("C"), &sessions).unwrap();
        assert!(matches!(
            store.set_leader("C", Some("A"), &sessions),
            Err(VeloxError::InvalidInput(_))
        ));

        // Direct 2-cycle also rejected
        assert!(matches!(
            store.set_leader("B", Some("A"), &sessions),
            Err(VeloxError::InvalidInput(_))
        ));
    }

    #[test]
    fn store_persists_dedupes_caps_recent_and_recovers_corrupt_json() {
        let dir = std::env::temp_dir().join(format!("velox-graph-test-{}", uuid::Uuid::new_v4()));
        let path = dir.join("session-graph.json");
        let sessions = ids(&["L", "W1", "W2"]);

        {
            let store = SessionGraphStore::with_path(path.clone());
            assert!(store.record_message(
                "m1".into(),
                "L".into(),
                "W1".into(),
                GraphMessageStatus::Delivered,
                "first".into(),
                "2026-01-01T10:00:00Z".into(),
                Some(&sessions),
            ));
            // Duplicate id is ignored
            assert!(!store.record_message(
                "m1".into(),
                "L".into(),
                "W1".into(),
                GraphMessageStatus::Delivered,
                "dup".into(),
                "2026-01-01T10:01:00Z".into(),
                Some(&sessions),
            ));
            // Self-message is ignored
            assert!(!store.record_message(
                "m-self".into(),
                "L".into(),
                "L".into(),
                GraphMessageStatus::Delivered,
                "self".into(),
                "2026-01-01T10:02:00Z".into(),
                Some(&sessions),
            ));
            // Pin W2 as independent
            let snap = store.set_leader("W2", None, &sessions).unwrap();
            assert_eq!(snap.nodes.len(), 3);
            assert!(snap.nodes[2].independent);
            assert_eq!(snap.nodes[2].leader_id, None);
        }

        // Reload from disk
        {
            let reloaded = SessionGraphStore::with_path(path.clone());
            let snap = reloaded.snapshot(&sessions);
            assert_eq!(snap.links.len(), 1);
            assert_eq!(snap.links[0].delivered, 1);
            assert_eq!(snap.recent.len(), 1);
            assert_eq!(snap.recent[0].id, "m1");
            assert!(snap.nodes[2].independent);
            assert_eq!(snap.nodes[1].leader_id.as_deref(), Some("L"));
            assert_eq!(snap.nodes[1].leader_source, Some(LeaderSource::Inferred));

            // Clear history preserves explicit independent flag
            let cleared = reloaded.clear_history(&sessions);
            assert!(cleared.links.is_empty());
            assert!(cleared.recent.is_empty());
            assert!(cleared.nodes[2].independent);

            // Reset leader clears independent flag
            let reset = reloaded.reset_leader("W2", &sessions);
            assert!(!reset.nodes[2].independent);

            // Cap recent at 100, newest first
            for i in 0..110 {
                assert!(reloaded.record_message(
                    format!("msg-{i}"),
                    "L".into(),
                    "W1".into(),
                    GraphMessageStatus::Delivered,
                    format!("p-{i}"),
                    format!("2026-01-01T10:{:02}:{:02}Z", i / 60, i % 60),
                    Some(&sessions),
                ));
            }
            let capped = reloaded.snapshot(&sessions);
            assert_eq!(capped.recent.len(), 100);
            assert_eq!(capped.recent[0].id, "msg-109");
            assert_eq!(capped.links[0].delivered, 110);
        }

        // Corrupt JSON is moved to .bak and store starts empty without panicking
        std::fs::write(&path, "{not valid json").unwrap();
        let recovered = SessionGraphStore::with_path(path.clone());
        let bak = PathBuf::from(format!("{}.bak", path.display()));
        assert!(bak.is_file());
        assert!(recovered.snapshot(&sessions).links.is_empty());

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn snapshot_serializes_exact_camel_case_contract() {
        let store = SessionGraphStore::in_memory();
        let sessions = ids(&["s1", "s2"]);
        store.record_message(
            "id-1".into(),
            "s1".into(),
            "s2".into(),
            GraphMessageStatus::Delivered,
            "hi".into(),
            "2026-01-01T10:00:00Z".into(),
            Some(&sessions),
        );
        let snap = store.snapshot(&sessions);
        let val = serde_json::to_value(&snap).unwrap();

        assert_eq!(val["nodes"][0]["sessionId"], "s1");
        assert!(val["nodes"][0]["leaderId"].is_null());
        assert!(val["nodes"][0]["leaderSource"].is_null());
        assert_eq!(val["nodes"][0]["independent"], false);
        assert_eq!(val["nodes"][1]["sessionId"], "s2");
        assert_eq!(val["nodes"][1]["leaderId"], "s1");
        assert_eq!(val["nodes"][1]["leaderSource"], "inferred");
        assert_eq!(val["links"][0]["fromSessionId"], "s1");
        assert_eq!(val["links"][0]["toSessionId"], "s2");
        assert_eq!(val["links"][0]["delivered"], 1);
        assert_eq!(val["links"][0]["failed"], 0);
        assert_eq!(val["links"][0]["firstAt"], "2026-01-01T10:00:00Z");
        assert_eq!(val["links"][0]["lastAt"], "2026-01-01T10:00:00Z");
        assert_eq!(val["links"][0]["lastPreview"], "hi");
        assert_eq!(val["recent"][0]["status"], "delivered");
        assert!(val["updatedAt"].is_string());
    }
}
