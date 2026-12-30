// == Lane S == "Always awake" controls for a sidebar session: the hover toggle, the persistent
// indicator shown while pinned, and the context-menu entry. State lives on the session record
// (`keepAwake`); toggling goes through `setKeepAwake`, which updates `useSessions` directly.
import { memo } from "react";
import { Check, Coffee } from "lucide-react";
import type { SessionRecord } from "../../types/ipc";
import { useT } from "../../i18n";
import { setKeepAwake } from "../../lib/keepAwake";
import { isKeepAwake } from "../../lib/keepAwakeModel";
import { IconButton } from "../ui";

interface KeepAwakeProps {
  session: Pick<SessionRecord, "id" | "keepAwake">;
}

/** Toggle shown in the row's hover actions. */
export const KeepAwakeButton = memo(function KeepAwakeButton({ session }: KeepAwakeProps) {
  const t = useT();
  const on = isKeepAwake(session);
  return (
    <IconButton
      size="sm"
      tone={on ? "accent" : "default"}
      label={on ? t("keepAwake.button.disable") : t("keepAwake.button.enable")}
      aria-pressed={on}
      className={on ? "bg-[var(--velox-accent)]/15" : ""}
      onClick={(e) => {
        e.stopPropagation();
        void setKeepAwake(session.id, !on);
      }}
    >
      <Coffee className="w-3 h-3" />
    </IconButton>
  );
});

/** Always-visible mark while the session is pinned. */
export const KeepAwakeIndicator = memo(function KeepAwakeIndicator({ session }: KeepAwakeProps) {
  const t = useT();
  if (!isKeepAwake(session)) return null;
  return (
    <span
      role="img"
      aria-label={t("keepAwake.indicator")}
      title={t("keepAwake.indicator")}
      className="shrink-0 text-[var(--velox-accent-soft)]"
    >
      <Coffee className="w-3 h-3" />
    </span>
  );
});

/** Checkable entry for the session's right-click menu. */
export function KeepAwakeMenuItem({
  session,
  onDone,
}: KeepAwakeProps & { onDone: () => void }) {
  const t = useT();
  const on = isKeepAwake(session);
  return (
    <button
      type="button"
      role="menuitemcheckbox"
      aria-checked={on}
      title={on ? t("keepAwake.button.disable") : t("keepAwake.button.enable")}
      onClick={() => {
        onDone();
        void setKeepAwake(session.id, !on);
      }}
      className="w-full px-3 py-1.5 text-left text-[12px] text-[var(--velox-ink)] hover:bg-[var(--velox-hover)] flex items-center gap-2 transition-colors cursor-pointer"
    >
      <Coffee
        className={`w-3.5 h-3.5 ${on ? "text-[var(--velox-accent-soft)]" : "text-[var(--velox-ink-muted)]"}`}
      />
      <span className="flex-1">{t("keepAwake.menu")}</span>
      {on && <Check className="w-3.5 h-3.5 text-[var(--velox-accent-soft)]" />}
    </button>
  );
}
