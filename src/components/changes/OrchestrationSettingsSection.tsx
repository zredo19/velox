import { GitBranch } from "lucide-react";
import { useT } from "../../i18n";
import type { OrchestrationConfig } from "../../types/ipc";

export const DEFAULT_ORCHESTRATION_CONFIG: OrchestrationConfig = {
  maxSpawned: 6,
  autoApproveSpawn: false,
};

export interface OrchestrationSettingsSectionProps {
  value?: OrchestrationConfig;
  onChange: (next: OrchestrationConfig) => void;
}

export function OrchestrationSettingsSection({
  value,
  onChange,
}: OrchestrationSettingsSectionProps) {
  const t = useT();
  const current: OrchestrationConfig = {
    ...DEFAULT_ORCHESTRATION_CONFIG,
    ...value,
  };

  return (
    <section className="space-y-3 pt-4 border-t border-[var(--velox-border-subtle)]">
      <div className="flex items-center gap-2 text-[11px] font-semibold uppercase tracking-wider text-[var(--velox-ink-muted)]">
        <GitBranch className="w-3.5 h-3.5 text-[var(--velox-accent-soft)]" />
        <span>{t("settings.orchestration.title")}</span>
      </div>

      <div className="rounded-xl border border-[var(--velox-border)] bg-[var(--velox-canvas)]/55 p-3.5 space-y-3">
        <label className="flex items-start justify-between gap-3 cursor-pointer select-none">
          <div className="min-w-0">
            <div className="text-[12.5px] font-medium text-[var(--velox-ink)]">
              {t("settings.orchestration.autoApprove")}
            </div>
            <p className="text-[11.5px] text-[var(--velox-ink-muted)] mt-0.5 leading-snug">
              {t("settings.orchestration.autoApproveHint")}
            </p>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={current.autoApproveSpawn}
            onClick={() =>
              onChange({
                ...current,
                autoApproveSpawn: !current.autoApproveSpawn,
              })
            }
            className={`mt-0.5 relative inline-flex h-5 w-9 shrink-0 items-center rounded-full border transition-colors cursor-pointer ${
              current.autoApproveSpawn
                ? "bg-[var(--velox-accent)] border-[var(--velox-accent)]"
                : "bg-[var(--velox-elevated)] border-[var(--velox-border-strong)]"
            }`}
          >
            <span
              className={`inline-block h-3.5 w-3.5 rounded-full bg-white shadow transition-transform ${
                current.autoApproveSpawn ? "translate-x-4.5" : "translate-x-0.5"
              }`}
            />
          </button>
        </label>

        <div className="flex items-center justify-between gap-3 pt-2 border-t border-[var(--velox-border-subtle)]">
          <label
            htmlFor="velox-max-spawned"
            className="text-[12px] text-[var(--velox-ink-secondary)]"
          >
            {t("settings.orchestration.maxSpawned")}
          </label>
          <input
            id="velox-max-spawned"
            type="number"
            min={1}
            max={20}
            value={current.maxSpawned}
            onChange={(e) => {
              const parsed = Math.max(1, Math.min(20, Number(e.target.value) || 6));
              onChange({ ...current, maxSpawned: parsed });
            }}
            className="w-18 h-7 px-2 rounded-md bg-[var(--velox-canvas)] border border-[var(--velox-border)] text-[12px] font-mono text-right text-[var(--velox-ink)] outline-none focus:border-[var(--velox-accent)]/60"
          />
        </div>
      </div>
    </section>
  );
}
