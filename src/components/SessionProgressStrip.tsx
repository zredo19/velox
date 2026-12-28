import { memo, type ReactNode } from "react";
import { useSessionProgress } from "../hooks/useSessionProgress";
import { useT } from "../i18n";
import type { SessionRecord } from "../types/ipc";

function Item({
  label,
  value,
  tone = "accent",
  detail,
  title,
}: {
  label: string;
  value: string;
  tone?: "accent" | "success" | "danger";
  detail?: string | null;
  title?: string;
}) {
  const color = {
    accent: "text-[var(--velox-accent-soft)]",
    success: "text-[var(--velox-success-text)]",
    danger: "text-[var(--velox-danger-text)]",
  }[tone];
  return (
    <span className="inline-flex items-baseline gap-1.5 min-w-0" title={title}>
      <span className="shrink-0 max-w-[24ch] truncate">{label}</span>
      <span className={`shrink-0 tabular-nums ${color}`}>{value}</span>
      {detail && <span className="truncate text-[var(--velox-ink-muted)]">{detail}</span>}
    </span>
  );
}

/** One line under the terminal with what is running: tests, CI and the agent's tasks. */
export const SessionProgressStrip = memo(function SessionProgressStrip({
  session,
  visible,
}: {
  session: SessionRecord;
  visible: boolean;
}) {
  const t = useT();
  const awake = session.status !== "sleeping" && session.status !== "exited";
  const { tests, ci, tasks } = useSessionProgress(session.id, visible && awake);

  const items: ReactNode[] = [];
  if (tests) {
    const approx = tests.estimated ? "~" : "";
    items.push(
      <Item
        key="tests"
        label={t("progress.tests")}
        value={tests.total === null ? String(tests.done) : `${tests.done}/${approx}${tests.total}`}
        tone={tests.failed > 0 ? "danger" : tests.finished ? "success" : "accent"}
        detail={tests.failed > 0 ? t("progress.failed", { count: tests.failed }) : null}
        title={tests.estimated ? t("progress.tests.estimated") : undefined}
      />,
    );
  }
  ci.forEach((run, i) => {
    const running = run.outcome === "running";
    items.push(
      <Item
        key={`ci-${i}`}
        label={run.name}
        value={
          !running
            ? t(run.outcome === "passed" ? "progress.ci.passed" : "progress.ci.failed")
            : run.percent !== null
              ? `~${run.percent}%`
              : t("progress.ci.minutes", { n: Math.floor(run.elapsedMs / 60_000) })
        }
        tone={running ? "accent" : run.outcome === "passed" ? "success" : "danger"}
        detail={running ? run.detail : null}
        title={running && run.percent !== null ? t("progress.ci.estimated") : undefined}
      />,
    );
  });
  if (tasks) {
    items.push(
      <Item
        key="tasks"
        label={tasks.label ?? t("progress.tasks")}
        value={`${tasks.done}/${tasks.total}`}
        tone={tasks.done >= tasks.total ? "success" : "accent"}
      />,
    );
  }
  if (!visible || items.length === 0) return null;

  return (
    <div
      role="group"
      aria-label={t("progress.aria")}
      className="relative z-10 shrink-0 h-6 px-3.5 flex items-center gap-2 overflow-hidden whitespace-nowrap border-t border-[var(--velox-border-subtle)] font-mono text-[11.5px] text-[var(--velox-ink-secondary)]"
    >
      {items.flatMap((item, i) =>
        i === 0
          ? [item]
          : [
              <span key={`dot-${i}`} aria-hidden className="text-[var(--velox-ink-muted)]">
                ·
              </span>,
              item,
            ],
      )}
    </div>
  );
});
