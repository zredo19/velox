//! First prompt of a session the launcher just created (start from a GitHub issue). It reuses the
//! local message queue, so it is typed only once the agent's prompt is ready, and never into the
//! plain shell that is left when the agent quits or does not start.

use super::*;

impl TeamHub {
    /// Queues `payload` for a freshly spawned session. Delivery success or failure is reported
    /// through the usual local message events.
    pub(crate) fn queue_initial_prompt(
        &self,
        session: &SessionRecord,
        from_title: &str,
        payload: String,
    ) {
        let message_id = Uuid::new_v4().to_string();
        let preview = make_message_preview(&payload);
        let should_spawn = {
            let mut queues = self.local_queues.lock().unwrap_or_else(|e| e.into_inner());
            let entry = queues.entry(session.id.clone()).or_default();
            entry.pending.push_back(QueuedLocalMessage {
                message_id: message_id.clone(),
                from_session_id: None,
                from_title: from_title.to_string(),
                to_session_id: session.id.clone(),
                to_title: session.title.clone(),
                payload,
                preview: preview.clone(),
                woke_up: false,
                waiting_after_wake: true,
                enqueued_at: Instant::now(),
                agent_only: true,
                done_tx: None,
            });
            !std::mem::replace(&mut entry.worker_running, true)
        };

        self.emit_local_message(
            &message_id,
            None,
            from_title,
            &session.id,
            &session.title,
            LocalMessageStatus::Queued,
            false,
            &preview,
            false,
        );

        if should_spawn {
            if let Some(hub) = self.self_weak.upgrade() {
                let target = session.id.clone();
                spawn_on_runtime(async move {
                    hub.drain_local_queue(target).await;
                });
            }
        }
    }
}
