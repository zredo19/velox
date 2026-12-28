import { memo } from "react";
import { useT } from "../../i18n";
import { profileInitial, profileTone } from "../../lib/sidebarRowLayout";

/** Profile as a 16px initial square (full name in the tooltip): keeps line 1 for the name. */
export const ProfileMark = memo(function ProfileMark({ profile }: { profile: string }) {
  const t = useT();
  const work = profileTone(profile) === "work";
  const label = t("sidebar.row.profileMark", { profile });
  return (
    <span
      title={label}
      aria-label={label}
      className="shrink-0 inline-flex h-4 w-4 items-center justify-center rounded-[5px] text-[9.5px] font-semibold leading-none ring-1 ring-inset ring-current/15"
      style={{
        color: work ? "var(--velox-profile-work)" : "var(--velox-profile-other)",
        backgroundColor: work ? "var(--velox-profile-work-bg)" : "var(--velox-profile-other-bg)",
      }}
    >
      {profileInitial(profile)}
    </span>
  );
});

/** "+N" for meta chips that did not fit; their text lives in the tooltip. */
export const OverflowMark = memo(function OverflowMark({ count, title }: { count: number; title: string }) {
  return (
    <span
      title={title}
      aria-label={title}
      className="shrink-0 inline-flex h-4 items-center px-1 rounded-[4px] text-[9.5px] font-semibold tabular-nums bg-[var(--velox-tint)] text-[var(--velox-ink-soft)] border border-[var(--velox-border-subtle)]"
    >
      +{count}
    </span>
  );
});
