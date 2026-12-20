/**
 * OWNER: velox #4 (agy). Placeholder host so the shell compiles; replace with the
 * real OffscreenCanvas + worker host described in odd/hud-briefs/velox-4.md.
 */
import type { HudHeroProps } from "./types";

export default function HudHero({ className }: HudHeroProps) {
  return <div className={className} data-hud-hero="placeholder" />;
}
