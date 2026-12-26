import { useEffect, useRef, useState } from "react";
import { GitBranch } from "lucide-react";
import { useT } from "../../i18n";
import { buildDefaultBranchName, isBranchNameValid } from "../../lib/gitReview";
import { buildIssueBranchName, formatIssuePrompt } from "../../lib/githubPrompts";
import { veloxApi } from "../../lib/tauri";
import { getFolderBasename } from "../../lib/workspaces";
import type { GhIssueDetail } from "../../types/github";
import type { GitRepoInfo } from "../../types/ipc";
import { IssuePicker } from "./IssuePicker";

export interface WorktreeLaunchConfig {
  enabled: boolean;
  repoRoot: string;
  branchName: string;
  baseBranch: string;
  valid: boolean;
  /** Typed into the new agent once it is ready (start from an issue). */
  firstPrompt?: string;
  promptSource?: string;
}

export interface WorktreeLauncherSectionProps {
  cwd: string;
  title: string;
  onChange: (config: WorktreeLaunchConfig | null) => void;
  onTitleSuggest: (title: string) => void;
}

export function WorktreeLauncherSection({
  cwd,
  title,
  onChange,
  onTitleSuggest,
}: WorktreeLauncherSectionProps) {
  const t = useT();
  const [repoInfo, setRepoInfo] = useState<GitRepoInfo | null>(null);
  const [enabled, setEnabled] = useState(false);
  const [branchName, setBranchName] = useState("");
  const [baseBranch, setBaseBranch] = useState("");
  const manualBranchEditRef = useRef(false);
  const [issue, setIssue] = useState<GhIssueDetail | null>(null);
  const [issuePending, setIssuePending] = useState(false);

  // An issue belongs to one repository: switching folders drops it and what it filled in.
  const issueRef = useRef<GhIssueDetail | null>(null);
  issueRef.current = issue;
  useEffect(() => {
    if (issueRef.current) {
      manualBranchEditRef.current = false;
      onTitleSuggest("");
    }
    setIssue(null);
    setIssuePending(false);
  }, [repoInfo?.repoRoot, onTitleSuggest]);

  const selectIssue = (next: GhIssueDetail | null) => {
    setIssue(next);
    if (next) {
      manualBranchEditRef.current = true;
      setBranchName(buildIssueBranchName(next.number, next.title));
      setEnabled(true);
      onTitleSuggest(next.title.slice(0, 60));
    } else {
      manualBranchEditRef.current = false;
      const fallback = getFolderBasename(cwd || "task") || "task";
      setBranchName(buildDefaultBranchName("", fallback));
      onTitleSuggest("");
    }
  };

  // Inspect whether the selected folder is a git repo (debounced, cancelled on change).
  useEffect(() => {
    const trimmed = cwd.trim();
    if (!trimmed) {
      setRepoInfo(null);
      setEnabled(false);
      return;
    }

    let cancelled = false;
    const timer = window.setTimeout(() => {
      void veloxApi
        .gitRepoInfo(trimmed)
        .then((info) => {
          if (cancelled) return;
          if (!info.isRepo) {
            setRepoInfo(null);
            setEnabled(false);
            return;
          }
          setRepoInfo(info);
          setBaseBranch((prev) =>
            prev && info.branches.includes(prev) ? prev : info.currentBranch || info.branches[0] || "main",
          );
        })
        .catch(() => {
          if (!cancelled) {
            setRepoInfo(null);
            setEnabled(false);
          }
        });
    }, 180);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [cwd]);

  // Keep prefilled `velox/<slug>` synced with title (or folder name) until the user edits it manually.
  useEffect(() => {
    if (manualBranchEditRef.current) return;
    const fallback = getFolderBasename(cwd || "task") || "task";
    setBranchName(buildDefaultBranchName(title, fallback));
  }, [title, cwd]);

  // Report current worktree launch configuration up to AgentLauncherModal.
  useEffect(() => {
    // A pending issue blocks launching even before the switch turns on.
    if (!repoInfo?.isRepo || (!enabled && !issuePending)) {
      onChange(null);
      return;
    }
    const trimmedBranch = branchName.trim();
    const resolvedBase = baseBranch || repoInfo.currentBranch || "main";
    onChange({
      enabled: true,
      repoRoot: repoInfo.repoRoot,
      branchName: trimmedBranch,
      baseBranch: resolvedBase,
      valid: !issuePending && isBranchNameValid(trimmedBranch) && Boolean(resolvedBase),
      ...(issue && {
        firstPrompt: formatIssuePrompt(issue, {
          intro: t("github.issues.prompt.intro"),
          warning: t("github.prompt.warning"),
          truncated: t("github.issues.prompt.truncated"),
          empty: t("github.issues.prompt.empty"),
        }),
        promptSource: `GitHub #${issue.number}`,
      }),
    });
  }, [repoInfo, enabled, branchName, baseBranch, onChange, issue, issuePending, t]);

  if (!repoInfo?.isRepo) return null;

  const branchValid = !enabled || isBranchNameValid(branchName);

  return (
    <div className="rounded-xl border border-[var(--velox-border)] bg-[var(--velox-canvas)]/65 p-3 space-y-2.5">
      <label className="flex items-start gap-2.5 cursor-pointer select-none">
        <button
          type="button"
          role="switch"
          aria-checked={enabled}
          onClick={() => {
            if (enabled && issue) selectIssue(null);
            setEnabled((v) => !v);
          }}
          className={`mt-0.5 relative inline-flex h-4.5 w-8 shrink-0 items-center rounded-full border transition-colors cursor-pointer ${
            enabled
              ? "bg-[var(--velox-accent)] border-[var(--velox-accent)]"
              : "bg-[var(--velox-elevated)] border-[var(--velox-border-strong)]"
          }`}
        >
          <span
            className={`inline-block h-3 w-3 rounded-full bg-white shadow transition-transform ${
              enabled ? "translate-x-4" : "translate-x-0.5"
            }`}
          />
        </button>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5 text-[12.5px] font-medium text-[var(--velox-ink)]">
            <GitBranch className="w-3.5 h-3.5 text-[var(--velox-accent-soft)] shrink-0" />
            <span>{t("launcher.worktree.toggle")}</span>
          </div>
          <p className="text-[11px] text-[var(--velox-ink-muted)] mt-0.5 leading-snug">
            {t("launcher.worktree.hint")}
          </p>
        </div>
      </label>

      <IssuePicker
        key={repoInfo.repoRoot}
        repoRoot={repoInfo.repoRoot}
        selected={issue}
        onSelect={selectIssue}
        onPending={setIssuePending}
      />

      {enabled && (
        <div className="grid grid-cols-1 sm:grid-cols-[1fr_150px] gap-2 pt-1 border-t border-[var(--velox-border-subtle)]">
          <div>
            <label className="block text-[11px] font-medium text-[var(--velox-ink-secondary)] mb-1">
              {t("launcher.worktree.branch")}
            </label>
            <input
              type="text"
              value={branchName}
              onChange={(e) => {
                manualBranchEditRef.current = true;
                setBranchName(e.target.value);
              }}
              placeholder={t("launcher.worktree.branchPlaceholder")}
              className={`w-full h-8 px-2.5 rounded-lg bg-[var(--velox-canvas)] border text-[12px] font-mono text-[var(--velox-ink)] placeholder:text-[var(--velox-ink-faint)] outline-none transition-colors ${
                branchValid
                  ? "border-[var(--velox-border)] focus:border-[var(--velox-accent)]/60"
                  : "border-rose-500/60 focus:border-rose-400"
              }`}
            />
            {!branchValid && (
              <p className="mt-1 text-[10.5px] text-[var(--velox-danger-text)]">
                {t("launcher.worktree.invalidBranch")}
              </p>
            )}
          </div>

          <div>
            <label className="block text-[11px] font-medium text-[var(--velox-ink-secondary)] mb-1">
              {t("launcher.worktree.base")}
            </label>
            <select
              value={baseBranch}
              onChange={(e) => setBaseBranch(e.target.value)}
              className="w-full h-8 px-2 rounded-lg bg-[var(--velox-canvas)] border border-[var(--velox-border)] focus:border-[var(--velox-accent)]/60 text-[12px] font-mono text-[var(--velox-ink)] outline-none cursor-pointer"
            >
              {(repoInfo.branches.length > 0
                ? repoInfo.branches
                : [repoInfo.currentBranch || "main"]
              ).map((branch) => (
                <option key={branch} value={branch}>
                  {branch}
                </option>
              ))}
            </select>
          </div>
        </div>
      )}
    </div>
  );
}
