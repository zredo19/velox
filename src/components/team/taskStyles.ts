import type { SessionStatus, TaskState } from "../../types/ipc";
import { t } from "../../i18n";

export function getTaskStateBadge(state: TaskState): {
  label: string;
  className: string;
} {
  switch (state) {
    case "pending":
      return {
        label: t("tasks.state.pending"),
        className: "bg-amber-500/15 text-[var(--velox-warning-text)] border-amber-500/28",
      };
    case "accepted":
      return {
        label: t("tasks.state.accepted"),
        className: "bg-sky-500/15 text-[var(--velox-info-text)] border-sky-500/28",
      };
    case "delivered":
      return {
        label: t("tasks.state.delivered"),
        className: "bg-emerald-500/15 text-[var(--velox-success-text)] border-emerald-500/28",
      };
    case "rejected":
      return {
        label: t("tasks.state.rejected"),
        className: "bg-rose-500/15 text-[var(--velox-danger-text)] border-rose-500/28",
      };
    case "failed":
      return {
        label: t("tasks.state.failed"),
        className: "bg-rose-500/15 text-[var(--velox-danger-text)] border-rose-500/28",
      };
    case "expired":
      return {
        label: t("tasks.state.expired"),
        className: "bg-slate-500/15 text-[var(--velox-ink-secondary)] border-slate-500/28",
      };
  }
}

export function formatTaskTime(iso: string): string {
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return "";
  const d = new Date(ms);
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  return `${hh}:${mm}`;
}

export function getSessionStatusDotClass(status: SessionStatus): string {
  switch (status) {
    case "starting":
    case "running":
      return "bg-emerald-400";
    case "idle":
      return "bg-[#98A2B8]";
    case "blocked":
      return "bg-[#F43F5E]";
    case "sleeping":
    case "exited":
      return "bg-[#52607A]";
  }
}
