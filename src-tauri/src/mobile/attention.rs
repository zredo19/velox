//! When to tell the phone that an agent wants the user back.
//!
//! Same rules as the desktop (`src/lib/attentionNotifications.ts` + `completionSound.ts`), fed by
//! the backend screen classifier (`session::detector::detect_screen_activity`, the vt100-rendered
//! screen, which is the signal the desktop panes use too; the per-chunk `SessionStatus` guess is
//! too noisy for notifications):
//! - `needsInput`: activity becomes `Blocked` after a different, observed state.
//! - `finished`: `Working` -> `Idle` after at least `MIN_WORKING` of work.
//!
//! A session is not notified twice for the same reason within `SAME_REASON_COOLDOWN`.

use crate::mobile::protocol::AttentionKind;
use crate::session::detector::AgentActivity;
use std::collections::HashMap;
use std::time::{Duration, Instant};

pub const MIN_WORKING: Duration = Duration::from_millis(1500);
pub const SAME_REASON_COOLDOWN: Duration = Duration::from_secs(15);

struct Tracked {
    activity: AgentActivity,
    working_since: Option<Instant>,
}

#[derive(Default)]
pub struct AttentionTracker {
    sessions: HashMap<String, Tracked>,
    last_sent: HashMap<(String, AttentionKind), Instant>,
}

impl AttentionTracker {
    /// Records the latest classified activity of `session_id`; returns a reason to notify, if any.
    pub fn observe(
        &mut self,
        session_id: &str,
        next: Option<AgentActivity>,
        now: Instant,
    ) -> Option<AttentionKind> {
        // Indeterminate screens (mid-redraw) keep the previous state.
        let next = next?;
        let prev = self.sessions.get(session_id);
        let kind = match prev {
            None => None,
            Some(p) if next == AgentActivity::Blocked && p.activity != AgentActivity::Blocked => {
                Some(AttentionKind::NeedsInput)
            }
            Some(p)
                if p.activity == AgentActivity::Working
                    && next == AgentActivity::Idle
                    && p
                        .working_since
                        .is_some_and(|t| now.duration_since(t) >= MIN_WORKING) =>
            {
                Some(AttentionKind::Finished)
            }
            Some(_) => None,
        };
        let working_since = match (prev, next) {
            (Some(p), AgentActivity::Working) if p.activity == AgentActivity::Working => {
                p.working_since
            }
            (_, AgentActivity::Working) => Some(now),
            _ => None,
        };
        self.sessions.insert(
            session_id.to_string(),
            Tracked {
                activity: next,
                working_since,
            },
        );

        let kind = kind?;
        let key = (session_id.to_string(), kind);
        if self
            .last_sent
            .get(&key)
            .is_some_and(|t| now.duration_since(*t) < SAME_REASON_COOLDOWN)
        {
            return None;
        }
        self.last_sent.insert(key, now);
        Some(kind)
    }

    /// Drops state of sessions that no longer exist.
    pub fn retain(&mut self, live: impl Fn(&str) -> bool) {
        self.sessions.retain(|id, _| live(id));
        self.last_sent.retain(|(id, _), _| live(id));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use AgentActivity::*;

    #[test]
    fn blocked_after_observed_state_needs_input() {
        let mut t = AttentionTracker::default();
        let now = Instant::now();
        assert_eq!(t.observe("s", Some(Working), now), None);
        assert_eq!(
            t.observe("s", Some(Blocked), now),
            Some(AttentionKind::NeedsInput)
        );
        // Still blocked: no repeat.
        assert_eq!(t.observe("s", Some(Blocked), now), None);
    }

    #[test]
    fn first_observation_never_notifies() {
        let mut t = AttentionTracker::default();
        assert_eq!(t.observe("s", Some(Blocked), Instant::now()), None);
    }

    #[test]
    fn finished_needs_a_real_work_turn() {
        let mut t = AttentionTracker::default();
        let now = Instant::now();
        t.observe("s", Some(Idle), now);
        t.observe("s", Some(Working), now);
        // Spinner flicker: too short.
        assert_eq!(t.observe("s", Some(Idle), now + Duration::from_millis(500)), None);
        let start = now + Duration::from_secs(1);
        t.observe("s", Some(Working), start);
        t.observe("s", Some(Working), start + Duration::from_secs(1));
        assert_eq!(
            t.observe("s", Some(Idle), start + Duration::from_secs(2)),
            Some(AttentionKind::Finished)
        );
    }

    #[test]
    fn indeterminate_screen_keeps_state() {
        let mut t = AttentionTracker::default();
        let now = Instant::now();
        t.observe("s", Some(Working), now);
        assert_eq!(t.observe("s", None, now + Duration::from_secs(1)), None);
        assert_eq!(
            t.observe("s", Some(Idle), now + Duration::from_secs(2)),
            Some(AttentionKind::Finished)
        );
    }

    #[test]
    fn same_reason_cooldown() {
        let mut t = AttentionTracker::default();
        let now = Instant::now();
        t.observe("s", Some(Working), now);
        assert!(t.observe("s", Some(Blocked), now).is_some());
        t.observe("s", Some(Working), now + Duration::from_secs(1));
        assert_eq!(t.observe("s", Some(Blocked), now + Duration::from_secs(2)), None);
        t.observe("s", Some(Working), now + Duration::from_secs(20));
        assert!(t
            .observe("s", Some(Blocked), now + Duration::from_secs(21))
            .is_some());
    }
}
