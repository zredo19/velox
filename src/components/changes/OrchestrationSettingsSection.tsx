import { GitBranch } from "lucide-react";
import { useT } from "../../i18n";
import type { OrchestrationConfig } from "../../types/ipc";

export const DEFAULT_ORCHESTRATION_CONFIG: OrchestrationConfig = {
  maxSpawned: 6,
  autoApproveSpawn: false,
  autoOrchestrate: false,
  maxWorkersPerTask: 3,
  relayTokens: 200_000,
  balanceAccounts: true,
};

function Toggle({ checked, label, onClick }: { checked: boolean; label: string; onClick: () => void }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      onClick={onClick}
      className={`mt-0.5 relative inline-flex h-5 w-9 shrink-0 items-center rounded-full border transition-colors cursor-pointer ${
        checked
          ? "bg-[var(--velox-accent)] border-[var(--velox-accent)]"
          : "bg-[var(--velox-elevated)] border-[var(--velox-border-strong)]"
      }`}
    >
      <span
        className={`inline-block h-3.5 w-3.5 rounded-full bg-white shadow transition-transform ${
          checked ? "translate-x-4.5" : "translate-x-0.5"
        }`}
      />
    </button>
  );
}

function NumberRow({
  id,
  label,
  value,
  min,
  max,
  step = 1,
  fallback,
  onChange,
}: {
  id: string;
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  fallback: number;
  onChange: (next: number) => void;
}) {
  return (
    <div className="flex items-center justify-between gap-3 pt-2 border-t border-[var(--velox-border-subtle)]">
      <label htmlFor={id} className="text-[12px] text-[var(--velox-ink-secondary)]">
        {label}
      </label>
      <input
        id={id}
        type="number"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(e) => {
          const parsed = e.target.value.trim() === "" ? fallback : Math.round(Number(e.target.value));
          onChange(Math.max(min, Math.min(max, Number.isFinite(parsed) ? parsed : fallback)));
        }}
        className="w-18 h-7 px-2 rounded-md bg-[var(--velox-canvas)] border border-[var(--velox-border)] text-[12px] font-mono text-right text-[var(--velox-ink)] outline-none focus:border-[var(--velox-accent)]/60"
      />
    </div>
  );
}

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
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="text-[12.5px] font-medium text-[var(--velox-ink)]">
              {t("settings.orchestration.auto")}
            </div>
            <p className="text-[11.5px] text-[var(--velox-ink-muted)] mt-0.5 leading-snug">
              {t("settings.orchestration.autoHint")}
            </p>
          </div>
          <Toggle
            checked={current.autoOrchestrate}
            label={t("settings.orchestration.auto")}
            onClick={() => onChange({ ...current, autoOrchestrate: !current.autoOrchestrate })}
          />
        </div>
        <NumberRow
          id="velox-max-workers-per-task"
          label={t("settings.orchestration.maxPerTask")}
          value={current.maxWorkersPerTask}
          min={1}
          max={20}
          fallback={3}
          onChange={(maxWorkersPerTask) => onChange({ ...current, maxWorkersPerTask })}
        />
        <NumberRow
          id="velox-relay-tokens"
          label={t("settings.orchestration.relayTokens")}
          value={Math.round(current.relayTokens / 1000)}
          min={0}
          max={2000}
          step={10}
          fallback={0}
          onChange={(thousands) => onChange({ ...current, relayTokens: thousands * 1000 })}
        />

        <div className="flex items-start justify-between gap-3 pt-3 border-t border-[var(--velox-border-subtle)]">
          <div className="min-w-0">
            <div className="text-[12.5px] font-medium text-[var(--velox-ink)]">
              {t("settings.orchestration.autoApprove")}
            </div>
            <p className="text-[11.5px] text-[var(--velox-ink-muted)] mt-0.5 leading-snug">
              {t("settings.orchestration.autoApproveHint")}
            </p>
          </div>
          <Toggle
            checked={current.autoApproveSpawn}
            label={t("settings.orchestration.autoApprove")}
            onClick={() => onChange({ ...current, autoApproveSpawn: !current.autoApproveSpawn })}
          />
        </div>
        <NumberRow
          id="velox-max-spawned"
          label={t("settings.orchestration.maxSpawned")}
          value={current.maxSpawned}
          min={1}
          max={20}
          fallback={6}
          onChange={(maxSpawned) => onChange({ ...current, maxSpawned })}
        />

        <div className="flex items-start justify-between gap-3 pt-3 border-t border-[var(--velox-border-subtle)]">
          <div className="min-w-0">
            <div className="text-[12.5px] font-medium text-[var(--velox-ink)]">
              {t("settings.orchestration.balance")}
            </div>
            <p className="text-[11.5px] text-[var(--velox-ink-muted)] mt-0.5 leading-snug">
              {t("settings.orchestration.balanceHint")}
            </p>
          </div>
          <Toggle
            checked={current.balanceAccounts}
            label={t("settings.orchestration.balance")}
            onClick={() => onChange({ ...current, balanceAccounts: !current.balanceAccounts })}
          />
        </div>
      </div>
    </section>
  );
}
