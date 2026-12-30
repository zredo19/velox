import { useCallback, useEffect, useMemo, useState } from "react";
import { ArrowLeft, ArrowRight, Sparkles } from "lucide-react";
import { useT } from "../../i18n";
import { openConnectorsPanel } from "../../lib/connectors";
import {
  ONBOARDING_STEPS,
  loadPreferredAgentId,
  markOnboardingCompleted,
  nextOnboardingStep,
  pickPreferredAgentPreset,
  prevOnboardingStep,
  savePreferredAgentId,
} from "../../lib/onboardingState";
import { useAgentInstall } from "../../lib/useAgentInstall";
import type { ColorMode, ThemePreference } from "../../themes/types";
import type { AgentPreset } from "../../types/ipc";
import { VeloxLogo } from "../icons/AgentIcons";
import { ModalShell } from "../ui";
import { AgentsStep } from "./AgentsStep";
import { ConnectorsStep } from "./ConnectorsStep";
import { ThemeStep } from "./ThemeStep";
import { WelcomeStep } from "./WelcomeStep";

export interface OnboardingModalProps {
  open: boolean;
  sessionCount: number;
  presets: AgentPreset[];
  themePreference: ThemePreference;
  colorMode: ColorMode;
  animatedBackgrounds: boolean;
  onSelectTheme: (pref: ThemePreference) => void;
  onChangeColorMode: (mode: ColorMode) => void;
  onToggleAnimated: () => void;
  onLaunchPreset: (presetId: string) => void;
  onClose: () => void;
  onCompleted?: () => void;
}

export function OnboardingModal({
  open,
  sessionCount,
  presets,
  themePreference,
  colorMode,
  animatedBackgrounds,
  onSelectTheme,
  onChangeColorMode,
  onToggleAnimated,
  onLaunchPreset,
  onClose,
  onCompleted,
}: OnboardingModalProps) {
  const t = useT();
  const [step, setStep] = useState(0);
  const [openHubOnFinish, setOpenHubOnFinish] = useState(false);
  const [preferredPresetId, setPreferredPresetId] = useState<string | null>(() => {
    const saved = loadPreferredAgentId();
    return pickPreferredAgentPreset(presets, saved)?.id ?? null;
  });

  // Reset to step 0 when reopened from Command Palette.
  useEffect(() => {
    if (!open) return;
    setStep(0);
    setOpenHubOnFinish(false);
  }, [open]);

  // Agents can appear while the guide is open (an installer finished): keep the step.
  useEffect(() => {
    if (!open) return;
    const saved = loadPreferredAgentId();
    setPreferredPresetId((prev) => {
      if (prev && presets.some((p) => p.id === prev && p.installed)) return prev;
      return pickPreferredAgentPreset(presets, saved)?.id ?? null;
    });
  }, [open, presets]);

  const preferredPreset = useMemo(
    () => presets.find((p) => p.id === preferredPresetId) ?? null,
    [presets, preferredPresetId],
  );

  const handleSelectPreferred = useCallback((presetId: string) => {
    setPreferredPresetId(presetId);
    savePreferredAgentId(presetId);
  }, []);

  const handleSkip = useCallback(() => {
    markOnboardingCompleted();
    onClose();
    onCompleted?.();
  }, [onClose, onCompleted]);

  const handleFinish = useCallback(() => {
    markOnboardingCompleted();
    if (preferredPreset?.id) {
      savePreferredAgentId(preferredPreset.id);
    }
    onClose();
    onCompleted?.();
    if (sessionCount === 0 && preferredPreset?.installed) {
      onLaunchPreset(preferredPreset.id);
    }
    if (openHubOnFinish) {
      // Open Connectors Hub right after the onboarding dialog unmounts cleanly.
      window.setTimeout(() => openConnectorsPanel(), 60);
    }
  }, [onClose, onCompleted, onLaunchPreset, openHubOnFinish, preferredPreset, sessionCount]);

  // The install confirmation opens on top of the guide and gets the keyboard meanwhile.
  const covered = useAgentInstall().asking !== null;
  const isLastStep = step === ONBOARDING_STEPS.length - 1;
  const stepId = ONBOARDING_STEPS[step];

  // Subtle keyboard navigation: Alt+Left/Right steps back/forward; Enter on dialog root advances.
  useEffect(() => {
    if (!open || covered) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.altKey && e.key === "ArrowRight") {
        e.preventDefault();
        setStep((s) => nextOnboardingStep(s));
      } else if (e.altKey && e.key === "ArrowLeft") {
        e.preventDefault();
        setStep((s) => prevOnboardingStep(s));
      } else if (
        e.key === "Enter" &&
        !e.shiftKey &&
        !e.ctrlKey &&
        !e.altKey &&
        !(e.target instanceof HTMLButtonElement) &&
        !(e.target instanceof HTMLAnchorElement) &&
        !(e.target instanceof HTMLInputElement)
      ) {
        e.preventDefault();
        if (isLastStep) handleFinish();
        else setStep((s) => nextOnboardingStep(s));
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, covered, isLastStep, handleFinish]);

  const finishLabel =
    sessionCount === 0 && preferredPreset?.installed
      ? t("onboarding.finishAndLaunch", { agent: preferredPreset.label })
      : t("onboarding.finish");

  return (
    <ModalShell
      open={open}
      onClose={handleSkip}
      closeOnEscape={!covered}
      title={t(`onboarding.step.${stepId}`)}
      subtitle={t("onboarding.stepCounter", {
        current: step + 1,
        total: ONBOARDING_STEPS.length,
      })}
      icon={<VeloxLogo className="w-4 h-4" />}
      width="lg"
      className="max-w-[680px] velox-chrome-transition"
      titleId="velox-onboarding-title"
      headerActions={
        <div className="flex items-center gap-3">
          {/* Interactive 4-step progress pills */}
          <nav
            aria-label={t("onboarding.stepCounter", {
              current: step + 1,
              total: ONBOARDING_STEPS.length,
            })}
            className="hidden sm:flex items-center gap-1.5"
          >
            {ONBOARDING_STEPS.map((id, idx) => {
              const current = idx === step;
              const done = idx < step;
              return (
                <button
                  key={id}
                  type="button"
                  onClick={() => setStep(idx)}
                  aria-current={current ? "step" : undefined}
                  aria-label={`${idx + 1}. ${t(`onboarding.step.${id}`)}`}
                  title={t(`onboarding.step.${id}`)}
                  className={`h-2 rounded-full transition-all duration-[var(--velox-dur-base)] cursor-pointer ${
                    current
                      ? "w-7 bg-[var(--velox-accent)]"
                      : done
                        ? "w-2.5 bg-[var(--velox-accent)]/55 hover:bg-[var(--velox-accent)]/80"
                        : "w-2.5 bg-[var(--velox-border-strong)] hover:bg-[var(--velox-ink-muted)]"
                  }`}
                />
              );
            })}
          </nav>

          <button
            type="button"
            onClick={handleSkip}
            className="h-7 px-2.5 rounded-[var(--velox-radius-sm)] text-[length:var(--velox-text-xs)] font-medium text-[var(--velox-ink-muted)] hover:text-[var(--velox-ink)] hover:bg-[var(--velox-hover)] transition-colors cursor-pointer"
          >
            {t("onboarding.skip")}
          </button>
        </div>
      }
      footer={
        <div className="w-full flex items-center justify-between gap-3">
          <div>
            {step > 0 && (
              <button
                type="button"
                onClick={() => setStep((s) => prevOnboardingStep(s))}
                className="h-9 px-3.5 rounded-[var(--velox-radius-md)] text-[length:var(--velox-text-sm)] font-medium text-[var(--velox-ink-secondary)] hover:text-[var(--velox-ink)] hover:bg-[var(--velox-hover)] inline-flex items-center gap-1.5 transition-colors cursor-pointer"
              >
                <ArrowLeft className="w-3.5 h-3.5" />
                <span>{t("onboarding.back")}</span>
              </button>
            )}
          </div>

          <div className="flex items-center gap-2">
            {isLastStep ? (
              <button
                type="button"
                onClick={handleFinish}
                className="h-9 px-4 rounded-[var(--velox-radius-md)] bg-[var(--velox-accent)] hover:brightness-110 active:scale-[0.985] text-[var(--velox-accent-fg)] text-[length:var(--velox-text-sm)] font-semibold inline-flex items-center gap-1.5 transition-all cursor-pointer"
              >
                <Sparkles className="w-3.5 h-3.5" />
                <span>{finishLabel}</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={() => setStep((s) => nextOnboardingStep(s))}
                className="h-9 px-4 rounded-[var(--velox-radius-md)] bg-[var(--velox-accent)] hover:brightness-110 active:scale-[0.985] text-[var(--velox-accent-fg)] text-[length:var(--velox-text-sm)] font-semibold inline-flex items-center gap-1.5 transition-all cursor-pointer"
              >
                <span>{step === 0 ? t("onboarding.start") : t("onboarding.next")}</span>
                <ArrowRight className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        </div>
      }
    >
      {stepId === "welcome" && <WelcomeStep />}
      {stepId === "theme" && (
        <ThemeStep
          selected={themePreference}
          colorMode={colorMode}
          animatedBackgrounds={animatedBackgrounds}
          onSelectTheme={onSelectTheme}
          onChangeColorMode={onChangeColorMode}
          onToggleAnimated={onToggleAnimated}
        />
      )}
      {stepId === "agents" && (
        <AgentsStep
          presets={presets}
          preferredPresetId={preferredPresetId}
          onSelectPreferred={handleSelectPreferred}
        />
      )}
      {stepId === "connectors" && (
        <ConnectorsStep
          openHubOnFinish={openHubOnFinish}
          onToggleOpenHub={setOpenHubOnFinish}
        />
      )}
    </ModalShell>
  );
}
