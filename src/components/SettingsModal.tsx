import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Bell,
  BellOff,
  Check,
  FolderOpen,
  Moon,
  Palette,
  Settings,
  Sun,
  Volume2,
  VolumeX,
  X,
} from "lucide-react";
import { useT } from "../i18n";
import { playCompletionSound } from "../lib/completionSound";
import { getErrorMessage } from "../lib/errors";
import { veloxApi } from "../lib/tauri";
import { parsePeerInviteInput } from "../lib/teamInvite";
import { useBackdropClose } from "../lib/useBackdropClose";
import { THEME_OPTIONS } from "../themes/registry";
import type { ColorMode, ThemePreference } from "../themes/types";
import type { TeamSnapshot, VeloxConfig } from "../types/ipc";
import { LanguagePicker } from "./LanguagePicker";
import {
  DEFAULT_TEAM_CONFIG,
  TeamSettingsSection,
  validateTeamConfig,
} from "./team/TeamSettingsSection";

export interface SettingsModalProps {
  open: boolean;
  onClose: () => void;
  config: VeloxConfig | null;
  team?: TeamSnapshot | null;
  themePreference: ThemePreference;
  colorMode: ColorMode;
  onSelectTheme: (pref: ThemePreference) => void;
  onChangeColorMode: (mode: ColorMode) => void;
  onTogglePeerFullControl?: (peerName: string, enabled: boolean) => Promise<void>;
  onToggleCompletionSound?: (enabled: boolean) => Promise<void>;
  onSave: (next: VeloxConfig) => Promise<void>;
}

const SCROLLBACK_OPTIONS = [
  { label: "1 MB", bytes: 1 * 1024 * 1024 },
  { label: "2 MB", bytes: 2 * 1024 * 1024 },
  { label: "4 MB", bytes: 4 * 1024 * 1024 },
  { label: "8 MB", bytes: 8 * 1024 * 1024 },
];

const HIBERNATE_PRESETS = [0, 10, 20, 30, 60];

const FONT_PRESETS = [
  {
    label: "JetBrains Mono",
    value: "'JetBrains Mono', 'Cascadia Code', Consolas, monospace",
  },
  {
    label: "Cascadia Code",
    value: "'Cascadia Code', 'JetBrains Mono', Consolas, monospace",
  },
  {
    label: "Fira Code",
    value: "'Fira Code', 'JetBrains Mono', Consolas, monospace",
  },
  {
    label: "Consolas",
    value: "Consolas, 'Courier New', monospace",
  },
];

function ToggleSwitch({
  checked,
  onChange,
  ariaLabel,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  ariaLabel?: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={ariaLabel}
      onClick={() => onChange(!checked)}
      className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full border transition-colors duration-180 cursor-pointer ${
        checked
          ? "bg-[var(--velox-accent)] border-[var(--velox-accent)]"
          : "bg-[var(--velox-elevated)] border-[var(--velox-border-strong)]"
      }`}
    >
      <span
        className={`inline-block h-3.5 w-3.5 rounded-full bg-white shadow-sm transition-transform duration-180 ${
          checked ? "translate-x-[18px]" : "translate-x-[2px]"
        }`}
      />
    </button>
  );
}

export function SettingsModal({
  open,
  onClose,
  config,
  team = null,
  themePreference,
  colorMode,
  onSelectTheme,
  onChangeColorMode,
  onTogglePeerFullControl,
  onToggleCompletionSound,
  onSave,
}: SettingsModalProps) {
  const t = useT();
  const [draft, setDraft] = useState<VeloxConfig | null>(config);
  const [mcpPortInput, setMcpPortInput] = useState<string>(
    config ? String(config.mcpGatewayPort) : "43111",
  );
  const [saving, setSaving] = useState(false);
  const [togglingSound, setTogglingSound] = useState(false);
  const [togglingNotifications, setTogglingNotifications] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const initializedOpenRef = useRef(false);
  const backdropClose = useBackdropClose(onClose);

  useEffect(() => {
    if (!open) {
      initializedOpenRef.current = false;
      return;
    }
    if (!config) return;
    if (!initializedOpenRef.current) {
      initializedOpenRef.current = true;
      setDraft({
        ...config,
        team: config.team
          ? {
              ...config.team,
              relayUrl: config.team.relayUrl ?? "",
              peers: config.team.peers.map((p) => ({
                ...p,
                endpointId: p.endpointId ?? "",
                fullControl: Boolean(p.fullControl),
              })),
            }
          : { ...DEFAULT_TEAM_CONFIG, peers: [] },
      });
      setMcpPortInput(String(config.mcpGatewayPort));
      setSaveError(null);
      requestAnimationFrame(() => dialogRef.current?.focus());
    }
  }, [open, config]);

  const parsedMcpPort = Number(mcpPortInput.trim());
  const mcpPortValid =
    mcpPortInput.trim().length > 0 &&
    /^\d+$/.test(mcpPortInput.trim()) &&
    Number.isInteger(parsedMcpPort) &&
    parsedMcpPort >= 1024 &&
    parsedMcpPort <= 65535;
  const mcpPortError = mcpPortValid
    ? null
    : t("settings.err.mcpPort");

  const baselineConfigJson = useMemo(
    () => (config ? JSON.stringify(config) : ""),
    [config],
  );
  const draftConfigJson = useMemo(
    () => (draft ? JSON.stringify(draft) : ""),
    [draft],
  );

  const isDirty = Boolean(
    draft &&
      config &&
      (draftConfigJson !== baselineConfigJson ||
        mcpPortInput.trim() !== String(config.mcpGatewayPort)),
  );

  const teamDraft = draft?.team ?? DEFAULT_TEAM_CONFIG;
  const teamValidation = validateTeamConfig(teamDraft);
  const formValid = mcpPortValid && teamValidation.valid;

  const handleSave = useCallback(async () => {
    if (!draft) return;
    if (!mcpPortValid) {
      setSaveError(mcpPortError);
      return;
    }
    if (!teamValidation.valid) {
      setSaveError(teamValidation.summaryError);
      return;
    }
    setSaving(true);
    setSaveError(null);
    try {
      const normalizedTeam = {
        ...teamDraft,
        displayName: teamDraft.displayName.trim(),
        relayUrl: (teamDraft.relayUrl ?? "").trim(),
        peers: teamDraft.peers.map((p) => {
          const parsed = parsePeerInviteInput(p.endpointId ?? "");
          return {
            ...p,
            name: p.name.trim(),
            endpointId: parsed.endpointId,
          };
        }),
      };
      await onSave({
        ...draft,
        mcpGatewayPort: parsedMcpPort,
        recentDirs: config?.recentDirs ?? draft.recentDirs,
        workspaces: config?.workspaces ?? draft.workspaces,
        team: normalizedTeam,
      });
      onClose();
    } catch (err) {
      setSaveError(getErrorMessage(err, t("settings.err.save")));
    } finally {
      setSaving(false);
    }
  }, [
    draft,
    mcpPortValid,
    mcpPortError,
    parsedMcpPort,
    teamValidation.valid,
    teamValidation.summaryError,
    teamDraft,
    config?.recentDirs,
    config?.workspaces,
    onSave,
    onClose,
  ]);

  const handleSaveRef = useRef(handleSave);
  handleSaveRef.current = handleSave;

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      } else if (e.ctrlKey && !e.altKey && e.key.toLowerCase() === "s") {
        e.preventDefault();
        e.stopPropagation();
        void handleSaveRef.current();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [open, onClose]);

  if (!open || !draft) return null;

  const soundEnabled = draft.completionSound ?? true;

  const handleToggleSound = async () => {
    const next = !soundEnabled;
    setSaveError(null);
    setDraft((prev) => (prev ? { ...prev, completionSound: next } : prev));
    if (onToggleCompletionSound) {
      setTogglingSound(true);
      try {
        await onToggleCompletionSound(next);
      } catch (err) {
        setDraft((prev) => (prev ? { ...prev, completionSound: !next } : prev));
        setSaveError(getErrorMessage(err, t("settings.err.sound")));
      } finally {
        setTogglingSound(false);
      }
    }
  };

  const notificationsEnabled = draft.notifications ?? true;

  // Applies live like the sound toggle: saved on top of the stored config, not the draft.
  const handleToggleNotifications = async () => {
    if (!config) return;
    const next = !notificationsEnabled;
    setSaveError(null);
    setDraft((prev) => (prev ? { ...prev, notifications: next } : prev));
    setTogglingNotifications(true);
    try {
      await onSave({ ...config, notifications: next });
    } catch (err) {
      setDraft((prev) => (prev ? { ...prev, notifications: !next } : prev));
      setSaveError(getErrorMessage(err, t("settings.err.notifications")));
    } finally {
      setTogglingNotifications(false);
    }
  };

  const handlePickDefaultCwd = async () => {
    const selected = await veloxApi.pickDirectory(draft.defaultCwd);
    if (selected) {
      setDraft((prev) => (prev ? { ...prev, defaultCwd: selected } : prev));
    }
  };

  return (
    <div
      ref={dialogRef}
      tabIndex={-1}
      className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--velox-backdrop)] backdrop-blur-[5px] p-4 outline-none animate-velox-fade-in"
      {...backdropClose}
      role="dialog"
      aria-modal="true"
      aria-labelledby="velox-settings-title"
    >
      <div className="w-full max-w-[548px] max-h-[86vh] bg-[var(--velox-modal-bg)] border border-[var(--velox-border-strong)] rounded-xl shadow-[var(--velox-shadow-modal)] flex flex-col overflow-hidden animate-velox-pop-in">
        {/* Header */}
        <div className="px-5 py-3.5 border-b border-[var(--velox-border-subtle)] flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Settings className="w-4 h-4 text-[var(--velox-accent-soft)]" />
            <h2
              id="velox-settings-title"
              className="text-[14.5px] font-medium text-[var(--velox-ink)]"
            >
              {t("settings.title")}
            </h2>
            {isDirty && (
              <span className="text-[10.5px] px-1.5 py-0.5 rounded-full bg-[var(--velox-accent)]/15 text-[var(--velox-accent-soft)] border border-[var(--velox-accent)]/30">
                {t("settings.unsaved")}
              </span>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={t("settings.close")}
            className="h-7 w-7 flex items-center justify-center rounded-md text-[var(--velox-ink-soft)] hover:text-[var(--velox-ink)] hover:bg-[var(--velox-hover)] transition-colors cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-5 space-y-6">
          {/* Language (applies live immediately) */}
          <section className="space-y-2.5">
            <div className="px-3.5 py-2.5 rounded-xl bg-[var(--velox-canvas)]/80 border border-[var(--velox-border-subtle)]">
              <LanguagePicker />
            </div>
          </section>

          {/* Quick Sound Control (applies live immediately) */}
          <section className="space-y-2.5 pt-4 border-t border-[var(--velox-border-subtle)]">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-[12.5px] font-medium text-[var(--velox-ink)]">
                {t("settings.section.sound")}
              </h3>
              <span className="text-[11px] text-[var(--velox-ink-muted)]">
                {t("settings.appliesLive")}
              </span>
            </div>

            <div className="flex items-center justify-between gap-3 px-3.5 py-2.5 rounded-xl bg-[var(--velox-canvas)]/80 border border-[var(--velox-border-subtle)]">
              <div className="flex items-center gap-2.5 min-w-0">
                <span
                  className={`h-8 w-8 rounded-lg border flex items-center justify-center shrink-0 ${
                    soundEnabled
                      ? "bg-[var(--velox-accent)]/15 border-[var(--velox-accent)]/35 text-[var(--velox-accent-soft)]"
                      : "bg-[var(--velox-tint-subtle)] border-[var(--velox-border)] text-[var(--velox-ink-muted)]"
                  }`}
                >
                  {soundEnabled ? (
                    <Volume2 className="w-4 h-4" />
                  ) : (
                    <VolumeX className="w-4 h-4" />
                  )}
                </span>
                <div className="min-w-0">
                  <div className="text-[12.5px] text-[var(--velox-ink)]">
                    {t("settings.sound.title")}
                  </div>
                  <div className="text-[11.5px] text-[var(--velox-ink-soft)] truncate">
                    {soundEnabled
                      ? t("settings.sound.onDesc")
                      : t("settings.sound.offDesc")}
                  </div>
                </div>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => playCompletionSound(true)}
                  title={t("settings.sound.testTooltip")}
                  className="h-8 px-2.5 rounded-lg bg-[var(--velox-elevated)] hover:bg-[var(--velox-hover)] border border-[var(--velox-border)] text-[11.5px] text-[var(--velox-ink-secondary)] hover:text-[var(--velox-ink)] inline-flex items-center gap-1 transition-colors cursor-pointer"
                >
                  <Volume2 className="w-3.5 h-3.5" />
                  <span>{t("settings.sound.test")}</span>
                </button>
                <button
                  type="button"
                  disabled={togglingSound}
                  onClick={() => void handleToggleSound()}
                  aria-pressed={!soundEnabled}
                  className={`h-8 px-3 rounded-lg border text-[12px] font-medium inline-flex items-center gap-1.5 transition-all active:scale-[0.98] cursor-pointer disabled:opacity-50 ${
                    soundEnabled
                      ? "bg-rose-500/12 hover:bg-rose-500/22 border-rose-500/35 text-[var(--velox-danger-text)]"
                      : "bg-emerald-500/15 hover:bg-emerald-500/25 border-emerald-500/35 text-[var(--velox-success-text)]"
                  }`}
                >
                  {soundEnabled ? (
                    <>
                      <VolumeX className="w-3.5 h-3.5" />
                      <span>{t("settings.sound.mute")}</span>
                    </>
                  ) : (
                    <>
                      <Volume2 className="w-3.5 h-3.5" />
                      <span>{t("settings.sound.enable")}</span>
                    </>
                  )}
                </button>
              </div>
            </div>

            <div className="flex items-center justify-between gap-3 px-3.5 py-2.5 rounded-xl bg-[var(--velox-canvas)]/80 border border-[var(--velox-border-subtle)]">
              <div className="flex items-center gap-2.5 min-w-0">
                <span
                  className={`h-8 w-8 rounded-lg border flex items-center justify-center shrink-0 ${
                    notificationsEnabled
                      ? "bg-[var(--velox-accent)]/15 border-[var(--velox-accent)]/35 text-[var(--velox-accent-soft)]"
                      : "bg-[var(--velox-tint-subtle)] border-[var(--velox-border)] text-[var(--velox-ink-muted)]"
                  }`}
                >
                  {notificationsEnabled ? (
                    <Bell className="w-4 h-4" />
                  ) : (
                    <BellOff className="w-4 h-4" />
                  )}
                </span>
                <div className="min-w-0">
                  <div className="text-[12.5px] text-[var(--velox-ink)]">
                    {t("settings.notify.title")}
                  </div>
                  <div className="text-[11.5px] text-[var(--velox-ink-soft)]">
                    {notificationsEnabled
                      ? t("settings.notify.onDesc")
                      : t("settings.notify.offDesc")}
                  </div>
                </div>
              </div>
              <div className={togglingNotifications ? "opacity-50 pointer-events-none" : undefined}>
                <ToggleSwitch
                  checked={notificationsEnabled}
                  ariaLabel={t("settings.notify.title")}
                  onChange={() => void handleToggleNotifications()}
                />
              </div>
            </div>
          </section>

          {/* Section 1: Memory & Hibernation */}
          <section className="space-y-3.5 pt-4 border-t border-[var(--velox-border-subtle)]">
            <h3 className="text-[12.5px] font-medium text-[var(--velox-ink)]">
              {t("settings.section.memory")}
            </h3>

            <div className="flex items-center justify-between gap-4 px-3.5 py-2.5 rounded-xl bg-[var(--velox-canvas)]/80 border border-[var(--velox-border-subtle)]">
              <div>
                <div className="text-[12.5px] text-[var(--velox-ink)]">
                  {t("settings.lazyRestore.title")}
                </div>
                <div className="text-[11.5px] text-[var(--velox-ink-soft)]">
                  {t("settings.lazyRestore.desc")}
                </div>
              </div>
              <ToggleSwitch
                checked={draft.lazyRestoreOnStartup}
                ariaLabel={t("settings.lazyRestore.title")}
                onChange={(checked) =>
                  setDraft({ ...draft, lazyRestoreOnStartup: checked })
                }
              />
            </div>

            <div>
              <div className="flex items-center justify-between mb-1.5">
                <span className="text-[12px] text-[var(--velox-ink-secondary)]">
                  {t("settings.hibernate.title")}
                </span>
                <span className="text-[11.5px] font-mono tabular-nums text-[var(--velox-ink-soft)]">
                  {draft.autoHibernateMinutes === 0
                    ? t("settings.hibernate.off")
                    : t("settings.hibernate.minutes", { n: draft.autoHibernateMinutes })}
                </span>
              </div>
              <div className="flex gap-1.5">
                {HIBERNATE_PRESETS.map((mins) => (
                  <button
                    key={mins}
                    type="button"
                    onClick={() =>
                      setDraft({ ...draft, autoHibernateMinutes: mins })
                    }
                    className={`flex-1 h-8 rounded-lg text-[12px] font-mono border transition-all cursor-pointer ${
                      draft.autoHibernateMinutes === mins
                        ? "bg-[var(--velox-active)] border-[var(--velox-accent)]/50 text-[var(--velox-accent-soft)]"
                        : "bg-[var(--velox-canvas)]/80 border-[var(--velox-border-subtle)] text-[var(--velox-ink-soft)] hover:text-[var(--velox-ink)] hover:border-[var(--velox-border-strong)]"
                    }`}
                  >
                    {mins === 0 ? t("settings.hibernate.off") : t("settings.hibernate.minutesShort", { n: mins })}
                  </button>
                ))}
              </div>
            </div>

            <div>
              <div className="flex items-center justify-between mb-1.5">
                <span className="text-[12px] text-[var(--velox-ink-secondary)]">
                  {t("settings.scrollback.title")}
                </span>
                <span className="text-[11.5px] font-mono tabular-nums text-[var(--velox-ink-soft)]">
                  {Math.round(draft.scrollbackBytes / (1024 * 1024))} MB
                </span>
              </div>
              <div className="grid grid-cols-4 gap-1.5">
                {SCROLLBACK_OPTIONS.map((opt) => (
                  <button
                    key={opt.bytes}
                    type="button"
                    onClick={() =>
                      setDraft({ ...draft, scrollbackBytes: opt.bytes })
                    }
                    className={`h-8 rounded-lg text-[12px] font-mono border transition-all cursor-pointer ${
                      draft.scrollbackBytes === opt.bytes
                        ? "bg-[var(--velox-active)] border-[var(--velox-accent)]/50 text-[var(--velox-accent-soft)]"
                        : "bg-[var(--velox-canvas)]/80 border-[var(--velox-border-subtle)] text-[var(--velox-ink-soft)] hover:text-[var(--velox-ink)] hover:border-[var(--velox-border-strong)]"
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>
          </section>

          {/* Section 2: Lazy MCP Gateway */}
          <section className="space-y-3 pt-4 border-t border-[var(--velox-border-subtle)]">
            <h3 className="text-[12.5px] font-medium text-[var(--velox-ink)]">
              {t("settings.section.mcp")}
            </h3>

            <div className="flex items-center justify-between gap-4 px-3.5 py-2.5 rounded-xl bg-[var(--velox-canvas)]/80 border border-[var(--velox-border-subtle)]">
              <div>
                <div className="text-[12.5px] text-[var(--velox-ink)]">
                  {t("settings.mcp.enable")}
                </div>
                <div className="text-[11.5px] text-[var(--velox-ink-soft)]">
                  {t("settings.mcp.enableDesc")}
                </div>
              </div>
              <ToggleSwitch
                checked={draft.mcpGatewayEnabled}
                ariaLabel={t("settings.mcp.enable")}
                onChange={(checked) =>
                  setDraft({ ...draft, mcpGatewayEnabled: checked })
                }
              />
            </div>

            <div className="grid grid-cols-3 gap-2.5">
              <div>
                <label className="block text-[11.5px] text-[var(--velox-ink-secondary)] mb-1">
                  {t("settings.mcp.port")}
                </label>
                <input
                  type="text"
                  inputMode="numeric"
                  value={mcpPortInput}
                  onChange={(e) => {
                    const next = e.target.value;
                    if (!/^\d*$/.test(next)) return;
                    setMcpPortInput(next);
                    setSaveError(null);
                    const n = Number(next);
                    if (next.length > 0 && Number.isInteger(n) && n >= 1024 && n <= 65535) {
                      setDraft({ ...draft, mcpGatewayPort: n });
                    }
                  }}
                  className={`w-full h-9 px-2.5 rounded-lg bg-[var(--velox-canvas)] border text-[12.5px] font-mono tabular-nums text-[var(--velox-ink)] outline-none focus:border-[var(--velox-accent)]/60 transition-colors ${
                    mcpPortError ? "border-rose-500/50" : "border-[var(--velox-border)]"
                  }`}
                />
              </div>
              <div className="col-span-2">
                <label className="block text-[11.5px] text-[var(--velox-ink-secondary)] mb-1">
                  {t("settings.mcp.backendsPath")}
                </label>
                <input
                  type="text"
                  value={draft.mcpBackendsPath}
                  onChange={(e) =>
                    setDraft({ ...draft, mcpBackendsPath: e.target.value })
                  }
                  className="w-full h-9 px-2.5 rounded-lg bg-[var(--velox-canvas)] border border-[var(--velox-border)] text-[12px] font-mono text-[var(--velox-ink)] outline-none focus:border-[var(--velox-accent)]/60 transition-colors"
                />
              </div>
            </div>
            {mcpPortError && (
              <div className="text-[11.5px] text-[var(--velox-danger-text)]">{mcpPortError}</div>
            )}
          </section>

          {/* Section 3: Terminal & Workspace */}
          <section className="space-y-3 pt-4 border-t border-[var(--velox-border-subtle)]">
            <h3 className="text-[12.5px] font-medium text-[var(--velox-ink)]">
              {t("settings.section.terminal")}
            </h3>

            <div>
              <label className="block text-[11.5px] text-[var(--velox-ink-secondary)] mb-1">
                {t("settings.defaultCwd")}
              </label>
              <div className="flex gap-2">
                <input
                  type="text"
                  value={draft.defaultCwd}
                  onChange={(e) =>
                    setDraft({ ...draft, defaultCwd: e.target.value })
                  }
                  className="flex-1 h-9 px-2.5 rounded-lg bg-[var(--velox-canvas)] border border-[var(--velox-border)] text-[12px] font-mono text-[var(--velox-ink)] outline-none focus:border-[var(--velox-accent)]/60 transition-colors"
                />
                <button
                  type="button"
                  onClick={() => void handlePickDefaultCwd()}
                  className="h-9 px-3 rounded-lg bg-[var(--velox-elevated)] hover:bg-[var(--velox-hover)] active:scale-[0.97] border border-[var(--velox-border)] text-[12px] text-[var(--velox-ink)] inline-flex items-center gap-1.5 transition-all cursor-pointer"
                >
                  <FolderOpen className="w-3.5 h-3.5 text-[var(--velox-ink-secondary)]" />
                  <span>{t("settings.browse")}</span>
                </button>
              </div>
            </div>

            <div className="grid grid-cols-3 gap-2.5">
              <div className="col-span-2">
                <label className="block text-[11.5px] text-[var(--velox-ink-secondary)] mb-1">
                  {t("settings.fontFamily")}
                </label>
                <input
                  type="text"
                  value={draft.fontFamily}
                  onChange={(e) =>
                    setDraft({ ...draft, fontFamily: e.target.value })
                  }
                  className="w-full h-9 px-2.5 rounded-lg bg-[var(--velox-canvas)] border border-[var(--velox-border)] text-[12px] font-mono text-[var(--velox-ink)] outline-none focus:border-[var(--velox-accent)]/60 transition-colors"
                />
              </div>
              <div>
                <label className="block text-[11.5px] text-[var(--velox-ink-secondary)] mb-1">
                  {t("settings.fontSize", { size: draft.fontSize })}
                </label>
                <div className="flex items-center gap-1.5 h-9">
                  <button
                    type="button"
                    aria-label={t("settings.fontSize.decrease")}
                    onClick={() =>
                      setDraft({
                        ...draft,
                        fontSize: Math.max(10, draft.fontSize - 1),
                      })
                    }
                    className="h-9 w-9 rounded-lg bg-[var(--velox-elevated)] hover:bg-[var(--velox-hover)] active:scale-95 border border-[var(--velox-border)] text-[var(--velox-ink)] font-mono transition-all cursor-pointer"
                  >
                    -
                  </button>
                  <span className="flex-1 text-center font-mono text-[12.5px] tabular-nums text-[var(--velox-ink)]">
                    {draft.fontSize}
                  </span>
                  <button
                    type="button"
                    aria-label={t("settings.fontSize.increase")}
                    onClick={() =>
                      setDraft({
                        ...draft,
                        fontSize: Math.min(20, draft.fontSize + 1),
                      })
                    }
                    className="h-9 w-9 rounded-lg bg-[var(--velox-elevated)] hover:bg-[var(--velox-hover)] active:scale-95 border border-[var(--velox-border)] text-[var(--velox-ink)] font-mono transition-all cursor-pointer"
                  >
                    +
                  </button>
                </div>
              </div>
            </div>

            <div className="flex flex-wrap gap-1.5">
              {FONT_PRESETS.map((fp) => (
                <button
                  key={fp.label}
                  type="button"
                  onClick={() => setDraft({ ...draft, fontFamily: fp.value })}
                  className={`px-2 py-0.5 rounded-md text-[11px] border transition-colors cursor-pointer ${
                    draft.fontFamily === fp.value
                      ? "bg-[var(--velox-active)] border-[var(--velox-accent)]/45 text-[var(--velox-accent-soft)]"
                      : "bg-[var(--velox-canvas)]/80 border-[var(--velox-border-subtle)] text-[var(--velox-ink-soft)] hover:text-[var(--velox-ink)]"
                  }`}
                >
                  {fp.label}
                </button>
              ))}
            </div>

            <div
              className="px-3 py-2.5 rounded-lg bg-[var(--velox-canvas)] border border-[var(--velox-border-subtle)] text-[var(--velox-ink-secondary)] truncate"
              style={{
                fontFamily: draft.fontFamily,
                fontSize: `${draft.fontSize}px`,
              }}
            >
              <span className="text-[var(--velox-accent-soft)]">~/Projects/velox</span>{" "}
              <span className="text-[var(--velox-accent)]">❯</span> cargo test --release
            </div>

            <div className="flex items-center justify-between gap-4 px-3.5 py-2.5 rounded-xl bg-[var(--velox-canvas)]/80 border border-[var(--velox-border-subtle)]">
              <div>
                <div className="text-[12.5px] text-[var(--velox-ink)]">
                  {t("settings.animatedBg.title")}
                </div>
                <div className="text-[11.5px] text-[var(--velox-ink-soft)]">
                  {t("settings.animatedBg.desc")}
                </div>
              </div>
              <ToggleSwitch
                checked={draft.animatedBackgrounds}
                ariaLabel={t("settings.animatedBg.title")}
                onChange={(checked) =>
                  setDraft({ ...draft, animatedBackgrounds: checked })
                }
              />
            </div>

            {/* Theme selector */}
            <div className="pt-1">
              <div className="flex items-center justify-between gap-2 mb-2">
                <span className="inline-flex items-center gap-1.5 text-[12px] font-medium text-[var(--velox-ink-secondary)]">
                  <Palette className="w-3.5 h-3.5 text-[var(--velox-accent-soft)]" />
                  {t("settings.appearance")}
                </span>
                <div className="flex items-center gap-2">
                  <div
                    role="group"
                    aria-label={t("themes.colorMode")}
                    className="h-6 p-0.5 rounded-md bg-[var(--velox-canvas)] border border-[var(--velox-border)] inline-flex items-center"
                  >
                    <button
                      type="button"
                      onClick={() => onChangeColorMode("dark")}
                      aria-pressed={colorMode === "dark"}
                      className={`h-full px-1.5 rounded text-[10.5px] font-medium inline-flex items-center gap-1 transition-all cursor-pointer ${
                        colorMode === "dark"
                          ? "bg-[var(--velox-active)] text-[var(--velox-ink)]"
                          : "text-[var(--velox-ink-muted)] hover:text-[var(--velox-ink)]"
                      }`}
                    >
                      <Moon className="w-2.5 h-2.5" />
                      <span>{t("themes.dark")}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => onChangeColorMode("light")}
                      aria-pressed={colorMode === "light"}
                      className={`h-full px-1.5 rounded text-[10.5px] font-medium inline-flex items-center gap-1 transition-all cursor-pointer ${
                        colorMode === "light"
                          ? "bg-[var(--velox-active)] text-[var(--velox-ink)]"
                          : "text-[var(--velox-ink-muted)] hover:text-[var(--velox-ink)]"
                      }`}
                    >
                      <Sun className="w-2.5 h-2.5" />
                      <span>{t("themes.light")}</span>
                    </button>
                  </div>
                </div>
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-1.5">
                {THEME_OPTIONS.map((meta) => {
                  const active = themePreference === meta.id;
                  const swatches = colorMode === "light" ? meta.lightSwatches : meta.swatches;
                  const [bg, , accent, accentSoft] = swatches;
                  const label =
                    meta.id === "auto"
                      ? t("themes.label.auto")
                      : colorMode === "light"
                        ? (meta.lightLabel ?? meta.label)
                        : meta.label;
                  return (
                    <button
                      key={meta.id}
                      type="button"
                      onClick={() => onSelectTheme(meta.id)}
                      style={{
                        borderColor: active ? accent : "var(--velox-border-subtle)",
                      }}
                      className={`px-2.5 py-2 rounded-lg border text-left flex items-center gap-2 transition-all cursor-pointer ${
                        active
                          ? "bg-[var(--velox-active)] text-[var(--velox-ink)]"
                          : "bg-[var(--velox-canvas)]/80 hover:bg-[var(--velox-elevated)] text-[var(--velox-ink-secondary)]"
                      }`}
                    >
                      <span
                        className="w-5 h-5 rounded-md border border-[var(--velox-border-strong)] shrink-0 flex items-center justify-center"
                        style={{ backgroundColor: bg }}
                      >
                        {active ? (
                          <Check className="w-3 h-3" style={{ color: accent }} />
                        ) : (
                          <span className="flex gap-0.5">
                            <span
                              className="w-1.5 h-1.5 rounded-full"
                              style={{ backgroundColor: accent }}
                            />
                            <span
                              className="w-1.5 h-1.5 rounded-full"
                              style={{ backgroundColor: accentSoft }}
                            />
                          </span>
                        )}
                      </span>
                      <span className="text-[11.5px] font-medium truncate">
                        {label}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          </section>

          {/* Section 4: Team (Velox Online) */}
          <TeamSettingsSection
            value={teamDraft}
            teamStatus={team}
            validation={teamValidation}
            savedPeerNames={(config?.team?.peers ?? []).map((p) => p.name)}
            onTogglePeerFullControl={onTogglePeerFullControl}
            onChange={(nextTeam) => {
              setSaveError(null);
              setDraft({ ...draft, team: nextTeam });
            }}
          />
        </div>

        {/* Footer */}
        <div className="px-5 py-3 bg-[var(--velox-canvas)]/60 border-t border-[var(--velox-border-subtle)] flex items-center justify-between gap-3">
          {saveError || mcpPortError || !teamValidation.valid ? (
            <div className="min-w-0 text-[11.5px] text-[var(--velox-danger-text)] truncate">
              {saveError ?? mcpPortError ?? teamValidation.summaryError}
            </div>
          ) : (() => {
            const [tipBefore, tipAfter = ""] = t("settings.saveTip", { shortcut: "\0" }).split("\0");
            return (
              <span className="text-[11px] text-[var(--velox-ink-muted)] hidden sm:inline">
                {tipBefore}
                <span className="velox-kbd">Ctrl+S</span>
                {tipAfter}
              </span>
            );
          })()}
          <div className="flex items-center gap-2 shrink-0 ml-auto">
            <button
              type="button"
              onClick={onClose}
              className="h-8 px-3.5 rounded-lg text-[12.5px] text-[var(--velox-ink-secondary)] hover:text-[var(--velox-ink)] hover:bg-[var(--velox-hover)] transition-colors cursor-pointer"
            >
              {t("common.cancel")}
            </button>
            <button
              type="button"
              disabled={saving || !formValid}
              onClick={() => void handleSave()}
              className="h-8 px-4 rounded-lg bg-[var(--velox-accent)] hover:brightness-110 active:scale-[0.98] text-[var(--velox-accent-fg)] text-[12.5px] font-semibold transition-all cursor-pointer disabled:opacity-50"
            >
              {saving ? t("common.saving") : t("settings.saveChanges")}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
