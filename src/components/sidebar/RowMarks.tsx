import { memo } from "react";
import { useT } from "../../i18n";
import { profileInitial, profileTone } from "../../lib/sidebarRowLayout";

/** The account as one coloured letter (full name in the tooltip). */
export const ProfileMark = memo(function ProfileMark({ profile }: { profile: string }) {
  const t = useT();
  const work = profileTone(profile) === "work";
  const label = t("sidebar.row.profileMark", { profile });
  return (
    <span
      title={label}
      aria-label={label}
      className="shrink-0 w-2.5 text-center text-[10px] font-semibold leading-none"
      style={{ color: work ? "var(--velox-profile-work)" : "var(--velox-profile-other)" }}
    >
      {profileInitial(profile)}
    </span>
  );
});
