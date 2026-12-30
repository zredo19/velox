import { useCallback, useEffect, useRef } from "react";
import { onAction, sendNotification } from "@tauri-apps/plugin-notification";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow, UserAttentionType } from "@tauri-apps/api/window";
import { t } from "../i18n";
import type { AgentActivity } from "../lib/agentActivity";
import {
  AGENT_LABELS,
  buildAttentionNotification,
  buildPrWatchNotification,
  classifyAttention,
  createAttentionBatcher,
  isSessionInView,
  type AttentionBatcher,
  type ResolvedAttentionItem,
} from "../lib/attentionNotifications";
import type { PrWatchNotice } from "../types/github";
import type { SessionRecord } from "../types/ipc";

/** Transitions landing within this window share one notification. */
const BATCH_WINDOW_MS = 1200;
/** A session is not notified twice for the same reason within this time (flapping prompts). */
const SAME_REASON_COOLDOWN_MS = 15_000;
/** Emitted by the Rust side when a Velox-branded toast is clicked (`commands/notify.rs`). */
const VELOX_TOAST_ACTIVATED = "velox://notification-activated";
/** Emitted by the PR watcher (`pr_watch/mod.rs`), already filtered by `config.notifications`. */
const PR_WATCH_NOTICE = "pr-watch-notice";
/** Notification ids remembered to map a click back to its session. */
const MAX_TRACKED_NOTIFICATIONS = 64;

export interface AttentionNotificationsOptions {
  sessions: SessionRecord[];
  activeSessionId: string | null;
  remoteSelected: boolean;
  /** Local sessions on screen right now (the split view shows several). Read when needed. */
  getVisibleSessionIds?: () => readonly string[];
  /** `config.notifications`: native notification + taskbar flash. */
  enabled: boolean;
  /** Selects a local session (called when the user clicks a notification). */
  onOpenSession: (sessionId: string) => void;
}

export type NotifyAttention = (
  sessionId: string,
  prev: AgentActivity | null,
  next: AgentActivity | null,
  workingDurationMs: number,
) => void;

function isTauriRuntime(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

async function bringWindowToFront(): Promise<void> {
  const win = getCurrentWindow();
  await win.unminimize().catch(() => {});
  await win.show().catch(() => {});
  await win.setFocus().catch(() => {});
}

/**
 * Native Windows notifications and a taskbar flash when an agent needs input ("blocked") or
 * finishes a work turn while Velox is unfocused or the session is not on screen.
 *
 * Holds no React state, so it never re-renders App; the returned callback is stable and meant
 * to be called from `reportActivity` with every activity transition.
 *
 * On Windows the toast is sent by the `notify_attention` command, so it carries the Velox name
 * and logo even when the exe runs from `target\release` (the plugin would brand it "Windows
 * PowerShell" there). Elsewhere, or if that command fails, the notification plugin sends it.
 *
 * Clicking a toast brings Velox to the front and selects the session. On Windows that click is
 * reported only while the toast is on screen, not once it sits in the Action Center.
 */
export function useAttentionNotifications(options: AttentionNotificationsOptions): NotifyAttention {
  const optionsRef = useRef(options);
  optionsRef.current = options;
  const batcherRef = useRef<AttentionBatcher | null>(null);

  useEffect(() => {
    if (!isTauriRuntime()) return;
    let disposed = false;
    // Plugin ids are 32-bit integers; start at a random point so ids differ across reloads.
    let nextId = Math.floor(Math.random() * 1_000_000_000);
    const sessionByNotification = new Map<number, string>();

    const notify = (items: ResolvedAttentionItem[]) => {
      const content = buildAttentionNotification(items, t);
      if (!content) return;
      // Clicking a grouped notification opens the first session that needs input.
      const target = items.find((i) => i.kind === "blocked") ?? items[0];
      send(content, target.sessionId);
    };

    const send = (content: { title: string; body: string }, sessionId: string | null) => {
      const id = (nextId = (nextId + 1) % 2_000_000_000);
      if (sessionId) sessionByNotification.set(id, sessionId);
      if (sessionByNotification.size > MAX_TRACKED_NOTIFICATIONS) {
        const oldest = sessionByNotification.keys().next().value;
        if (oldest !== undefined) sessionByNotification.delete(oldest);
      }
      const viaPlugin = () => {
        try {
          sendNotification({ id, ...content, extra: { sessionId } });
        } catch {
          // The notification service is unavailable: the taskbar flash still applies.
        }
      };
      invoke("notify_attention", { ...content, sessionId }).catch(viaPlugin);
    };

    const openFromNotification = (sessionId: string | undefined) => {
      void bringWindowToFront().then(() => {
        if (sessionId && optionsRef.current.sessions.some((s) => s.id === sessionId)) {
          optionsRef.current.onOpenSession(sessionId);
        }
      });
    };

    const batcher = createAttentionBatcher({
      windowMs: BATCH_WINDOW_MS,
      cooldownMs: SAME_REASON_COOLDOWN_MS,
      now: Date.now,
      setTimer: (fn, ms) => window.setTimeout(fn, ms),
      clearTimer: (handle) => window.clearTimeout(handle as number),
      onFlush: (items) => {
        const opts = optionsRef.current;
        if (!opts.enabled) return;
        const view = {
          windowFocused: document.hasFocus(),
          activeSessionId: opts.activeSessionId,
          remoteSelected: opts.remoteSelected,
          visibleSessionIds: opts.getVisibleSessionIds?.(),
        };
        const resolved: ResolvedAttentionItem[] = [];
        for (const item of items) {
          // The user may have opened the session while the batch was waiting.
          if (isSessionInView(view, item.sessionId)) continue;
          const session = opts.sessions.find((s) => s.id === item.sessionId);
          if (!session) continue;
          resolved.push({
            ...item,
            agentLabel: AGENT_LABELS[session.activeAgent ?? session.agentKind],
            title: session.title,
          });
        }
        if (resolved.length === 0) return;
        notify(resolved);
        if (!view.windowFocused) {
          // Critical keeps flashing until Velox is focused; Informational flashes a few times
          // and leaves the taskbar button highlighted until then. Windows stops both on focus.
          const attention = resolved.some((i) => i.kind === "blocked")
            ? UserAttentionType.Critical
            : UserAttentionType.Informational;
          void getCurrentWindow().requestUserAttention(attention).catch(() => {});
        }
      },
    });
    batcherRef.current = batcher;

    let removeActionListener: (() => void) | undefined;
    void onAction((event) => {
      if (event.actionId !== "tap") return;
      const fromExtra = event.notification?.extra?.sessionId;
      const sessionId =
        typeof fromExtra === "string"
          ? fromExtra
          : event.notification
            ? sessionByNotification.get(event.notification.id)
            : undefined;
      openFromNotification(sessionId);
    })
      .then((listener) => {
        if (disposed) void listener.unregister();
        else removeActionListener = () => void listener.unregister();
      })
      .catch(() => {});

    let removeToastListener: (() => void) | undefined;
    void listen<{ sessionId?: string | null }>(VELOX_TOAST_ACTIVATED, (event) => {
      openFromNotification(event.payload.sessionId ?? undefined);
    })
      .then((unlisten) => {
        if (disposed) unlisten();
        else removeToastListener = unlisten;
      })
      .catch(() => {});

    let removePrListener: (() => void) | undefined;
    void listen<PrWatchNotice>(PR_WATCH_NOTICE, (event) => {
      send(buildPrWatchNotification(event.payload, t), event.payload.sessionId);
    })
      .then((unlisten) => {
        if (disposed) unlisten();
        else removePrListener = unlisten;
      })
      .catch(() => {});

    return () => {
      disposed = true;
      batcher.dispose();
      batcherRef.current = null;
      removeActionListener?.();
      removeToastListener?.();
      removePrListener?.();
    };
  }, []);

  return useCallback<NotifyAttention>((sessionId, prev, next, workingDurationMs) => {
    const batcher = batcherRef.current;
    if (!batcher) return;
    if (next === "working") {
      // Back to work before the batch went out (e.g. a prompt answered elsewhere).
      batcher.forget(sessionId);
      return;
    }
    const kind = classifyAttention(prev, next, workingDurationMs);
    if (!kind) return;
    const opts = optionsRef.current;
    if (!opts.enabled) return;
    const view = {
      windowFocused: document.hasFocus(),
      activeSessionId: opts.activeSessionId,
      remoteSelected: opts.remoteSelected,
      visibleSessionIds: opts.getVisibleSessionIds?.(),
    };
    if (isSessionInView(view, sessionId)) return;
    batcher.push({ sessionId, kind });
  }, []);
}
