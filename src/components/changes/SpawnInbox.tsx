import { memo, useEffect, useMemo, useRef, useState } from "react";
import { Check, GitBranch, Loader2, X } from "lucide-react";
import { useT } from "../../i18n";
import { getErrorMessage } from "../../lib/errors";
import {
  accountReasonKey,
  groupPendingSpawnRequests,
  spawnAgentLabel,
  truncateTaskPreview,
  type SpawnRequestGroup,
} from "../../lib/spawnInbox";
import type { SpawnRequestTicket } from "../../types/ipc";
import { Badge, IconButton } from "../ui";

export interface SpawnInboxProps {
  pendingRequests: SpawnRequestTicket[];
  /** Shift slightly left/up when TaskInbox is simultaneously showing cards. */
  offsetForTasks?: boolean;
  onRespond: (requestId: string, accept: boolean) => Promise<SpawnRequestTicket>;
  onRespondBatch: (
    requestIds: string[],
    accept: boolean,
  ) => Promise<SpawnRequestTicket[]>;
}

const MAX_VISIBLE_GROUPS = 3;

/** Which account the worker will use, and why Velox picked it. */
function AccountReasonLine({ request }: { request: SpawnRequestTicket }) {
  const t = useT();
  const { account } = request;
  if (!account) return null;
  return (
    <div
      className={`text-[11px] leading-snug ${
        account.reason === "allExhausted"
          ? "text-[var(--velox-danger-text)]"
          : "text-[var(--velox-ink-muted)]"
      }`}
    >
      {t("spawn.inbox.account", {
        account: account.name,
        reason: t(accountReasonKey(account.reason)),
      })}
    </div>
  );
}

export const SpawnInbox = memo(function SpawnInbox({
  pendingRequests,
  offsetForTasks = false,
  onRespond,
  onRespondBatch,
}: SpawnInboxProps) {
  const t = useT();
  const groups = useMemo(
    () => groupPendingSpawnRequests(pendingRequests),
    [pendingRequests],
  );
  const [busyIds, setBusyIds] = useState<Record<string, "accept" | "reject">>({});
  const [groupErrors, setGroupErrors] = useState<Record<string, string>>({});
  const [pulsingKeys, setPulsingKeys] = useState<Record<string, boolean>>({});
  const seenIdsRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    const currentIds = new Set(pendingRequests.map((r) => r.requestId));

    setBusyIds((prev) => {
      let changed = false;
      const next: Record<string, "accept" | "reject"> = {};
      for (const [id, action] of Object.entries(prev)) {
        if (currentIds.has(id)) next[id] = action;
        else changed = true;
      }
      return changed ? next : prev;
    });

    const newlyArrivedGroups = new Set<string>();
    for (const req of pendingRequests) {
      if (!seenIdsRef.current.has(req.requestId)) {
        seenIdsRef.current.add(req.requestId);
        newlyArrivedGroups.add(req.fromSessionId || req.fromSessionTitle);
      }
    }
    if (newlyArrivedGroups.size === 0) return;

    setPulsingKeys((prev) => {
      const next = { ...prev };
      for (const k of newlyArrivedGroups) next[k] = true;
      return next;
    });

    const timer = window.setTimeout(() => {
      setPulsingKeys((prev) => {
        const next = { ...prev };
        for (const k of newlyArrivedGroups) delete next[k];
        return next;
      });
    }, 2400);

    return () => window.clearTimeout(timer);
  }, [pendingRequests]);

  if (groups.length === 0) return null;

  const visible = groups.slice(0, MAX_VISIBLE_GROUPS);
  const extraGroups = groups.length - visible.length;

  const formatSender = (group: SpawnRequestGroup) =>
    group.requesterLeaderTitle
      ? t("spawn.inbox.workerSender", {
          sender: group.leaderTitle,
          leader: group.requesterLeaderTitle,
        })
      : group.leaderTitle;

  const handleSingle = async (
    groupKey: string,
    requestId: string,
    accept: boolean,
  ) => {
    setBusyIds((prev) => ({ ...prev, [requestId]: accept ? "accept" : "reject" }));
    setGroupErrors((prev) => {
      if (!(groupKey in prev)) return prev;
      const next = { ...prev };
      delete next[groupKey];
      return next;
    });
    try {
      await onRespond(requestId, accept);
    } catch (err) {
      setGroupErrors((prev) => ({
        ...prev,
        [groupKey]: getErrorMessage(err, t("spawn.inbox.errRespond")),
      }));
    } finally {
      setBusyIds((prev) => {
        const next = { ...prev };
        delete next[requestId];
        return next;
      });
    }
  };

  const handleBatch = async (group: SpawnRequestGroup, accept: boolean) => {
    const groupKey = group.leaderSessionId || group.leaderTitle;
    const ids = group.requests.map((r) => r.requestId);
    const action = accept ? "accept" : "reject";
    setBusyIds((prev) => {
      const next = { ...prev };
      for (const id of ids) next[id] = action;
      return next;
    });
    setGroupErrors((prev) => {
      if (!(groupKey in prev)) return prev;
      const next = { ...prev };
      delete next[groupKey];
      return next;
    });
    try {
      await onRespondBatch(ids, accept);
    } catch (err) {
      setGroupErrors((prev) => ({
        ...prev,
        [groupKey]: getErrorMessage(err, t("spawn.inbox.errRespond")),
      }));
    } finally {
      setBusyIds((prev) => {
        const next = { ...prev };
        for (const id of ids) delete next[id];
        return next;
      });
    }
  };

  return (
    <div
      aria-live="polite"
      data-corner-notice
      className="fixed bottom-4 z-[var(--velox-z-toast)] flex flex-col gap-2.5 w-[392px] max-w-[calc(100vw-2rem)] pointer-events-none"
      style={{
        // == Lane T == stay left of a docked right panel (changes) and of the task inbox.
        right: `calc(var(--velox-right-dock, 0px) + ${offsetForTasks ? "396px" : "1rem"})`,
      }}
    >
      {extraGroups > 0 && (
        <div className="self-end pointer-events-auto px-2.5 py-1 rounded-full bg-[var(--velox-elevated)] border border-[var(--velox-border-strong)] text-[11px] font-mono tabular-nums text-[var(--velox-ink-secondary)] shadow-[var(--velox-shadow-toast)]">
          {t("spawn.inbox.moreGroups", { count: extraGroups })}
        </div>
      )}

      {visible.map((group) => {
        const groupKey = group.leaderSessionId || group.leaderTitle;
        const isPulsing = Boolean(pulsingKeys[groupKey]);
        const cardError = groupErrors[groupKey];
        const sender = formatSender(group);
        const isMulti = group.requests.length > 1;
        const groupBusy = group.requests.some((r) => busyIds[r.requestId] !== undefined);
        const single = group.requests[0];

        return (
          <div
            key={groupKey}
            className={`pointer-events-auto rounded-xl bg-[var(--velox-elevated)] border shadow-[var(--velox-shadow-popover)] p-3.5 space-y-2.5 animate-velox-pop-in transition-colors ${
              isPulsing
                ? "border-amber-500/50 velox-task-pulse"
                : "border-[var(--velox-border-strong)]"
            }`}
          >
            {/* Header */}
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0 flex items-start gap-1.5 text-[12.5px] font-medium leading-snug text-[var(--velox-ink)]">
                <span
                  className={`mt-[5px] w-2 h-2 rounded-full shrink-0 bg-[var(--velox-warning)] ${
                    isPulsing ? "velox-dot-pulse" : ""
                  }`}
                />
                {/* == Lane T: two lines so the verb ("wants to create...") is never cut == */}
                <span className="line-clamp-2 break-words">
                  {isMulti
                    ? t("spawn.inbox.groupHeader", {
                        sender,
                        count: group.requests.length,
                      })
                    : t("spawn.inbox.singleHeader", { sender })}
                </span>
              </div>
              <Badge tone="warning" size="xs">
                {t("spawn.inbox.badge")}
              </Badge>
            </div>

            {!isMulti && single ? (
              <>
                <div className="flex items-center gap-1.5 text-[11.5px] font-mono text-[var(--velox-accent-soft)] truncate">
                  <GitBranch className="w-3 h-3 shrink-0" />
                  <span className="truncate">
                    {t("spawn.inbox.branchMeta", {
                      agent: spawnAgentLabel(single),
                      branch: single.branch,
                    })}
                  </span>
                </div>
                <AccountReasonLine request={single} />
                <div className="max-h-[140px] overflow-y-auto rounded-lg bg-[var(--velox-canvas)] border border-[var(--velox-border-subtle)] px-3 py-2 font-mono text-[12px] leading-relaxed text-[var(--velox-ink)] whitespace-pre-wrap break-words select-text">
                  {truncateTaskPreview(single.task, 240)}
                </div>
              </>
            ) : (
              <div className="max-h-[220px] overflow-y-auto space-y-1.5">
                {group.requests.map((req) => {
                  const rowBusy = busyIds[req.requestId] !== undefined;
                  return (
                    <div
                      key={req.requestId}
                      className="rounded-lg bg-[var(--velox-canvas)] border border-[var(--velox-border-subtle)] px-2.5 py-2 flex items-start justify-between gap-2"
                    >
                      <div className="min-w-0 space-y-0.5">
                        <div className="flex items-center gap-1 text-[11px] font-mono text-[var(--velox-accent-soft)] truncate">
                          <GitBranch className="w-3 h-3 shrink-0" />
                          <span className="truncate">
                            {t("spawn.inbox.branchMeta", {
                              agent: spawnAgentLabel(req),
                              branch: req.branch,
                            })}
                          </span>
                        </div>
                        <AccountReasonLine request={req} />
                        <div className="text-[11.5px] font-mono text-[var(--velox-ink)] truncate">
                          {truncateTaskPreview(req.task, 84)}
                        </div>
                      </div>
                      <div className="shrink-0 flex items-center gap-1">
                        <IconButton
                          size="sm"
                          disabled={rowBusy}
                          onClick={() => void handleSingle(groupKey, req.requestId, false)}
                          label={t("spawn.inbox.reject")}
                        >
                          <X className="w-3.5 h-3.5" />
                        </IconButton>
                        <IconButton
                          size="sm"
                          disabled={rowBusy}
                          onClick={() => void handleSingle(groupKey, req.requestId, true)}
                          label={t("spawn.inbox.approve")}
                          className="text-[var(--velox-success-text)] hover:text-[var(--velox-success-text)] hover:bg-[var(--velox-success-bg)]"
                        >
                          {rowBusy ? (
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          ) : (
                            <Check className="w-3.5 h-3.5" />
                          )}
                        </IconButton>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            {cardError && (
              <div
                role="alert"
                className="px-2.5 py-1.5 rounded-md bg-rose-500/10 border border-rose-500/25 text-[11.5px] text-[var(--velox-danger-text)] whitespace-pre-wrap"
              >
                {cardError}
              </div>
            )}

            {/* Actions */}
            <div className="flex items-center justify-end gap-2 pt-0.5">
              {!isMulti && single ? (
                <>
                  <button
                    type="button"
                    disabled={groupBusy}
                    onClick={() => void handleSingle(groupKey, single.requestId, false)}
                    className="h-8 px-3 rounded-lg bg-[var(--velox-surface)] hover:bg-[var(--velox-hover)] disabled:opacity-50 disabled:cursor-not-allowed border border-[var(--velox-border)] text-[12px] font-medium text-[var(--velox-ink-secondary)] hover:text-[var(--velox-ink)] inline-flex items-center gap-1.5 transition-colors cursor-pointer"
                  >
                    {busyIds[single.requestId] === "reject" ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <X className="w-3.5 h-3.5" />
                    )}
                    <span>{t("spawn.inbox.reject")}</span>
                  </button>
                  <button
                    type="button"
                    disabled={groupBusy}
                    onClick={() => void handleSingle(groupKey, single.requestId, true)}
                    className="h-8 px-3.5 rounded-lg bg-[var(--velox-accent)] hover:brightness-110 disabled:opacity-50 disabled:cursor-not-allowed text-[var(--velox-accent-fg)] text-[12px] font-semibold inline-flex items-center gap-1.5 transition-colors cursor-pointer"
                  >
                    {busyIds[single.requestId] === "accept" ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Check className="w-3.5 h-3.5" />
                    )}
                    <span>{t("spawn.inbox.approve")}</span>
                  </button>
                </>
              ) : (
                <>
                  <button
                    type="button"
                    disabled={groupBusy}
                    onClick={() => void handleBatch(group, false)}
                    className="h-8 px-3 rounded-lg bg-[var(--velox-surface)] hover:bg-[var(--velox-hover)] disabled:opacity-50 disabled:cursor-not-allowed border border-[var(--velox-border)] text-[12px] font-medium text-[var(--velox-ink-secondary)] hover:text-[var(--velox-ink)] inline-flex items-center gap-1.5 transition-colors cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                    <span>{t("spawn.inbox.rejectAll")}</span>
                  </button>
                  <button
                    type="button"
                    disabled={groupBusy}
                    onClick={() => void handleBatch(group, true)}
                    className="h-8 px-3.5 rounded-lg bg-[var(--velox-accent)] hover:brightness-110 disabled:opacity-50 disabled:cursor-not-allowed text-[var(--velox-accent-fg)] text-[12px] font-semibold inline-flex items-center gap-1.5 transition-colors cursor-pointer"
                  >
                    {groupBusy ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Check className="w-3.5 h-3.5" />
                    )}
                    <span>
                      {t("spawn.inbox.approveAll", { count: group.requests.length })}
                    </span>
                  </button>
                </>
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
});
