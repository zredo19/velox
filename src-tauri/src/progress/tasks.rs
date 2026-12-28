//! Steps done out of the total, as reported by the agent of each session. Memory only.

use crate::git::github::sanitize_external;
use serde::Serialize;
use serde_json::{Map, Value};
use std::collections::{HashMap, HashSet};
use std::sync::{Mutex, MutexGuard};

/// Emitted when a session reports, clears, or loses its progress: [`SessionProgressEvent`].
pub const EVT_SESSION_PROGRESS: &str = "session-progress";

const MAX_TOTAL: u32 = 999;
const MAX_LABEL_CHARS: usize = 40;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TaskProgress {
    pub done: u32,
    pub total: u32,
    pub label: Option<String>,
    /// Epoch milliseconds.
    pub updated_at: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionProgressEvent {
    pub session_id: String,
    pub progress: Option<TaskProgress>,
}

/// A valid report from an agent.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TaskUpdate {
    pub done: u32,
    pub total: u32,
    pub label: Option<String>,
}

/// Reads the arguments of `session_progress`. `Ok(None)` means clear.
pub fn parse_update(args: &Map<String, Value>) -> Result<Option<TaskUpdate>, String> {
    match args.get("clear") {
        None | Some(Value::Null) | Some(Value::Bool(false)) => {}
        Some(Value::Bool(true)) => return Ok(None),
        Some(_) => return Err("clear must be a boolean".to_string()),
    }
    let number = |key: &str| {
        args.get(key)
            .and_then(Value::as_u64)
            .and_then(|n| u32::try_from(n).ok())
    };
    let done =
        number("done").ok_or_else(|| "done must be an integer of 0 or more".to_string())?;
    let total = number("total")
        .filter(|t| (1..=MAX_TOTAL).contains(t))
        .ok_or_else(|| format!("total must be an integer from 1 to {MAX_TOTAL}"))?;
    if done > total {
        return Err(format!(
            "done ({done}) cannot be more than total ({total})"
        ));
    }
    let label = match args.get("label") {
        None | Some(Value::Null) => None,
        Some(Value::String(raw)) => {
            let clean = sanitize_external(raw).replace(['\n', '\t'], " ");
            let clean = clean.trim();
            if clean.chars().count() > MAX_LABEL_CHARS {
                return Err(format!(
                    "label must have at most {MAX_LABEL_CHARS} characters"
                ));
            }
            (!clean.is_empty()).then(|| clean.to_string())
        }
        Some(_) => return Err("label must be a string".to_string()),
    };
    Ok(Some(TaskUpdate { done, total, label }))
}

#[derive(Default)]
pub struct TaskProgressStore {
    by_session: Mutex<HashMap<String, TaskProgress>>,
}

impl TaskProgressStore {
    fn lock(&self) -> MutexGuard<'_, HashMap<String, TaskProgress>> {
        self.by_session.lock().unwrap_or_else(|e| e.into_inner())
    }

    pub fn snapshot(&self) -> HashMap<String, TaskProgress> {
        self.lock().clone()
    }

    /// Stores the report (`None` clears it) and returns what the UI should show now.
    pub fn set(&self, session_id: &str, update: Option<TaskUpdate>) -> Option<TaskProgress> {
        let progress = update.map(|u| TaskProgress {
            done: u.done,
            total: u.total,
            label: u.label,
            updated_at: u64::try_from(chrono::Utc::now().timestamp_millis()).unwrap_or(0),
        });
        let mut map = self.lock();
        match &progress {
            Some(p) => map.insert(session_id.to_string(), p.clone()),
            None => map.remove(session_id),
        };
        progress
    }

    /// Forgets every session that is not in `open`, and returns those it forgot.
    pub fn retain(&self, open: &HashSet<&str>) -> Vec<String> {
        let mut map = self.lock();
        let closed: Vec<String> = map
            .keys()
            .filter(|id| !open.contains(id.as_str()))
            .cloned()
            .collect();
        for id in &closed {
            map.remove(id);
        }
        closed
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn parse(args: Value) -> Result<Option<TaskUpdate>, String> {
        parse_update(args.as_object().expect("object"))
    }

    #[test]
    fn accepts_valid_reports() {
        assert_eq!(
            parse(json!({ "done": 3, "total": 5, "label": " Escribir\ntests " })),
            Ok(Some(TaskUpdate {
                done: 3,
                total: 5,
                label: Some("Escribir tests".to_string())
            }))
        );
        assert_eq!(
            parse(json!({ "done": 0, "total": 999, "label": "" })),
            Ok(Some(TaskUpdate {
                done: 0,
                total: 999,
                label: None
            }))
        );
        assert_eq!(parse(json!({ "clear": true })), Ok(None));
        // The limit is in characters, not bytes.
        assert!(parse(json!({ "done": 1, "total": 1, "label": "ñ".repeat(40) })).is_ok());
    }

    #[test]
    fn rejects_invalid_reports() {
        for (args, expected) in [
            (json!({}), "done"),
            (json!({ "clear": false }), "done"),
            (json!({ "clear": "yes" }), "clear"),
            (json!({ "done": -1, "total": 5 }), "done"),
            (json!({ "done": 1.5, "total": 5 }), "done"),
            (json!({ "done": 1 }), "total"),
            (json!({ "done": 0, "total": 0 }), "total"),
            (json!({ "done": 1, "total": 1000 }), "total"),
            (json!({ "done": 6, "total": 5 }), "cannot be more than"),
            (json!({ "done": 1, "total": 5, "label": 7 }), "label"),
            (json!({ "done": 1, "total": 5, "label": "x".repeat(41) }), "label"),
        ] {
            let err = parse(args.clone()).expect_err("must be rejected");
            assert!(err.contains(expected), "{args}: {err}");
        }
    }

    #[test]
    fn stores_clears_and_forgets_closed_sessions() {
        let store = TaskProgressStore::default();
        let update = |done: u32| {
            Some(TaskUpdate {
                done,
                total: 5,
                label: None,
            })
        };
        store.set("a", update(1));
        let shown = store.set("a", update(2)).expect("progress");
        assert_eq!((shown.done, shown.total), (2, 5));
        assert!(shown.updated_at > 0);
        store.set("b", update(1));
        assert_eq!(store.set("b", None), None);
        store.set("c", update(1));

        assert_eq!(
            store.retain(&HashSet::from(["a", "b"])),
            vec!["c".to_string()]
        );
        assert_eq!(store.snapshot(), HashMap::from([("a".to_string(), shown)]));
    }

    #[test]
    fn event_has_the_agreed_shape() {
        let event = SessionProgressEvent {
            session_id: "s".to_string(),
            progress: Some(TaskProgress {
                done: 1,
                total: 2,
                label: None,
                updated_at: 9,
            }),
        };
        assert_eq!(
            serde_json::to_value(&event).unwrap(),
            json!({
                "sessionId": "s",
                "progress": { "done": 1, "total": 2, "label": null, "updatedAt": 9 }
            })
        );
    }
}
