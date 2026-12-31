import { memo } from "react";
import { ArrowRight, Command, Folder, Plus } from "lucide-react";
import cosmicNebulaVeilUrl from "../assets/cosmic-nebula-veil.jpg";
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

/* Deterministic observatory starfield coordinates on a 160x100 aspect-safe grid (0% JS runtime cost). */
const EMPTY_STARS: ReadonlyArray<{ x: number; y: number; r: number; o: number; c: string; glint?: boolean }> = [
  { x: 10, y: 10, r: 1.1, o: 0.72, c: "#FFFFFF", glint: true },
  { x: 18, y: 24, r: 0.7, o: 0.44, c: "#CFE5FF" },
  { x: 26, y: 14, r: 0.9, o: 0.56, c: "#FFF2DA" },
  { x: 30, y: 38, r: 0.65, o: 0.35, c: "#FFFFFF" },
  { x: 13, y: 48, r: 0.85, o: 0.42, c: "#CFE5FF" },
  { x: 21, y: 66, r: 0.75, o: 0.38, c: "#FFFFFF" },
  { x: 38, y: 8, r: 1.0, o: 0.65, c: "#CFE5FF" },
  { x: 45, y: 22, r: 0.65, o: 0.42, c: "#FFFFFF" },
  { x: 53, y: 12, r: 0.85, o: 0.52, c: "#FFF2DA" },
  { x: 62, y: 7, r: 0.7, o: 0.38, c: "#FFFFFF" },
  { x: 74, y: 11, r: 0.95, o: 0.54, c: "#CFE5FF" },
  { x: 86, y: 8, r: 0.7, o: 0.42, c: "#FFFFFF" },
  { x: 99, y: 15, r: 1.15, o: 0.74, c: "#FFFFFF", glint: true },
  { x: 109, y: 9, r: 0.75, o: 0.46, c: "#CFE5FF" },
  { x: 118, y: 21, r: 1.0, o: 0.68, c: "#FFF2DA" },
  { x: 126, y: 12, r: 0.8, o: 0.58, c: "#FFFFFF" },
  { x: 134, y: 27, r: 1.25, o: 0.82, c: "#CFE5FF", glint: true },
  { x: 142, y: 16, r: 0.85, o: 0.62, c: "#FFFFFF" },
  { x: 149, y: 34, r: 0.95, o: 0.55, c: "#FFF2DA" },
  { x: 139, y: 46, r: 0.75, o: 0.48, c: "#FFFFFF" },
  { x: 147, y: 58, r: 1.05, o: 0.6, c: "#CFE5FF", glint: true },
  { x: 130, y: 69, r: 0.7, o: 0.44, c: "#FFFFFF" },
  { x: 120, y: 82, r: 0.85, o: 0.46, c: "#FFF2DA" },
  { x: 141, y: 86, r: 0.7, o: 0.4, c: "#CFE5FF" },
  { x: 35, y: 79, r: 0.8, o: 0.4, c: "#CFE5FF" },
  { x: 16, y: 84, r: 0.95, o: 0.52, c: "#FFFFFF" },
  { x: 54, y: 88, r: 0.65, o: 0.34, c: "#FFF2DA" },
  { x: 104, y: 89, r: 0.7, o: 0.36, c: "#FFFFFF" },
];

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
    <div className="relative flex-1 h-full w-full bg-[var(--velox-canvas)] flex flex-col items-center justify-center px-6 py-10 overflow-y-auto overflow-x-hidden velox-chrome-transition">
      {/* Bespoke Nano Banana cosmic nebula veil (dark mode screen blend, 0% CPU) */}
      <img
        src={cosmicNebulaVeilUrl}
        alt=""
        aria-hidden="true"
        decoding="async"
        className="velox-empty-veil pointer-events-none absolute inset-0 h-full w-full object-cover select-none"
      />

      {/* Lightweight static observatory starfield + subtle constellation geometry (aspect-safe circles) */}
      <svg
        aria-hidden="true"
        viewBox="0 0 160 100"
        preserveAspectRatio="xMidYMid slice"
        className="velox-empty-stars pointer-events-none absolute inset-0 h-full w-full"
      >
        <g stroke="#CFE5FF" strokeOpacity="0.08" strokeWidth="0.14" fill="none">
          <line x1="10" y1="10" x2="26" y2="14" />
          <line x1="26" y1="14" x2="38" y2="8" />
          <line x1="99" y1="15" x2="118" y2="21" />
          <line x1="118" y1="21" x2="134" y2="27" />
          <line x1="134" y1="27" x2="142" y2="16" />
        </g>
        {EMPTY_STARS.map((s, idx) => (
          <g key={idx}>
            <circle cx={s.x} cy={s.y} r={s.r * 0.19} fill={s.c} fillOpacity={s.o} />
            {s.glint && (
              <>
                <line
                  x1={s.x - 0.95}
                  y1={s.y}
                  x2={s.x + 0.95}
                  y2={s.y}
                  stroke={s.c}
                  strokeOpacity={s.o * 0.55}
                  strokeWidth="0.1"
                />
                <line
                  x1={s.x}
                  y1={s.y - 0.95}
                  x2={s.x}
                  y2={s.y + 0.95}
                  stroke={s.c}
                  strokeOpacity={s.o * 0.55}
                  strokeWidth="0.1"
                />
              </>
            )}
          </g>
        ))}
      </svg>

      {/* Dual-stop theme atmospheric wash */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0"
        style={{
          background:
            "radial-gradient(circle 520px at 50% 24%, color-mix(in srgb, var(--velox-accent) 13%, transparent), transparent 72%), radial-gradient(circle 420px at 84% 18%, color-mix(in srgb, var(--velox-accent-soft) 9%, transparent), transparent 70%)",
        }}
      />

      <div className="relative w-full max-w-[568px] flex flex-col items-center">
        <div
          className="velox-card-porcelain velox-empty-card mb-4 p-3 rounded-[16px] bg-[var(--velox-surface)]/90 border border-[var(--velox-border-strong)] animate-velox-pop-in"
          style={{
            boxShadow:
              "0 0 32px -10px color-mix(in srgb, var(--velox-accent) 45%, transparent), var(--velox-shadow-popover)",
          }}
        >
          <VeloxLogo className="w-9 h-9" />
        </div>

        <h1 className="text-[length:var(--velox-text-hero)] font-semibold tracking-[-0.025em] text-[var(--velox-ink)] text-center">
          {t("empty.title")}
        </h1>

        <p className="mt-1.5 max-w-[440px] text-center text-[length:var(--velox-text-md)] text-[var(--velox-ink-secondary)] leading-relaxed">
          {t("empty.tagline")}
        </p>

        {/* Active project folder bar */}
        <div className="velox-card-porcelain w-full mt-6 px-3.5 py-2.5 rounded-[11px] bg-[var(--velox-surface)]/85 border border-[var(--velox-border)] flex items-center justify-between gap-3">
          <div className="flex items-center gap-2 min-w-0">
            <span className="w-5 h-5 rounded-[6px] bg-[var(--velox-accent)]/14 border border-[var(--velox-accent)]/26 flex items-center justify-center shrink-0">
              <Folder className="w-3 h-3 text-[var(--velox-accent-soft)]" />
            </span>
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
            className="shrink-0 px-2.5 py-1 rounded-[7px] text-[length:var(--velox-text-xs)] font-medium text-[var(--velox-accent-soft)] hover:bg-[var(--velox-hover)] active:scale-95 transition-[background-color,transform] duration-[var(--velox-dur-fast)] cursor-pointer"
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
                className="velox-card-porcelain velox-empty-card group text-left px-3.5 py-3 rounded-[12px] bg-[var(--velox-surface)]/88 hover:bg-[var(--velox-elevated)] hover:-translate-y-[1.5px] active:translate-y-0 active:scale-[0.99] border border-[var(--velox-border)] transition-[transform,background-color,border-color,box-shadow] duration-[var(--velox-dur-fast)] ease-[var(--velox-ease-out)] cursor-pointer flex items-center gap-3"
              >
                <div className="w-9 h-9 rounded-[9px] bg-[var(--velox-canvas)]/90 border border-[var(--velox-border-subtle)] group-hover:border-[var(--velox-accent)]/35 flex items-center justify-center shrink-0 transition-colors duration-[var(--velox-dur-fast)]">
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

                <ArrowRight className="w-3.5 h-3.5 text-[var(--velox-accent-soft)] opacity-0 -translate-x-1 group-hover:opacity-100 group-hover:translate-x-0 transition-[opacity,transform] duration-[var(--velox-dur-fast)] ease-[var(--velox-ease-out)] shrink-0" />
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
                className="velox-card-porcelain velox-empty-card group w-full text-left px-3.5 py-2.5 rounded-[11px] bg-[var(--velox-surface)]/80 hover:bg-[var(--velox-elevated)] hover:-translate-y-[1px] active:translate-y-0 active:scale-[0.99] border border-[var(--velox-border-subtle)] transition-[transform,background-color,border-color,box-shadow] duration-[var(--velox-dur-fast)] ease-[var(--velox-ease-out)] cursor-pointer flex items-center gap-3"
              >
                <div className="w-7 h-7 rounded-[7px] bg-[var(--velox-canvas)]/90 border border-[var(--velox-border-subtle)] flex items-center justify-center shrink-0">
                  <AgentIcon kind={preset.kind} className="w-3.5 h-3.5" active />
                </div>
                <span className="text-[length:var(--velox-text-md)] font-medium text-[var(--velox-ink)]">
                  {preset.label}
                </span>
                <span className="text-[length:var(--velox-text-xs)] text-[var(--velox-ink-muted)] truncate flex-1">
                  {t(PRESET_DESC_KEYS[preset.kind]) || preset.description}
                </span>
                <ArrowRight className="w-3.5 h-3.5 text-[var(--velox-accent-soft)] opacity-0 -translate-x-1 group-hover:opacity-100 group-hover:translate-x-0 transition-[opacity,transform] duration-[var(--velox-dur-fast)] ease-[var(--velox-ease-out)] shrink-0" />
              </button>
            ))}
          </div>
        )}

        {/* Primary actions */}
        <div className="mt-6 flex flex-wrap items-center justify-center gap-2.5 text-[length:var(--velox-text-sm)]">
          <button
            type="button"
            data-tour="empty-new-session"
            onClick={onOpenLauncher}
            className="velox-accent-btn inline-flex items-center gap-1.5 px-4 py-2 rounded-[10px] text-[var(--velox-accent-soft)] bg-[var(--velox-accent)]/14 hover:bg-[var(--velox-accent)]/24 active:scale-[0.98] border border-[var(--velox-accent)]/32 transition-[color,background-color,border-color,transform,box-shadow] duration-[var(--velox-dur-fast)] cursor-pointer font-medium"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>{t("empty.openLauncher")}</span>
            <span className="velox-kbd ml-0.5">Ctrl+N</span>
          </button>

          {onOpenPalette && (
            <button
              type="button"
              onClick={onOpenPalette}
              className="velox-card-porcelain inline-flex items-center gap-1.5 px-4 py-2 rounded-[10px] text-[var(--velox-ink-secondary)] hover:text-[var(--velox-ink)] bg-[var(--velox-surface)]/90 hover:bg-[var(--velox-elevated)] active:scale-[0.98] border border-[var(--velox-border)] transition-[color,background-color,border-color,transform,box-shadow] duration-[var(--velox-dur-fast)] cursor-pointer"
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
