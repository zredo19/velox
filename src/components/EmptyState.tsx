import { memo } from "react";
import { ArrowRight, Command, Folder, Plus } from "lucide-react";
import type { AgentPreset } from "../types/ipc";
import { AgentIcon, VeloxLogo } from "./icons/AgentIcons";
import { useT, type MessageKey } from "../i18n";

const PRESET_DESC_KEYS: Record<AgentPreset["kind"], MessageKey> = {
  claude: "agent.desc.claude",
  agy: "agent.desc.agy",
  codex: "agent.desc.codex",
  opencode: "agent.desc.opencode",
  shell: "agent.desc.shell",
};

export interface EmptyStateProps {
  presets: AgentPreset[];
  defaultCwd: string;
  onQuickLaunch: (presetId: string) => void;
  onOpenLauncher: () => void;
  onOpenPalette?: () => void;
}

function getFolderName(path: string): string {
  const parts = path.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] ?? path;
}

export const EmptyState = memo(function EmptyState({
  presets,
  defaultCwd,
  onQuickLaunch,
  onOpenLauncher,
  onOpenPalette,
}: EmptyStateProps) {
  const t = useT();
  const folderName = getFolderName(defaultCwd || ".");
  const aiPresets = presets.filter((p) => p.kind !== "shell");
  const shellPresets = presets.filter((p) => p.kind === "shell");

  return (
    <div className="relative flex-1 h-full w-full bg-[var(--velox-canvas)] flex flex-col items-center justify-center px-6 py-10 overflow-y-auto velox-chrome-transition">
      {/* Subtle atmospheric glow */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0"
        style={{
          background:
            "radial-gradient(circle 480px at 50% 30%, color-mix(in srgb, var(--velox-accent) 9%, transparent), transparent 72%)",
        }}
      />

      <div className="relative w-full max-w-[560px] flex flex-col items-center">
        <div className="velox-card-porcelain mb-4 p-2.5 rounded-[var(--velox-radius-lg)] bg-[var(--velox-surface)] border border-[var(--velox-border)] shadow-[var(--velox-shadow-popover)] animate-velox-pop-in">
          <VeloxLogo className="w-9 h-9" />
        </div>

        <h1 className="text-[length:var(--velox-text-hero)] font-semibold tracking-[-0.02em] text-[var(--velox-ink)] text-center">
          {t("empty.title")}
        </h1>

        <p className="mt-1.5 max-w-[440px] text-center text-[length:var(--velox-text-md)] text-[var(--velox-ink-secondary)] leading-relaxed">
          {t("empty.tagline")}
        </p>

        {/* Active project folder bar */}
        <div className="w-full mt-6 px-3.5 py-2 rounded-[var(--velox-radius-md)] bg-[var(--velox-surface)] border border-[var(--velox-border-subtle)] flex items-center justify-between gap-3">
          <div className="flex items-center gap-2 min-w-0">
            <Folder className="w-3.5 h-3.5 text-[var(--velox-accent-soft)] shrink-0" />
            <span className="text-[length:var(--velox-text-xs)] text-[var(--velox-ink-muted)] shrink-0">
              {t("empty.folderLabel")}
            </span>
            <span
              title={defaultCwd}
              className="text-[length:var(--velox-text-sm)] font-mono font-medium text-[var(--velox-ink)] truncate"
            >
              {folderName}
            </span>
          </div>
          <button
            type="button"
            onClick={onOpenLauncher}
            className="shrink-0 px-2 py-0.5 rounded-[var(--velox-radius-sm)] text-[length:var(--velox-text-xs)] font-medium text-[var(--velox-accent-soft)] hover:bg-[var(--velox-hover)] transition-colors duration-[var(--velox-dur-fast)] cursor-pointer"
          >
            {t("empty.changeFolder")}
          </button>
        </div>

        {/* Balanced AI agent cards */}
        {aiPresets.length > 0 && (
          <div className="grid grid-cols-2 gap-2.5 w-full mt-3">
            {aiPresets.map((preset) => (
              <button
                key={preset.id}
                type="button"
                onClick={() => onQuickLaunch(preset.id)}
                className="velox-card-porcelain group text-left px-3.5 py-3 rounded-[var(--velox-radius-lg)] bg-[var(--velox-surface)] hover:bg-[var(--velox-elevated)] active:scale-[0.99] border border-[var(--velox-border)] hover:border-[var(--velox-border-strong)] transition-colors duration-[var(--velox-dur-fast)] cursor-pointer flex items-center gap-3"
              >
                <div className="w-8 h-8 rounded-[var(--velox-radius-md)] bg-[var(--velox-canvas)] border border-[var(--velox-border-subtle)] flex items-center justify-center shrink-0">
                  <AgentIcon kind={preset.kind} className="w-4 h-4" active />
                </div>

                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5">
                    <span className="text-[length:var(--velox-text-md)] font-medium text-[var(--velox-ink)] truncate">
                      {preset.label}
                    </span>
                    {preset.profile && (
                      <span
                        className="text-[10px] px-1.5 py-[1px] rounded-[var(--velox-radius-sm)] font-medium shrink-0"
                        style={{
                          backgroundColor:
                            preset.profile === "trabajo"
                              ? "var(--velox-profile-work-bg)"
                              : "var(--velox-profile-other-bg)",
                          color:
                            preset.profile === "trabajo"
                              ? "var(--velox-profile-work)"
                              : "var(--velox-profile-other)",
                        }}
                      >
                        {preset.profile}
                      </span>
                    )}
                  </div>
                  <p className="text-[length:var(--velox-text-xs)] text-[var(--velox-ink-soft)] mt-0.5 truncate">
                    {t(PRESET_DESC_KEYS[preset.kind]) || preset.description}
                  </p>
                </div>

                <ArrowRight className="w-3.5 h-3.5 text-[var(--velox-ink-faint)] opacity-0 group-hover:opacity-100 transition-opacity duration-[var(--velox-dur-fast)] shrink-0" />
              </button>
            ))}
          </div>
        )}

        {/* Compact row for plain shell / terminal presets (avoids orphan grid card) */}
        {shellPresets.length > 0 && (
          <div className="w-full mt-2.5 flex flex-col gap-2">
            {shellPresets.map((preset) => (
              <button
                key={preset.id}
                type="button"
                onClick={() => onQuickLaunch(preset.id)}
                className="velox-card-porcelain group w-full text-left px-3.5 py-2.5 rounded-[var(--velox-radius-md)] bg-[var(--velox-surface)]/80 hover:bg-[var(--velox-elevated)] border border-[var(--velox-border-subtle)] hover:border-[var(--velox-border-strong)] transition-colors duration-[var(--velox-dur-fast)] cursor-pointer flex items-center gap-3"
              >
                <div className="w-7 h-7 rounded-[var(--velox-radius-sm)] bg-[var(--velox-canvas)] border border-[var(--velox-border-subtle)] flex items-center justify-center shrink-0">
                  <AgentIcon kind={preset.kind} className="w-3.5 h-3.5" active />
                </div>
                <span className="text-[length:var(--velox-text-md)] font-medium text-[var(--velox-ink)]">
                  {preset.label}
                </span>
                <span className="text-[length:var(--velox-text-xs)] text-[var(--velox-ink-muted)] truncate flex-1">
                  {t(PRESET_DESC_KEYS[preset.kind]) || preset.description}
                </span>
                <ArrowRight className="w-3.5 h-3.5 text-[var(--velox-ink-faint)] opacity-0 group-hover:opacity-100 transition-opacity duration-[var(--velox-dur-fast)] shrink-0" />
              </button>
            ))}
          </div>
        )}

        {/* Primary actions */}
        <div className="mt-6 flex flex-wrap items-center justify-center gap-2.5 text-[length:var(--velox-text-sm)]">
          <button
            type="button"
            onClick={onOpenLauncher}
            className="velox-accent-btn inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-[var(--velox-radius-md)] text-[var(--velox-accent-soft)] bg-[var(--velox-accent)]/12 hover:bg-[var(--velox-accent)]/22 active:scale-[0.98] border border-[var(--velox-accent)]/28 transition-colors duration-[var(--velox-dur-fast)] cursor-pointer font-medium"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>{t("empty.openLauncher")}</span>
            <span className="velox-kbd ml-0.5">Ctrl+N</span>
          </button>

          {onOpenPalette && (
            <button
              type="button"
              onClick={onOpenPalette}
              className="velox-card-porcelain inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-[var(--velox-radius-md)] text-[var(--velox-ink-secondary)] hover:text-[var(--velox-ink)] bg-[var(--velox-surface)] hover:bg-[var(--velox-elevated)] active:scale-[0.98] border border-[var(--velox-border)] transition-colors duration-[var(--velox-dur-fast)] cursor-pointer"
            >
              <Command className="w-3.5 h-3.5" />
              <span>{t("empty.palette")}</span>
              <span className="velox-kbd ml-0.5">Ctrl+K</span>
            </button>
          )}
        </div>

        {/* Quiet onboarding shortcut strip */}
        <div className="mt-5 flex flex-wrap items-center justify-center gap-x-4 gap-y-1 text-[length:var(--velox-text-xs)] text-[var(--velox-ink-muted)]">
          <span className="inline-flex items-center gap-1.5">
            <span className="velox-kbd">Ctrl+N</span>
            <span>{t("empty.tip.new")}</span>
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="velox-kbd">Ctrl+K</span>
            <span>{t("empty.tip.palette")}</span>
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="velox-kbd">Ctrl+,</span>
            <span>{t("empty.tip.settings")}</span>
          </span>
        </div>
      </div>
    </div>
  );
});
