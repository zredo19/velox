import { lazy, memo, Suspense, useCallback, useEffect, useRef, useState } from "react";
import {
  OPEN_ONBOARDING_EVENT,
  isOnboardingCompleted,
  isOnboardingForcedByQuery,
  markOnboardingCompleted,
  shouldAutoOpenOnboarding,
  shouldSilentlyCompleteForExistingUser,
} from "../../lib/onboardingState";
import { useAgentInstall } from "../../lib/useAgentInstall";
import type { ColorMode, ThemePreference } from "../../themes/types";
import type { AgentPreset } from "../../types/ipc";

const OnboardingModal = lazy(() =>
  import("./OnboardingModal").then((m) => ({ default: m.OnboardingModal })),
);

export interface OnboardingHostProps {
  loading: boolean;
  sessionCount: number;
  presets: AgentPreset[];
  themePreference: ThemePreference;
  colorMode: ColorMode;
  animatedBackgrounds: boolean;
  onSelectTheme: (pref: ThemePreference) => void;
  onChangeColorMode: (mode: ColorMode) => void;
  onToggleAnimated: () => void;
  onLaunchPreset: (presetId: string) => void;
}

/**
 * Self-contained onboarding host mounted once in App.tsx (Lane V2):
 * - Opens automatically ONLY on a clean first run (no sessions + not completed) or `?onboarding=1`.
 * - Silently marks returning users with existing sessions completed so they are never interrupted.
 * - Listens to `velox:open-onboarding` so Command Palette can reopen the welcome guide anytime.
 */
export const OnboardingHost = memo(function OnboardingHost({
  loading,
  sessionCount,
  presets,
  themePreference,
  colorMode,
  animatedBackgrounds,
  onSelectTheme,
  onChangeColorMode,
  onToggleAnimated,
  onLaunchPreset,
}: OnboardingHostProps) {
  const [open, setOpen] = useState(false);
  const evaluatedRef = useRef(false);

  useEffect(() => {
    const onOpen = () => setOpen(true);
    window.addEventListener(OPEN_ONBOARDING_EVENT, onOpen);
    return () => window.removeEventListener(OPEN_ONBOARDING_EVENT, onOpen);
  }, []);

  useEffect(() => {
    if (evaluatedRef.current) return;
    const forcedByQuery = isOnboardingForcedByQuery();
    if (!forcedByQuery && loading) return;

    evaluatedRef.current = true;
    const completed = isOnboardingCompleted();
    const state = { loading, sessionCount, completed, forcedByQuery };

    if (shouldSilentlyCompleteForExistingUser(state)) {
      markOnboardingCompleted();
      return;
    }

    if (shouldAutoOpenOnboarding(state)) {
      setOpen(true);
    }
  }, [loading, sessionCount]);

  // An installer runs in a visible terminal: step aside so the user can follow it.
  const { startedCount } = useAgentInstall();
  useEffect(() => {
    if (startedCount > 0) setOpen(false);
  }, [startedCount]);

  const handleClose = useCallback(() => setOpen(false), []);

  if (!open) return null;

  return (
    <Suspense fallback={null}>
      <OnboardingModal
        open={open}
        sessionCount={sessionCount}
        presets={presets}
        themePreference={themePreference}
        colorMode={colorMode}
        animatedBackgrounds={animatedBackgrounds}
        onSelectTheme={onSelectTheme}
        onChangeColorMode={onChangeColorMode}
        onToggleAnimated={onToggleAnimated}
        onLaunchPreset={onLaunchPreset}
        onClose={handleClose}
      />
    </Suspense>
  );
});
