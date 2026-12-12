import { memo } from "react";
import { GitBranch } from "lucide-react";
import { useT } from "../../i18n";
import { formatBranchChipLabel } from "../../lib/gitReview";
import type { WorktreeInfo } from "../../types/ipc";

export interface WorktreeBranchChipProps {
  worktree: WorktreeInfo;
}

export const WorktreeBranchChip = memo(function WorktreeBranchChip({
  worktree,
}: WorktreeBranchChipProps) {
  const t = useT();
  const label = formatBranchChipLabel(worktree.branch);

  return (
    <span
      title={t("worktree.chip.tooltip", {
        branch: worktree.branch,
        base: worktree.baseBranch,
      })}
      className="inline-flex items-center gap-1 max-w-[130px] px-1.5 py-0.2 rounded bg-[var(--velox-accent)]/12 border border-[var(--velox-accent)]/28 text-[10px] font-mono text-[var(--velox-accent-soft)] shrink-0"
    >
      <GitBranch className="w-2.5 h-2.5 shrink-0 opacity-85" />
      <span className="truncate">{label}</span>
    </span>
  );
});
