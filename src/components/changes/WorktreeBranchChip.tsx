import { memo } from "react";
import { GitBranch } from "lucide-react";
import { useT } from "../../i18n";
import { formatBranchChipLabel } from "../../lib/gitReview";
// == Lane T ==
import { compactBranchLabel } from "../../lib/sidebarRowLayout";
import type { WorktreeInfo } from "../../types/ipc";

export interface WorktreeBranchChipProps {
  worktree: WorktreeInfo;
  /** Sidebar row variant: short label, shrinks before the subtitle disappears. */
  compact?: boolean;
}

export const WorktreeBranchChip = memo(function WorktreeBranchChip({
  worktree,
  compact,
}: WorktreeBranchChipProps) {
  const t = useT();
  const label = compact ? compactBranchLabel(worktree.branch) : formatBranchChipLabel(worktree.branch);

  return (
    <span
      title={t("worktree.chip.tooltip", {
        branch: worktree.branch,
        base: worktree.baseBranch,
      })}
      className={`inline-flex items-center gap-1 h-4 px-1.5 rounded-[4px] bg-[var(--velox-accent)]/12 border border-[var(--velox-accent)]/28 text-[10px] font-mono leading-none text-[var(--velox-accent-soft)] ${
        compact ? "min-w-0 max-w-[55%] shrink" : "max-w-[130px] shrink-0"
      }`}
    >
      <GitBranch className="w-2.5 h-2.5 shrink-0 opacity-85" />
      <span className="truncate">{label}</span>
    </span>
  );
});
