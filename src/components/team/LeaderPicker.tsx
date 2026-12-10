import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Check, CheckCheck, Crown, Lock, X } from "lucide-react";
import type { SessionRecord, WorkspaceConfig } from "../../types/ipc";
import {
  getDisabledVassalReason,
  type DisabledVassalReason,
  type SessionHierarchy,
} from "../../lib/sessionHierarchy";
import { findMatchingWorkspace } from "../../lib/workspaces";
import { useT } from "../../i18n";
import { AgentIcon } from "../icons/AgentIcons";

export interface LeaderPickerProps {
  leaderId: string;
  anchor: { x: number; y: number };
  sessions: SessionRecord[];
  workspaces: WorkspaceConfig[];
  hierarchy: SessionHierarchy;
  onApply: (leaderId: string, desiredIds: string[]) => Promise<boolean>;
  onClose: () => void;
}

interface CandidateRow {
  session: SessionRecord;
  workspaceName: string | null;
  disabledReason: DisabledVassalReason | null;
}

function sortAwakeFirst(list: SessionRecord[]): SessionRecord[] {
  const awake: SessionRecord[] = [];
  const sleeping: SessionRecord[] = [];
  const exited: SessionRecord[] = [];
  for (const s of list) {
    if (s.status === "sleeping") sleeping.push(s);
    else if (s.status === "exited") exited.push(s);
    else awake.push(s);
  }
  return [...awake, ...sleeping, ...exited];
}

export function LeaderPicker({
  leaderId,
  anchor,
  sessions,
  workspaces,
  hierarchy,
  onApply,
  onClose,
}: LeaderPickerProps) {
  const t = useT();
  const titleId = useId();
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const doneButtonRef = useRef<HTMLButtonElement | null>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  const [saving, setSaving] = useState(false);

  const leader = useMemo(
    () => sessions.find((s) => s.id === leaderId) ?? null,
    [sessions, leaderId],
  );

  const titleById = useMemo(() => {
    const map = new Map<string, string>();
    for (const s of sessions) map.set(s.id, s.title);
    return map;
  }, [sessions]);

  // Draft checked vassal IDs, initialized from the current effective vassals of `leaderId`.
  const [selected, setSelected] = useState<Set<string>>(
    () => new Set(hierarchy.vassalsOf.get(leaderId) ?? []),
  );

  // Re-initialize draft if the user opens the picker on a different leader while already open.
  useEffect(() => {
    setSelected(new Set(hierarchy.vassalsOf.get(leaderId) ?? []));
    setSaving(false);
    // Only reset when the target leader itself changes, never mid-edit on background traffic.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [leaderId]);

  const { leaderWorkspace, sameGroup, otherGroup, selectableSameIds } = useMemo(() => {
    const leaderWs = leader ? findMatchingWorkspace(leader.cwd, workspaces) : null;
    const hasWs = workspaces.length > 0;
    const sameRaw: SessionRecord[] = [];
    const otherRaw: SessionRecord[] = [];

    for (const s of sessions) {
      if (s.id === leaderId) continue;
      if (!hasWs) {
        sameRaw.push(s);
        continue;
      }
      const ws = findMatchingWorkspace(s.cwd, workspaces);
      if ((leaderWs && ws?.id === leaderWs.id) || (!leaderWs && !ws)) {
        sameRaw.push(s);
      } else {
        otherRaw.push(s);
      }
    }

    const toRow = (s: SessionRecord): CandidateRow => ({
      session: s,
      workspaceName: hasWs ? (findMatchingWorkspace(s.cwd, workspaces)?.name ?? null) : null,
      disabledReason: getDisabledVassalReason(hierarchy, leaderId, s.id),
    });

    const same = sortAwakeFirst(sameRaw).map(toRow);
    const other = sortAwakeFirst(otherRaw).map(toRow);
    const selectableSame = same
      .filter((r) => r.disabledReason === null)
      .map((r) => r.session.id);

    return {
      leaderWorkspace: leaderWs,
      sameGroup: same,
      otherGroup: other,
      selectableSameIds: selectableSame,
    };
  }, [leader, leaderId, sessions, workspaces, hierarchy]);

  // Clamp the popover inside the viewport (preferring right of anchor, flipping left if tight).
  useLayoutEffect(() => {
    const el = popoverRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const margin = 10;
    const gap = 8;

    let left = anchor.x + gap;
    if (left + rect.width + margin > window.innerWidth) {
      const flipped = anchor.x - rect.width - gap;
      left = flipped >= margin ? flipped : window.innerWidth - rect.width - margin;
    }
    left = Math.max(margin, left);

    const top = Math.max(
      margin,
      Math.min(anchor.y - 16, window.innerHeight - rect.height - margin),
    );
    setPos({ left, top });
  }, [anchor.x, anchor.y, sameGroup.length, otherGroup.length]);

  useEffect(() => {
    if (!leader) onClose();
  }, [leader, onClose]);

  useEffect(() => {
    popoverRef.current?.focus();
  }, [leaderId]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        if (!saving) onClose();
      }
    };
    const onPointerDown = (e: PointerEvent) => {
      if (saving) return;
      if (popoverRef.current?.contains(e.target as Node)) return;
      onClose();
    };
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("pointerdown", onPointerDown, true);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("pointerdown", onPointerDown, true);
    };
  }, [onClose, saving]);

  if (!leader) return null;

  const allSameSelected =
    selectableSameIds.length > 0 && selectableSameIds.every((id) => selected.has(id));

  const toggleId = (id: string) => {
    if (saving) return;
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleAllWorkspace = () => {
    if (saving || selectableSameIds.length === 0) return;
    setSelected((prev) => {
      const next = new Set(prev);
      if (allSameSelected) {
        for (const id of selectableSameIds) next.delete(id);
      } else {
        for (const id of selectableSameIds) next.add(id);
      }
      return next;
    });
  };

  const handleConfirm = async () => {
    if (saving) return;
    setSaving(true);
    await onApply(leaderId, [...selected]);
    onClose();
  };

  const sameSectionLabel =
    workspaces.length === 0
      ? t("team.picker.sectionSessions")
      : leaderWorkspace
        ? t("team.picker.sectionWorkspace", { workspace: leaderWorkspace.name })
        : t("team.picker.sectionSameGroup");

  const allToggleLabel =
    workspaces.length > 0 && leaderWorkspace
      ? t("team.picker.allWorkspace")
      : t("team.picker.allSessions");

  const renderRow = (row: CandidateRow, showWorkspaceTag: boolean) => {
    const { session, workspaceName, disabledReason } = row;
    const isDisabled = disabledReason !== null;
    const isChecked = !isDisabled && selected.has(session.id);
    const isSleeping = session.status === "sleeping";
    const isExited = session.status === "exited";
    const isAsleep = isSleeping || isExited;
    const effectiveKind = session.activeAgent ?? session.agentKind;

    const existingLink = hierarchy.leaderOf.get(session.id) ?? null;
    const otherLeaderTitle =
      existingLink && existingLink.leaderId !== leaderId
        ? (titleById.get(existingLink.leaderId) ?? existingLink.leaderId.slice(0, 8))
        : null;

    let hintText: string | null = null;
    let hintTone: "muted" | "warn" | "disabled" = "muted";
    if (disabledReason === "direct-leader") {
      hintText = t("team.picker.disabledDirectLeader");
      hintTone = "disabled";
    } else if (disabledReason === "ancestor") {
      hintText = t("team.picker.disabledAncestor");
      hintTone = "disabled";
    } else if (otherLeaderTitle) {
      hintText = isChecked
        ? t("team.picker.reassigningFrom", { leader: otherLeaderTitle })
        : t("team.picker.reportsTo", { leader: otherLeaderTitle });
      hintTone = isChecked ? "warn" : "muted";
    } else if (existingLink?.leaderId === leaderId && existingLink.source === "inferred") {
      hintText = t("team.hierarchy.detectedFromMessages");
      hintTone = "muted";
    }

    return (
      <label
        key={session.id}
        className={`flex items-center gap-2.5 px-2.5 py-1.5 rounded-lg border transition-colors has-[:focus-visible]:ring-1 has-[:focus-visible]:ring-[var(--velox-accent)] ${
          isDisabled
            ? "opacity-50 border-transparent cursor-not-allowed"
            : isChecked
              ? "bg-[var(--velox-accent)]/12 border-[var(--velox-accent)]/35 cursor-pointer"
              : "border-transparent hover:bg-[var(--velox-hover)] cursor-pointer"
        }`}
      >
        <input
          type="checkbox"
          checked={isChecked}
          disabled={isDisabled || saving}
          onChange={() => toggleId(session.id)}
          className="sr-only"
        />
        <span
          aria-hidden="true"
          className={`w-4 h-4 rounded-[4px] flex items-center justify-center shrink-0 border transition-colors ${
            isDisabled
              ? "border-[var(--velox-border)] bg-[var(--velox-tint-subtle)] text-[var(--velox-ink-faint)]"
              : isChecked
                ? "bg-[var(--velox-accent)] border-[var(--velox-accent)] text-[var(--velox-accent-fg)]"
                : "border-[var(--velox-border-strong)] bg-[var(--velox-canvas)]/70"
          }`}
        >
          {isDisabled ? (
            <Lock className="w-2.5 h-2.5" />
          ) : isChecked ? (
            <Check className="w-3 h-3 stroke-[2.5]" />
          ) : null}
        </span>

        <span className={`shrink-0 ${isAsleep ? "opacity-55" : ""}`}>
          <AgentIcon kind={effectiveKind} className="w-4 h-4" active={!isAsleep} />
        </span>

        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-1.5 min-w-0">
            <span
              className={`truncate text-[12.5px] font-medium ${
                isAsleep ? "text-[var(--velox-ink-soft)]" : "text-[var(--velox-ink)]"
              }`}
            >
              {session.title}
            </span>
            {showWorkspaceTag && (
              <span className="shrink-0 max-w-[92px] truncate px-1.5 py-[1px] rounded text-[10px] font-medium bg-[var(--velox-tint)] text-[var(--velox-ink-muted)]">
                {workspaceName ?? t("sidebar.other")}
              </span>
            )}
            {isAsleep && (
              <span className="shrink-0 px-1 py-[0.5px] rounded text-[9.5px] font-medium bg-[var(--velox-tint)] text-[var(--velox-ink-faint)]">
                {isSleeping ? t("team.picker.statusSleeping") : t("team.picker.statusExited")}
              </span>
            )}
          </div>
          {hintText && (
            <div
              className={`truncate text-[10.5px] leading-tight mt-0.5 ${
                hintTone === "warn"
                  ? "text-[var(--velox-warning-text)]"
                  : hintTone === "disabled"
                    ? "text-[var(--velox-ink-faint)] italic"
                    : "text-[var(--velox-ink-muted)]"
              }`}
            >
              {hintText}
            </div>
          )}
        </div>
      </label>
    );
  };

  return createPortal(
    <div
      ref={popoverRef}
      role="dialog"
      aria-modal="false"
      aria-labelledby={titleId}
      tabIndex={-1}
      style={{
        left: pos?.left ?? anchor.x,
        top: pos?.top ?? anchor.y,
        visibility: pos ? "visible" : "hidden",
      }}
      className="fixed z-50 w-[332px] max-w-[calc(100vw-20px)] max-h-[min(470px,calc(100vh-20px))] flex flex-col rounded-2xl bg-[var(--velox-modal-bg)] border border-[var(--velox-border-strong)] shadow-[var(--velox-shadow-popover)] text-[var(--velox-ink)] outline-none animate-velox-pop-in"
    >
      {/* Header */}
      <div className="flex items-start gap-2.5 px-3.5 pt-3.5 pb-2.5 border-b border-[var(--velox-border-subtle)]">
        <span className="w-7 h-7 rounded-lg flex items-center justify-center shrink-0 bg-[var(--velox-warning-text)]/15 border border-[var(--velox-warning-text)]/30 text-[var(--velox-warning-text)]">
          <Crown className="w-3.5 h-3.5" />
        </span>
        <div className="flex-1 min-w-0">
          <h2 id={titleId} className="text-[13px] font-semibold text-[var(--velox-ink)] truncate">
            {t("team.picker.title", { title: leader.title })}
          </h2>
          <p className="text-[11px] text-[var(--velox-ink-muted)] mt-0.5">
            {t("team.picker.subtitle")}
          </p>
        </div>
        <button
          type="button"
          onClick={onClose}
          disabled={saving}
          aria-label={t("team.picker.closeAria")}
          className="h-6 w-6 flex items-center justify-center rounded-md text-[var(--velox-ink-muted)] hover:text-[var(--velox-ink)] hover:bg-[var(--velox-hover)] transition-colors cursor-pointer shrink-0"
        >
          <X className="w-3.5 h-3.5" />
        </button>
      </div>

      {/* Checklist body */}
      <div className="flex-1 min-h-0 overflow-y-auto px-2 py-2 space-y-2.5">
        {sameGroup.length === 0 && otherGroup.length === 0 ? (
          <div className="px-3 py-6 text-center text-[12px] text-[var(--velox-ink-muted)]">
            {t("team.picker.empty")}
          </div>
        ) : (
          <>
            {sameGroup.length > 0 && (
              <div className="space-y-1">
                <div className="px-2 py-0.5 flex items-center justify-between">
                  <span className="text-[10px] font-semibold uppercase tracking-wider text-[var(--velox-ink-muted)] truncate">
                    {sameSectionLabel}
                  </span>
                  <span className="text-[10px] font-mono tabular-nums text-[var(--velox-ink-faint)]">
                    {sameGroup.length}
                  </span>
                </div>
                <div className="space-y-0.5">
                  {sameGroup.map((row) => renderRow(row, false))}
                </div>
              </div>
            )}

            {otherGroup.length > 0 && (
              <div
                className={
                  sameGroup.length > 0
                    ? "pt-2 border-t border-[var(--velox-border-subtle)] space-y-1"
                    : "space-y-1"
                }
              >
                <div className="px-2 py-0.5 flex items-center justify-between">
                  <span className="text-[10px] font-semibold uppercase tracking-wider text-[var(--velox-ink-muted)]">
                    {t("team.picker.sectionOtherWorkspaces")}
                  </span>
                  <span className="text-[10px] font-mono tabular-nums text-[var(--velox-ink-faint)]">
                    {otherGroup.length}
                  </span>
                </div>
                <div className="space-y-0.5">
                  {otherGroup.map((row) => renderRow(row, true))}
                </div>
              </div>
            )}
          </>
        )}
      </div>

      {/* Footer actions */}
      <div className="px-3 py-2.5 border-t border-[var(--velox-border-subtle)] flex items-center justify-between gap-2">
        {selectableSameIds.length > 0 ? (
          <button
            type="button"
            disabled={saving}
            onClick={toggleAllWorkspace}
            className={`h-7 px-2 rounded-lg inline-flex items-center gap-1.5 text-[11.5px] font-medium border transition-colors cursor-pointer ${
              allSameSelected
                ? "bg-[var(--velox-accent)]/15 border-[var(--velox-accent)]/35 text-[var(--velox-accent-soft)]"
                : "bg-transparent border-[var(--velox-border)] text-[var(--velox-ink-secondary)] hover:text-[var(--velox-ink)] hover:bg-[var(--velox-hover)]"
            }`}
          >
            <CheckCheck className="w-3.5 h-3.5 shrink-0" />
            <span className="truncate">{allToggleLabel}</span>
          </button>
        ) : (
          <span />
        )}

        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            disabled={saving}
            onClick={onClose}
            className="h-7 px-2.5 rounded-lg text-[11.5px] font-medium text-[var(--velox-ink-secondary)] hover:text-[var(--velox-ink)] hover:bg-[var(--velox-hover)] transition-colors cursor-pointer"
          >
            {t("common.cancel")}
          </button>
          <button
            ref={doneButtonRef}
            type="button"
            disabled={saving}
            onClick={() => void handleConfirm()}
            className="h-7 px-3 rounded-lg text-[11.5px] font-semibold bg-[var(--velox-accent)] hover:brightness-110 active:scale-[0.98] text-[var(--velox-accent-fg)] transition-all cursor-pointer disabled:opacity-60"
          >
            {saving
              ? t("team.picker.saving")
              : t("team.picker.done", { count: selected.size })}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
