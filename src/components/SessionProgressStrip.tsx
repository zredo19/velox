import { memo, type CSSProperties, type ReactNode } from "react";
import type { Terminal } from "@xterm/xterm";
import { useSessionProgress } from "../hooks/useSessionProgress";
import { useT } from "../i18n";
import { useFooterSpot } from "../lib/useFooterSpot";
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
    <span
      className={`inline-flex items-baseline gap-1.5 ${detail ? "min-w-0 overflow-hidden" : "shrink-0"}`}
      title={title}
    >
      <span className="shrink-0 max-w-[24ch] truncate">{label}</span>
      <span className={`shrink-0 tabular-nums ${color}`}>{value}</span>
      {detail && <span className="truncate text-[var(--velox-ink-muted)]">{detail}</span>}
    </span>
  );
}

/** What is running: tests, CI and the agent's tasks. */
function useProgressItems(session: SessionRecord, visible: boolean): ReactNode[] {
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
  if (!visible) return [];
  return items.flatMap((item, i) => (i === 0 ? [item] : [<Dot key={`dot-${i}`} />, item]));
}

function Dot() {
  return (
    <span aria-hidden className="shrink-0 text-[var(--velox-ink-muted)]">
      ·
    </span>
  );
}

/** Whether the progress goes inside the terminal, beside the agent's own status line. */
export function hasInlineProgress(session: SessionRecord): boolean {
  return (session.activeAgent ?? session.agentKind) === "claude";
}

/** One line under the terminal, for agents without a status line Velox knows. */
export const SessionProgressStrip = memo(function SessionProgressStrip({
  session,
  visible,
  fontSize,
}: {
  session: SessionRecord;
  visible: boolean;
  fontSize: number;
}) {
  const t = useT();
  const items = useProgressItems(session, visible);
  if (items.length === 0) return null;
  return (
    <div
      role="group"
      aria-label={t("progress.aria")}
      className="relative z-10 shrink-0 px-3.5 flex items-center gap-2 overflow-hidden whitespace-nowrap border-t border-[var(--velox-border-subtle)] font-mono text-[var(--velox-ink-secondary)]"
      style={{ fontSize, height: Math.round(fontSize * 1.9) }}
    >
      {items}
    </div>
  );
});

/** The same line written after the status line of the agent, as if it were part of it. */
export const InlineSessionProgress = memo(function InlineSessionProgress({
  session,
  visible,
  term,
  fontFamily,
  fontSize,
}: {
  session: SessionRecord;
  visible: boolean;
  term: Terminal;
  fontFamily: string;
  fontSize: number;
}) {
  const t = useT();
  const items = useProgressItems(session, visible);
  const spot = useFooterSpot(term, items.length > 0);
  if (items.length === 0 || !spot) return null;
  const style: CSSProperties = {
    fontFamily,
    fontSize,
    top: spot.top,
    height: spot.height,
    lineHeight: `${spot.height}px`,
    ...(spot.inline ? { left: spot.left, maxWidth: spot.width } : { right: 16, maxWidth: "70%" }),
  };
  return (
    <div
      role="group"
      aria-label={t("progress.aria")}
      className={`pointer-events-none absolute z-10 flex items-baseline gap-[1ch] overflow-hidden whitespace-nowrap text-[var(--velox-ink-secondary)] ${
        spot.inline ? "" : "px-2 rounded bg-[var(--velox-elevated)]"
      }`}
      style={style}
    >
      {spot.inline && <Dot />}
      {items}
    </div>
  );
});
