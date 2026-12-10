import { memo } from "react";
import { CornerDownRight, Crown } from "lucide-react";
import type { LeaderSource } from "../../types/ipc";
import { useT } from "../../i18n";

/**
 * Hairline tree connector gutter for nested vassal rows (CSS lines, no ASCII characters).
 * Spans the vertical row gap (`-top-1 -bottom-1`) so sibling branches connect cleanly.
 */
export const TreeGutter = memo(function TreeGutter({
  depth,
  ancestorLines,
  isLastChild,
  leaderTitle,
  leaderSource,
}: {
  depth: number;
  ancestorLines: readonly boolean[];
  isLastChild: boolean;
  leaderTitle: string | null;
  leaderSource: LeaderSource | null;
}) {
  const t = useT();
  if (depth <= 0) return null;

  const tooltip = leaderTitle
    ? leaderSource === "inferred"
      ? t("team.hierarchy.reportsToInferred", { leader: leaderTitle })
      : t("team.hierarchy.reportsTo", { leader: leaderTitle })
    : undefined;
  const lineTone =
    leaderSource === "inferred"
      ? "border-[var(--velox-border)]"
      : "border-[var(--velox-border-strong)]";

  return (
    <div
      aria-hidden="true"
      title={tooltip}
      className="flex items-stretch self-stretch shrink-0 select-none"
    >
      {ancestorLines.map((hasMore, idx) => (
        <span key={idx} className="relative w-3.5 shrink-0">
          {hasMore && (
            <span
              className={`absolute left-[6px] -top-1 -bottom-1 border-l ${lineTone}`}
            />
          )}
        </span>
      ))}
      <span className="relative w-3.5 shrink-0">
        {isLastChild ? (
          <span
            className={`absolute left-[6px] -top-1 h-[calc(50%+4px)] w-[8px] border-l border-b rounded-bl-[5px] ${lineTone}`}
          />
        ) : (
          <>
            <span
              className={`absolute left-[6px] -top-1 -bottom-1 border-l ${lineTone}`}
            />
            <span
              className={`absolute left-[6px] top-1/2 w-[8px] border-b ${lineTone}`}
            />
          </>
        )}
      </span>
    </div>
  );
});

/**
 * Discreet crown + vassal count pill always visible on leader rows.
 * Clicking it also opens the vassal picker anchored to the badge.
 */
export const LeaderBadge = memo(function LeaderBadge({
  vassalCount,
  onClick,
}: {
  vassalCount: number;
  onClick?: (anchor: { x: number; y: number }) => void;
}) {
  const t = useT();
  if (vassalCount <= 0) return null;

  const countLabel =
    vassalCount === 1
      ? t("team.badge.vassalOne")
      : t("team.badge.vassalsMany", { count: vassalCount });
  const tooltip = onClick
    ? t("team.badge.leaderTooltip", { count: countLabel })
    : countLabel;

  return (
    <button
      type="button"
      onClick={(e) => {
        e.stopPropagation();
        const rect = e.currentTarget.getBoundingClientRect();
        onClick?.({ x: rect.right, y: rect.top });
      }}
      title={tooltip}
      aria-label={tooltip}
      className="shrink-0 inline-flex items-center gap-0.5 px-1.5 py-[0.5px] rounded-full text-[9.5px] font-semibold tabular-nums bg-[var(--velox-warning-text)]/15 text-[var(--velox-warning-text)] border border-[var(--velox-warning-text)]/30 hover:bg-[var(--velox-warning-text)]/24 transition-colors cursor-pointer"
    >
      <Crown className="w-2.5 h-2.5 shrink-0" />
      <span>{vassalCount}</span>
    </button>
  );
});

/**
 * Subtle chip shown on vassal rows whose leader lives in a different sidebar group.
 */
export const CrossGroupLeaderChip = memo(function CrossGroupLeaderChip({
  leaderTitle,
  leaderSource,
}: {
  leaderTitle: string;
  leaderSource: LeaderSource | null;
}) {
  const t = useT();
  const tooltip =
    leaderSource === "inferred"
      ? t("team.hierarchy.reportsToInferred", { leader: leaderTitle })
      : t("team.hierarchy.reportsTo", { leader: leaderTitle });

  return (
    <span
      title={tooltip}
      className="shrink-0 max-w-[96px] inline-flex items-center gap-0.5 px-1 py-[0.5px] rounded text-[9.5px] font-medium bg-[var(--velox-tint)] text-[var(--velox-ink-soft)] border border-[var(--velox-border-subtle)]"
    >
      <CornerDownRight className="w-2.5 h-2.5 shrink-0 text-[var(--velox-ink-muted)]" />
      <span className="truncate">{leaderTitle}</span>
    </span>
  );
});

/**
 * Crown action button shown on hover of every session row to open the vassal picker.
 */
export const LeaderHoverButton = memo(function LeaderHoverButton({
  isLeader,
  onOpen,
}: {
  isLeader: boolean;
  onOpen: (anchor: { x: number; y: number }) => void;
}) {
  const t = useT();
  const label = t("team.action.chooseVassals");

  return (
    <button
      type="button"
      onClick={(e) => {
        e.stopPropagation();
        const rect = e.currentTarget.getBoundingClientRect();
        onOpen({ x: rect.right, y: rect.top });
      }}
      title={label}
      aria-label={label}
      className={`h-6 w-6 flex items-center justify-center rounded active:scale-90 transition-all cursor-pointer ${
        isLeader
          ? "text-[var(--velox-warning-text)] hover:bg-[var(--velox-warning-text)]/18"
          : "text-[var(--velox-ink-secondary)] hover:text-[var(--velox-warning-text)] hover:bg-[var(--velox-tint-strong)]"
      }`}
    >
      <Crown className="w-3 h-3" />
    </button>
  );
});
