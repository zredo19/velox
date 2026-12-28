// == Lane S == Unified row, section header, and switch primitives for SettingsModal.
import type { ReactNode } from "react";
import { RotateCcw } from "lucide-react";

export type SettingIconTone = "accent" | "default" | "muted";

const ICON_TONE: Record<SettingIconTone, string> = {
  accent: "text-[var(--velox-accent-soft)]",
  default: "text-[var(--velox-ink-secondary)]",
  muted: "text-[var(--velox-ink-muted)]",
};

export interface SettingRowProps {
  /** Stable id matching SETTINGS_INDEX so search results can scroll & highlight this row. */
  settingId?: string;
  /** Brief accent ring shown right after jumping from the search bar. */
  highlighted?: boolean;
  /** Leading 16px lucide icon; its tone says whether the setting is on. */
  icon: ReactNode;
  iconTone?: SettingIconTone;
  title: ReactNode;
  /** Optional inline metadata next to the title (e.g. Badge count or current value). */
  titleMeta?: ReactNode;
  description?: ReactNode;
  /** Optional "Applies after restarting Velox" (or similar) subtle note. */
  restartNote?: string;
  /** Right-aligned primary control (switch, segmented picker, stepper, button...). */
  control?: ReactNode;
  /** Optional stacked content below the header line (radio options, inputs, lists...). */
  children?: ReactNode;
  className?: string;
}

/**
 * Single visual language for every setting row: icon, title + description, right-aligned
 * control, optional restart note, and optional body slot below. Rows carry no box of their own:
 * wrap them in a `SettingGroup`, which draws the plate and the lines between them.
 */
export function SettingRow({
  settingId,
  highlighted = false,
  icon,
  iconTone = "default",
  title,
  titleMeta,
  description,
  restartNote,
  control,
  children,
  className = "",
}: SettingRowProps) {
  return (
    <div
      data-setting-id={settingId}
      className={`px-4 py-3.5 transition-colors duration-[var(--velox-dur-base)] ${
        highlighted ? "velox-row-active rounded-[var(--velox-radius-md)]" : ""
      } ${className}`}
    >
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-start gap-3 min-w-0 flex-1">
          <span
            aria-hidden="true"
            className={`h-5 w-4 shrink-0 flex items-center justify-center transition-colors duration-[var(--velox-dur-base)] [&>svg]:w-4 [&>svg]:h-4 ${ICON_TONE[iconTone]}`}
          >
            {icon}
          </span>
          <div className="min-w-0 flex-1">
            <div className="flex items-center flex-wrap gap-2 min-h-[20px]">
              <div className="text-[length:var(--velox-text-md)] font-medium text-[var(--velox-ink)] leading-snug">
                {title}
              </div>
              {titleMeta}
            </div>
            {description && (
              <p className="mt-0.5 text-[length:var(--velox-text-xs)] text-[var(--velox-ink-soft)] leading-relaxed">
                {description}
              </p>
            )}
            {restartNote && (
              <div className="mt-1 inline-flex items-center gap-1 text-[10.5px] text-[var(--velox-ink-muted)]">
                <RotateCcw className="w-3 h-3 shrink-0" aria-hidden="true" />
                <span>{restartNote}</span>
              </div>
            )}
          </div>
        </div>
        {control && <div className="shrink-0 flex items-center gap-2 self-center">{control}</div>}
      </div>
      {children && <div className="mt-3 pl-7">{children}</div>}
    </div>
  );
}

export interface SettingSectionHeaderProps {
  title: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
}

/** Top of every Settings section: title and one-line summary. */
export function SettingSectionHeader({
  title,
  description,
  actions,
}: SettingSectionHeaderProps) {
  return (
    <div className="flex items-start justify-between gap-3 px-1">
      <div className="min-w-0">
        <h3 className="text-[length:var(--velox-text-hero)] font-semibold tracking-[-0.02em] text-[var(--velox-ink)] leading-tight">
          {title}
        </h3>
        {description && (
          <p className="mt-1 text-[length:var(--velox-text-sm)] text-[var(--velox-ink-soft)] leading-snug">
            {description}
          </p>
        )}
      </div>
      {actions && <div className="shrink-0 flex items-center gap-2">{actions}</div>}
    </div>
  );
}

/** One plate holding several `SettingRow`s, with a soft line between them. */
export function SettingGroup({ children }: { children: ReactNode }) {
  return <div className="velox-settings-plate velox-settings-group">{children}</div>;
}

export interface SegmentedOption<T> {
  value: T;
  label: ReactNode;
}

/** Pick one of a few values. The chosen one is lit like the open session in the sidebar. */
export function SegmentedControl<T extends string | number>({
  options,
  value,
  onChange,
  ariaLabel,
  fill = false,
  mono = false,
}: {
  options: readonly SegmentedOption<T>[];
  value: T;
  onChange: (next: T) => void;
  ariaLabel: string;
  /** Stretch to the full width with equal segments. */
  fill?: boolean;
  mono?: boolean;
}) {
  return (
    <div
      role="group"
      aria-label={ariaLabel}
      className={`velox-segmented h-8 p-[3px] rounded-[var(--velox-radius-md)] items-stretch gap-0.5 ${
        fill ? "flex w-full" : "inline-flex shrink-0"
      }`}
    >
      {options.map((opt) => {
        const active = opt.value === value;
        return (
          <button
            key={opt.value}
            type="button"
            aria-pressed={active}
            onClick={() => onChange(opt.value)}
            className={`px-3 rounded-[var(--velox-radius-sm)] text-[length:var(--velox-text-sm)] font-medium whitespace-nowrap transition-colors duration-[var(--velox-dur-fast)] cursor-pointer ${
              fill ? "flex-1 min-w-0" : ""
            } ${mono ? "tabular-nums" : ""} ${
              active
                ? "velox-row-active text-[var(--velox-ink)]"
                : "text-[var(--velox-ink-muted)] hover:text-[var(--velox-ink)]"
            }`}
          >
            {opt.label}
          </button>
        );
      })}
    </div>
  );
}

export function ToggleSwitch({
  checked,
  onChange,
  ariaLabel,
  disabled = false,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  ariaLabel?: string;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={ariaLabel}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full border transition-colors duration-[var(--velox-dur-base)] cursor-pointer disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--velox-accent)]/60 ${
        checked
          ? "bg-[var(--velox-accent)] border-[var(--velox-accent)]"
          : "bg-[var(--velox-elevated)] border-[var(--velox-border-strong)]"
      }`}
    >
      <span
        className={`inline-block h-3.5 w-3.5 rounded-full bg-white shadow-sm transition-transform duration-[var(--velox-dur-base)] ${
          checked ? "translate-x-[18px]" : "translate-x-[2px]"
        }`}
      />
    </button>
  );
}
