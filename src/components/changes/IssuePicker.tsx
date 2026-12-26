import { useEffect, useRef, useState } from "react";
import { CircleDot, X } from "lucide-react";
import { useT } from "../../i18n";
import type { MessageKey } from "../../i18n/en";
import { getErrorMessage } from "../../lib/errors";
import { filterIssues } from "../../lib/githubPrompts";
import { veloxApi } from "../../lib/tauri";
import type { GhIssueDetail, GhIssueList, GhState } from "../../types/github";

const STATE_MESSAGE: Partial<Record<GhState, MessageKey>> = {
  ghMissing: "github.state.ghMissing",
  notAuthenticated: "github.state.notAuthenticated",
  notGithub: "github.state.notGithub",
};

export interface IssuePickerProps {
  repoRoot: string;
  selected: GhIssueDetail | null;
  onSelect: (issue: GhIssueDetail | null) => void;
  /** True while the chosen issue is loading, so nothing launches without it. */
  onPending: (pending: boolean) => void;
}

export function IssuePicker({ repoRoot, selected, onSelect, onPending }: IssuePickerProps) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [mine, setMine] = useState(false);
  const [query, setQuery] = useState("");
  const [list, setList] = useState<GhIssueList | null>(null);
  const [picking, setPicking] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  // A detail that arrives after the folder changed must not be applied.
  const aliveRef = useRef(true);
  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setList(null);
    setError(null);
    void veloxApi
      .ghIssueList(repoRoot, mine)
      .then((next) => {
        if (!cancelled) setList(next);
      })
      .catch((err) => {
        if (!cancelled) setList({ state: "error", message: getErrorMessage(err, ""), issues: [] });
      });
    return () => {
      cancelled = true;
    };
  }, [open, mine, repoRoot]);

  const pick = async (number: number) => {
    setPicking(number);
    setError(null);
    onPending(true);
    try {
      const detail = await veloxApi.ghIssueDetail(repoRoot, number);
      if (!aliveRef.current) return;
      onSelect(detail);
      setOpen(false);
    } catch (err) {
      setError(getErrorMessage(err, t("github.issues.failed")));
    } finally {
      setPicking(null);
      onPending(false);
    }
  };

  if (selected) {
    return (
      <div className="flex items-center gap-2 rounded-lg border border-[var(--velox-border)] bg-[var(--velox-elevated)] px-2.5 py-1.5 text-[12px]">
        <CircleDot className="w-3.5 h-3.5 shrink-0 text-[var(--velox-success-text)]" />
        <span className="min-w-0 flex-1 truncate text-[var(--velox-ink)]" title={selected.title}>
          #{selected.number} {selected.title}
        </span>
        <button
          type="button"
          onClick={() => onSelect(null)}
          title={t("github.issues.clear")}
          aria-label={t("github.issues.clear")}
          className="shrink-0 text-[var(--velox-ink-soft)] hover:text-[var(--velox-ink)] cursor-pointer"
        >
          <X className="w-3.5 h-3.5" />
        </button>
      </div>
    );
  }

  const shown = list?.state === "ok" ? filterIssues(list.issues, query) : [];
  const stateKey = list ? STATE_MESSAGE[list.state] : undefined;
  const message = !list
    ? t("github.issues.loading")
    : stateKey
      ? t(stateKey)
      : list.state !== "ok"
        ? list.message || t("github.issues.failed")
        : list.issues.length === 0
          ? t(mine ? "github.issues.noneMine" : "github.issues.none")
          : shown.length === 0
            ? t("github.issues.noMatch")
            : null;

  return (
    <div className="space-y-2">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className="h-7 px-2.5 rounded-lg bg-[var(--velox-elevated)] hover:bg-[var(--velox-hover)] border border-[var(--velox-border)] text-[11.5px] font-medium text-[var(--velox-ink)] inline-flex items-center gap-1.5 cursor-pointer"
      >
        <CircleDot className="w-3.5 h-3.5 text-[var(--velox-success-text)]" />
        {t("github.issues.button")}
      </button>

      {open && (
        <div className="space-y-1.5">
          <div className="flex items-center gap-2">
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={t("github.issues.search")}
              aria-label={t("github.issues.search")}
              data-velox-no-launch
              className="min-w-0 flex-1 h-8 px-2.5 rounded-lg bg-[var(--velox-canvas)] border border-[var(--velox-border)] focus:border-[var(--velox-accent)]/60 text-[12px] text-[var(--velox-ink)] placeholder:text-[var(--velox-ink-muted)] outline-none"
            />
            <label className="shrink-0 inline-flex items-center gap-1.5 text-[11.5px] text-[var(--velox-ink-secondary)] cursor-pointer">
              <input type="checkbox" checked={mine} onChange={(e) => setMine(e.target.checked)} />
              {t("github.issues.mine")}
            </label>
          </div>

          {message ? (
            <p role="status" className="px-1 py-1 text-[11.5px] text-[var(--velox-ink-muted)] break-words">
              {message}
            </p>
          ) : (
            <ul className="max-h-40 overflow-y-auto rounded-lg border border-[var(--velox-border-subtle)] p-1 space-y-0.5">
              {shown.map((issue) => (
                <li key={issue.number}>
                  <button
                    type="button"
                    disabled={picking !== null}
                    onClick={() => void pick(issue.number)}
                    className="w-full flex items-center gap-2 rounded-md px-2 py-1 text-left text-[12px] text-[var(--velox-ink-secondary)] hover:bg-[var(--velox-hover)] hover:text-[var(--velox-ink)] cursor-pointer disabled:opacity-50"
                  >
                    <span className="shrink-0 font-mono text-[11px] text-[var(--velox-ink-muted)]">
                      #{issue.number}
                    </span>
                    <span className="min-w-0 flex-1 truncate" title={issue.title}>
                      {issue.title}
                    </span>
                    {issue.labels.slice(0, 3).map((label) => (
                      <span
                        key={label}
                        className="shrink-0 max-w-[90px] truncate rounded border border-[var(--velox-border)] px-1 text-[10px] text-[var(--velox-ink-muted)]"
                      >
                        {label}
                      </span>
                    ))}
                  </button>
                </li>
              ))}
            </ul>
          )}
          {error && (
            <p role="alert" className="text-[11.5px] text-[var(--velox-danger-text)] break-words">
              {error}
            </p>
          )}
        </div>
      )}
    </div>
  );
}
