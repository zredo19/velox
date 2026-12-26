import { useMemo } from "react";
import { Check, ExternalLink } from "lucide-react";
import { useT } from "../../i18n";
import { AGENT_INSTALL_URLS, sortOnboardingPresets } from "../../lib/onboardingState";
import type { AgentPreset } from "../../types/ipc";
import { AgentIcon } from "../icons/AgentIcons";
import { Badge } from "../ui";
import { InstallAgentButton } from "./InstallAgentButton";

export interface AgentsStepProps {
  presets: AgentPreset[];
  preferredPresetId: string | null;
  onSelectPreferred: (presetId: string) => void;
}

export function AgentsStep({
  presets,
  preferredPresetId,
  onSelectPreferred,
}: AgentsStepProps) {
  const t = useT();

  const sorted = useMemo(() => sortOnboardingPresets(presets), [presets]);
  const installedCount = useMemo(
    () => sorted.filter((p) => p.installed).length,
    [sorted],
  );
  const selectedPreset = sorted.find((p) => p.id === preferredPresetId) ?? null;

  return (
    <div className="space-y-4 animate-velox-fade-in">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0 flex-1">
          <h3 className="text-[length:var(--velox-text-lg)] font-semibold text-[var(--velox-ink)]">
            {t("onboarding.agents.title")}
          </h3>
          <p className="mt-0.5 text-[length:var(--velox-text-sm)] text-[var(--velox-ink-muted)] leading-snug">
            {t("onboarding.agents.subtitle")}
          </p>
        </div>
        <Badge tone={installedCount > 0 ? "success" : "neutral"} size="sm">
          {t("onboarding.agents.summary", { installed: installedCount, total: sorted.length })}
        </Badge>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
        {sorted.map((preset) => {
          const isSelected = preset.id === preferredPresetId;
          const installUrl = AGENT_INSTALL_URLS[preset.kind];

          return (
            <div
              key={preset.id}
              style={{
                borderColor: isSelected ? preset.accentColor : "var(--velox-border)",
                boxShadow: isSelected
                  ? `0 0 0 1px color-mix(in srgb, ${preset.accentColor} 38%, transparent)`
                  : undefined,
              }}
              className={`relative rounded-[var(--velox-radius-lg)] border p-3 transition-all duration-[var(--velox-dur-fast)] flex items-start gap-3 ${
                isSelected
                  ? "bg-[var(--velox-active)]"
                  : preset.installed
                    ? "bg-[var(--velox-canvas)]/75 hover:bg-[var(--velox-elevated)] hover:border-[var(--velox-border-strong)]"
                    : "bg-[var(--velox-canvas)]/45 border-[var(--velox-border-subtle)]"
              }`}
            >
              <button
                type="button"
                disabled={!preset.installed}
                onClick={() => onSelectPreferred(preset.id)}
                aria-pressed={isSelected}
                className="flex-1 min-w-0 flex items-start gap-2.5 text-left cursor-pointer disabled:cursor-default"
              >
                <div className="mt-0.5 w-8 h-8 rounded-[var(--velox-radius-md)] bg-[var(--velox-surface)] border border-[var(--velox-border)] flex items-center justify-center shrink-0">
                  <AgentIcon kind={preset.kind} className="w-4 h-4" active={preset.installed} />
                </div>

                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5 flex-wrap">
                    <span className="text-[length:var(--velox-text-md)] font-semibold text-[var(--velox-ink)] truncate">
                      {preset.label}
                    </span>
                    {preset.profile && (
                      <Badge
                        tone={preset.profile === "trabajo" ? "profileWork" : "profileOther"}
                        size="xs"
                      >
                        {preset.profile}
                      </Badge>
                    )}
                    {preset.installed ? (
                      <Badge tone={isSelected ? "accent" : "success"} size="xs">
                        {isSelected
                          ? t("onboarding.agents.preferred")
                          : t("onboarding.agents.installed")}
                      </Badge>
                    ) : (
                      <Badge tone="neutral" size="xs">
                        {t("onboarding.agents.missing")}
                      </Badge>
                    )}
                  </div>
                  <p
                    title={preset.description}
                    className="mt-1 text-[11.5px] leading-snug text-[var(--velox-ink-muted)] line-clamp-2"
                  >
                    {preset.description}
                  </p>
                </div>
              </button>

              {isSelected && preset.installed && (
                <span
                  className="shrink-0 w-5 h-5 rounded-full flex items-center justify-center"
                  style={{ backgroundColor: preset.accentColor, color: "#080B12" }}
                >
                  <Check className="w-3 h-3 stroke-[3]" />
                </span>
              )}

              {!preset.installed && installUrl && (
                <div className="shrink-0 flex flex-col items-stretch gap-1.5 [&>*]:justify-center">
                  <InstallAgentButton kind={preset.kind} />
                  <a
                    href={installUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="h-7 px-2 rounded-[var(--velox-radius-sm)] border border-[var(--velox-border-strong)] bg-[var(--velox-elevated)] hover:bg-[var(--velox-hover)] text-[length:var(--velox-text-xs)] font-medium text-[var(--velox-accent-text,var(--velox-accent-soft))] inline-flex items-center gap-1 transition-colors"
                  >
                    <span>{t("onboarding.agents.howToInstall")}</span>
                    <ExternalLink className="w-3 h-3" />
                  </a>
                </div>
              )}
            </div>
          );
        })}
      </div>

      {selectedPreset && selectedPreset.installed && (
        <div className="px-3.5 py-2.5 rounded-[var(--velox-radius-md)] bg-[var(--velox-canvas)]/70 border border-[var(--velox-border-subtle)] flex items-center gap-2 text-[length:var(--velox-text-sm)] text-[var(--velox-ink-secondary)]">
          <AgentIcon kind={selectedPreset.kind} className="w-4 h-4 shrink-0" active />
          <span>{t("onboarding.agents.selectedHint", { agent: selectedPreset.label })}</span>
        </div>
      )}
    </div>
  );
}
