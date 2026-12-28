/* Pure helpers for the compact sidebar session row (lane T, round 5).
 * The session name owns the row: everything else is one short mark. */

/** One visible character for the profile mark ("trabajo" → "T", "ñandú" → "Ñ"). */
export function profileInitial(profile: string): string {
  const first = Array.from(profile.trim())[0];
  return first ? first.toLocaleUpperCase() : "?";
}

export type ProfileTone = "work" | "other";

export function profileTone(profile: string): ProfileTone {
  return profile.trim().toLowerCase() === "trabajo" || profile.trim().toLowerCase() === "work"
    ? "work"
    : "other";
}
