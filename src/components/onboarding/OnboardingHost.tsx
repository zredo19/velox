import { lazy, memo, Suspense, useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import {
  OPEN_ONBOARDING_EVENT,
  isOnboardingCompleted,
  isOnboardingForcedByQuery,
  markOnboardingCompleted,
  shouldAutoOpenOnboarding,
  shouldSilentlyCompleteForExistingUser,
} from "../../lib/onboardingState";
import { isScrimOpen, subscribeScrim } from "../../lib/scrim";
import {
  OPEN_TOUR_EVENT,
  clearTourPendingAfterInstall,
  isTourCompleted,
  isTourPendingAfterInstall,
  markTourCompleted,
  markTourPendingAfterInstall,
  shouldStartTourAfterOnboarding,
} from "../../lib/tourState";
import { useAgentInstall } from "../../lib/useAgentInstall";
import type { ColorMode, ThemePreference } from "../../themes/types";
import type { AgentPreset } from "../../types/ipc";

const OnboardingModal = lazy(() =>
  import("./OnboardingModal").then((m) => ({ default: m.OnboardingModal })),
);
const TourOverlay = lazy(() =>
  import("./TourOverlay").then((m) => ({ default: m.TourOverlay })),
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
  const [tourOpen, setTourOpen] = useState(false);
  const [tourPending, setTourPending] = useState(false);
  const modalOpen = useSyncExternalStore(subscribeScrim, isScrimOpen);
  const { startedCount, jobs } = useAgentInstall();
  const evaluatedRef = useRef(false);
  const prevStartedCountRef = useRef(startedCount);
  const tourTimerRef = useRef<number | undefined>(undefined);

  useEffect(() => {
    const onOpen = () => setOpen(true);
    const onOpenTour = () => setTourPending(true);
    window.addEventListener(OPEN_ONBOARDING_EVENT, onOpen);
    window.addEventListener(OPEN_TOUR_EVENT, onOpenTour);
    return () => {
      window.removeEventListener(OPEN_ONBOARDING_EVENT, onOpen);
      window.removeEventListener(OPEN_TOUR_EVENT, onOpenTour);
      window.clearTimeout(tourTimerRef.current);
    };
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
      // If onboarding was interrupted by an agent install, resume the tour instead of skipping it.
      if (isTourPendingAfterInstall() && !isTourCompleted()) {
        clearTourPendingAfterInstall();
        setTourPending(true);
      } else {
        markTourCompleted();
      }
      return;
    }

    if (shouldAutoOpenOnboarding(state)) {
      setOpen(true);
    }
  }, [loading, sessionCount]);

  // An installer runs in a visible terminal: step aside so the user can follow it,
  // and remember to start the tour once the install ends or on next launch.
  useEffect(() => {
    if (startedCount <= prevStartedCountRef.current) return;
    prevStartedCountRef.current = startedCount;
    if (!open) return;
    if (!isTourCompleted()) {
      markTourPendingAfterInstall();
    }
    setOpen(false);
  }, [startedCount, open]);

  // Start the pending tour once the agent installer finishes. A very short install ends before it
  // counts as started, so that count matters here too.
  useEffect(() => {
    if (!isTourPendingAfterInstall()) return;
    const hasRunning = jobs.some((j) => j.phase === "running");
    const hasFinished = jobs.some((j) => j.phase === "installed" || j.phase === "failed");
    if (hasRunning || !hasFinished) return;
    clearTourPendingAfterInstall();
    if (!isTourCompleted()) {
      setTourPending(true);
    }
  }, [jobs, startedCount]);

  // Start a queued tour only when no modal/scrim is open.
  useEffect(() => {
    if (!tourPending || modalOpen || open) return;
    setTourPending(false);
    setTourOpen(true);
  }, [tourPending, modalOpen, open]);

  const handleClose = useCallback(() => setOpen(false), []);
  const handleCloseTour = useCallback(() => setTourOpen(false), []);
  const handleOnboardingCompleted = useCallback(() => {
    clearTourPendingAfterInstall();
    const startTour = shouldStartTourAfterOnboarding({
      tourCompleted: isTourCompleted(),
      forcedByQuery: isOnboardingForcedByQuery(),
      sessionCount,
    });
    if (!startTour) return;
    window.clearTimeout(tourTimerRef.current);
    tourTimerRef.current = window.setTimeout(() => setTourPending(true), 120);
  }, [sessionCount]);

  if (!open && !tourOpen) return null;

  return (
    <>
      {open && (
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
            onCompleted={handleOnboardingCompleted}
          />
        </Suspense>
      )}
      {tourOpen && (
        <Suspense fallback={null}>
          <TourOverlay open={tourOpen} paused={modalOpen || open} onClose={handleCloseTour} />
        </Suspense>
      )}
    </>
  );
});
