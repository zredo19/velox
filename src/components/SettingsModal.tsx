import { useCallback, useEffect, useRef, useState } from "react";
import {
  Bell,
  BellOff,
  Check,
  Cpu,
  FolderOpen,
  Gauge,
  Keyboard,
  Palette,
  Server,
  Settings,
  SlidersHorizontal,
  Smartphone,
  Sparkles,
  Users,
  Volume2,
  VolumeX,
  X,
} from "lucide-react";
import { useT, type MessageKey } from "../i18n";
import { playCompletionSound } from "../lib/completionSound";
import { getErrorMessage } from "../lib/errors";
import { setShowAgentCrew, useShowAgentCrew } from "../lib/agentCrewPref";
import { DEFAULT_USAGE_CONFIG, veloxApi } from "../lib/tauri";
import { parsePeerInviteInput } from "../lib/teamInvite";
import { useBackdropClose } from "../lib/useBackdropClose";
import type { ColorMode, ThemePreference } from "../themes/types";
import type { SceneIntensity } from "../themes/sceneIntensity";
import type { TeamSnapshot, UsageDisplay, VeloxConfig } from "../types/ipc";
import { LanguagePicker } from "./LanguagePicker";
import { MobileSettingsSection } from "./mobile/MobileSettingsSection"; // Lane L
import { hasMobilePairingRequest } from "./mobile/mobileSettings"; // Lane L
import { ShortcutsContent } from "./ShortcutsModal";
import { ThemeGalleryContent } from "./ThemePickerModal";
import {
  DEFAULT_TEAM_CONFIG,
  TeamSettingsSection,
  validateTeamConfig,
} from "./team/TeamSettingsSection";
// == Lane I ==
import { OrchestrationSettingsSection } from "./changes/OrchestrationSettingsSection";

export type SettingsSectionId =
  | "general"
  | "appearance"
  | "sessions"
  | "mcp"
  | "team"
  | "mobile"
  | "usage"
  | "shortcuts";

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
  sceneIntensity?: SceneIntensity;
  onChangeSceneIntensity?: (value: SceneIntensity) => void;
  onOpenMcpDrawer?: () => void;
  onOpenUsage?: () => void;
  initialSection?: SettingsSectionId;
}

interface NavItem {
  id: SettingsSectionId;
  labelKey: MessageKey;
  icon: typeof Settings;
}

const SETTINGS_NAV: NavItem[] = [
  { id: "general", labelKey: "settings.nav.general", icon: Settings },
  { id: "appearance", labelKey: "settings.nav.appearance", icon: Palette },
  { id: "sessions", labelKey: "settings.nav.sessions", icon: Cpu },
  { id: "mcp", labelKey: "settings.nav.mcp", icon: Server },
  // == Lane K: Connectors nav item (1 line) ==
  { id: "team", labelKey: "settings.nav.team", icon: Users },
  { id: "mobile", labelKey: "mobile.title", icon: Smartphone }, // Lane L
  { id: "usage", labelKey: "settings.nav.usage", icon: Gauge },
  { id: "shortcuts", labelKey: "settings.nav.shortcuts", icon: Keyboard },
];

const SCROLLBACK_OPTIONS = [
  { label: "1 MB", bytes: 1 * 1024 * 1024 },
  { label: "2 MB", bytes: 2 * 1024 * 1024 },
  { label: "4 MB", bytes: 4 * 1024 * 1024 },
  { label: "8 MB", bytes: 8 * 1024 * 1024 },
];

const HIBERNATE_PRESETS = [0, 10, 20, 30, 60];

const USAGE_DISPLAY_OPTIONS: { value: UsageDisplay; labelKey: MessageKey }[] = [
  { value: "max", labelKey: "usage.display.max" },
  { value: "short", labelKey: "usage.display.short" },
  { value: "long", labelKey: "usage.display.long" },
];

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
      className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full border transition-colors duration-[var(--velox-dur-base)] cursor-pointer disabled:opacity-50 ${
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

function RestartNote({ label }: { label: string }) {
  return (
    <span className="inline-block text-[10.5px] text-[var(--velox-ink-muted)] mt-0.5">
      {label}
    </span>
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
  sceneIntensity = "balanced",
  onChangeSceneIntensity,
  onOpenMcpDrawer,
  onOpenUsage,
  initialSection = "general",
}: SettingsModalProps) {
  const t = useT();
  const showAgentCrew = useShowAgentCrew();
  const [section, setSection] = useState<SettingsSectionId>(initialSection);
  const [draft, setDraft] = useState<VeloxConfig | null>(config);
  const [mcpPortInput, setMcpPortInput] = useState<string>(
    config ? String(config.mcpGatewayPort) : "43111",
  );
  const [saveState, setSaveState] = useState<"idle" | "saving" | "saved">("idle");
  const [saveError, setSaveError] = useState<string | null>(null);
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const initializedOpenRef = useRef(false);
  const debounceTimerRef = useRef<number | undefined>(undefined);
  const savedBadgeTimerRef = useRef<number | undefined>(undefined);
  const pendingConfigRef = useRef<VeloxConfig | null>(null);
  const latestConfigRef = useRef(config);
  latestConfigRef.current = config;

  const persistNow = useCallback(
    async (next: VeloxConfig) => {
      window.clearTimeout(debounceTimerRef.current);
      pendingConfigRef.current = null;

      const teamCfg = next.team ?? DEFAULT_TEAM_CONFIG;
      const teamCheck = validateTeamConfig(teamCfg);
      if (!teamCheck.valid) {
        setSaveError(teamCheck.summaryError);
        return;
      }

      const normalizedTeam = {
        ...teamCfg,
        displayName: teamCfg.displayName.trim(),
        relayUrl: (teamCfg.relayUrl ?? "").trim(),
        peers: teamCfg.peers.map((p) => ({
          ...p,
          name: p.name.trim(),
          endpointId: parsePeerInviteInput(p.endpointId ?? "").endpointId,
        })),
      };

      const stored = latestConfigRef.current;
      const payload: VeloxConfig = {
        ...next,
        recentDirs: stored?.recentDirs ?? next.recentDirs,
        workspaces: stored?.workspaces ?? next.workspaces,
        team: normalizedTeam,
      };

      setSaveState("saving");
      setSaveError(null);
      try {
        await onSave(payload);
        setSaveState("saved");
        window.clearTimeout(savedBadgeTimerRef.current);
        savedBadgeTimerRef.current = window.setTimeout(() => setSaveState("idle"), 1800);
      } catch (err) {
        setSaveState("idle");
        setSaveError(getErrorMessage(err, t("settings.err.save")));
      }
    },
    [onSave, t],
  );

  const schedulePersist = useCallback(
    (next: VeloxConfig) => {
      pendingConfigRef.current = next;
      window.clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = window.setTimeout(() => {
        if (pendingConfigRef.current) {
          void persistNow(pendingConfigRef.current);
        }
      }, 450);
    },
    [persistNow],
  );

  const handleClose = useCallback(() => {
    window.clearTimeout(debounceTimerRef.current);
    if (pendingConfigRef.current) {
      const pending = pendingConfigRef.current;
      pendingConfigRef.current = null;
      void persistNow(pending);
    }
    onClose();
  }, [onClose, persistNow]);

  const backdropClose = useBackdropClose(handleClose);

  useEffect(() => {
    return () => {
      window.clearTimeout(debounceTimerRef.current);
      window.clearTimeout(savedBadgeTimerRef.current);
    };
  }, []);

  useEffect(() => {
    if (!open) {
      initializedOpenRef.current = false;
      return;
    }
    if (!config) return;
    if (!initializedOpenRef.current) {
      initializedOpenRef.current = true;
      setSection(hasMobilePairingRequest() ? "mobile" : initialSection);
      setDraft({
        ...config,
        usage: { ...DEFAULT_USAGE_CONFIG, ...config.usage },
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
      setSaveState("idle");
      requestAnimationFrame(() => dialogRef.current?.focus());
    }
  }, [open, config, initialSection]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        handleClose();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [open, handleClose]);

  if (!open || !draft) return null;

  const parsedMcpPort = Number(mcpPortInput.trim());
  const mcpPortValid =
    mcpPortInput.trim().length > 0 &&
    /^\d+$/.test(mcpPortInput.trim()) &&
    Number.isInteger(parsedMcpPort) &&
    parsedMcpPort >= 1024 &&
    parsedMcpPort <= 65535;
  const mcpPortError = mcpPortValid ? null : t("settings.err.mcpPort");

  const teamDraft = draft.team ?? DEFAULT_TEAM_CONFIG;
  const teamValidation = validateTeamConfig(teamDraft);
  const usageDraft = { ...DEFAULT_USAGE_CONFIG, ...draft.usage };
  const soundEnabled = draft.completionSound ?? true;
  const notificationsEnabled = draft.notifications ?? true;

  const updateImmediate = (patch: Partial<VeloxConfig>) => {
    const next = { ...draft, ...patch };
    setDraft(next);
    void persistNow(next);
  };

  const updateDebounced = (patch: Partial<VeloxConfig>) => {
    const next = { ...draft, ...patch };
    setDraft(next);
    schedulePersist(next);
  };

  const handleToggleSound = async (nextEnabled: boolean) => {
    setSaveError(null);
    const next = { ...draft, completionSound: nextEnabled };
    setDraft(next);
    if (onToggleCompletionSound) {
      setSaveState("saving");
      try {
        await onToggleCompletionSound(nextEnabled);
        setSaveState("saved");
        window.clearTimeout(savedBadgeTimerRef.current);
        savedBadgeTimerRef.current = window.setTimeout(() => setSaveState("idle"), 1800);
      } catch (err) {
        setDraft((prev) => (prev ? { ...prev, completionSound: !nextEnabled } : prev));
        setSaveState("idle");
        setSaveError(getErrorMessage(err, t("settings.err.sound")));
      }
    } else {
      void persistNow(next);
    }
  };

  const handlePickDefaultCwd = async () => {
    const selected = await veloxApi.pickDirectory(draft.defaultCwd);
    if (selected) {
      updateImmediate({ defaultCwd: selected });
    }
  };

  const activeNav = SETTINGS_NAV.find((n) => n.id === section) ?? SETTINGS_NAV[0];
  const footerError = saveError ?? mcpPortError ?? teamValidation.summaryError;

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
      <div className="w-full max-w-[780px] h-[min(640px,86vh)] bg-[var(--velox-modal-bg)] border border-[var(--velox-border-strong)] rounded-[var(--velox-radius-lg)] shadow-[var(--velox-shadow-modal)] flex flex-col overflow-hidden animate-velox-pop-in">
        {/* Header */}
        <div className="px-5 py-3 border-b border-[var(--velox-border-subtle)] flex items-center justify-between shrink-0">
          <div className="flex items-center gap-2">
            <Settings className="w-4 h-4 text-[var(--velox-accent-soft)]" />
            <h2
              id="velox-settings-title"
              className="text-[length:var(--velox-text-lg)] font-medium text-[var(--velox-ink)]"
            >
              {t("settings.title")}
            </h2>
          </div>
          <button
            type="button"
            onClick={handleClose}
            aria-label={t("settings.close")}
            className="h-7 w-7 flex items-center justify-center rounded-[var(--velox-radius-sm)] text-[var(--velox-ink-soft)] hover:text-[var(--velox-ink)] hover:bg-[var(--velox-hover)] transition-colors duration-[var(--velox-dur-fast)] cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Two-column body: fixed section navigation + scrollable section panel */}
        <div className="flex-1 flex min-h-0 overflow-hidden">
          <nav
            aria-label={t("settings.title")}
            role="tablist"
            aria-orientation="vertical"
            className="w-[188px] shrink-0 border-r border-[var(--velox-border-subtle)] bg-[var(--velox-canvas)]/45 p-2 space-y-0.5 overflow-y-auto"
          >
            {SETTINGS_NAV.map((item) => {
              const Icon = item.icon;
              const active = section === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setSection(item.id)}
                  className={`w-full px-2.5 py-2 rounded-[var(--velox-radius-md)] text-left text-[length:var(--velox-text-sm)] font-medium flex items-center gap-2.5 transition-colors duration-[var(--velox-dur-fast)] cursor-pointer ${
                    active
                      ? "bg-[var(--velox-active)] text-[var(--velox-ink)]"
                      : "text-[var(--velox-ink-secondary)] hover:text-[var(--velox-ink)] hover:bg-[var(--velox-hover)]"
                  }`}
                >
                  <Icon
                    className={`w-3.5 h-3.5 shrink-0 ${
                      active ? "text-[var(--velox-accent-soft)]" : "text-[var(--velox-ink-muted)]"
                    }`}
                  />
                  <span className="truncate">{t(item.labelKey)}</span>
                </button>
              );
            })}
          </nav>

          <div
            role="tabpanel"
            aria-label={t(activeNav.labelKey)}
            className="flex-1 overflow-y-auto p-5 space-y-5"
          >
            <div className="pb-2 border-b border-[var(--velox-border-subtle)]">
              <h3 className="text-[length:var(--velox-text-lg)] font-medium text-[var(--velox-ink)]">
                {t(activeNav.labelKey)}
              </h3>
            </div>

            {section === "general" && (
              <div className="space-y-4">
                <div className="px-3.5 py-2.5 rounded-[var(--velox-radius-md)] bg-[var(--velox-canvas)]/80 border border-[var(--velox-border-subtle)]">
                  <LanguagePicker />
                </div>

                {/* Sound */}
                <div className="flex items-center justify-between gap-3 px-3.5 py-2.5 rounded-[var(--velox-radius-md)] bg-[var(--velox-canvas)]/80 border border-[var(--velox-border-subtle)]">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <span
                      className={`h-8 w-8 rounded-[var(--velox-radius-md)] border flex items-center justify-center shrink-0 ${
                        soundEnabled
                          ? "bg-[var(--velox-accent)]/15 border-[var(--velox-accent)]/35 text-[var(--velox-accent-soft)]"
                          : "bg-[var(--velox-tint-subtle)] border-[var(--velox-border)] text-[var(--velox-ink-muted)]"
                      }`}
                    >
                      {soundEnabled ? <Volume2 className="w-4 h-4" /> : <VolumeX className="w-4 h-4" />}
                    </span>
                    <div className="min-w-0">
                      <div className="text-[length:var(--velox-text-md)] text-[var(--velox-ink)]">
                        {t("settings.sound.title")}
                      </div>
                      <div className="text-[length:var(--velox-text-xs)] text-[var(--velox-ink-soft)] truncate">
                        {soundEnabled ? t("settings.sound.onDesc") : t("settings.sound.offDesc")}
                      </div>
                    </div>
                  </div>
                  <div className="flex items-center gap-2.5 shrink-0">
                    <button
                      type="button"
                      onClick={() => playCompletionSound(true)}
                      title={t("settings.sound.testTooltip")}
                      className="h-7 px-2.5 rounded-[var(--velox-radius-sm)] bg-[var(--velox-elevated)] hover:bg-[var(--velox-hover)] border border-[var(--velox-border)] text-[length:var(--velox-text-xs)] text-[var(--velox-ink-secondary)] hover:text-[var(--velox-ink)] inline-flex items-center gap-1 transition-colors duration-[var(--velox-dur-fast)] cursor-pointer"
                    >
                      <Volume2 className="w-3 h-3" />
                      <span>{t("settings.sound.test")}</span>
                    </button>
                    <ToggleSwitch
                      checked={soundEnabled}
                      ariaLabel={t("settings.sound.title")}
                      onChange={(next) => void handleToggleSound(next)}
                    />
                  </div>
                </div>

                {/* Desktop notifications */}
                <div className="flex items-center justify-between gap-3 px-3.5 py-2.5 rounded-[var(--velox-radius-md)] bg-[var(--velox-canvas)]/80 border border-[var(--velox-border-subtle)]">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <span
                      className={`h-8 w-8 rounded-[var(--velox-radius-md)] border flex items-center justify-center shrink-0 ${
                        notificationsEnabled
                          ? "bg-[var(--velox-accent)]/15 border-[var(--velox-accent)]/35 text-[var(--velox-accent-soft)]"
                          : "bg-[var(--velox-tint-subtle)] border-[var(--velox-border)] text-[var(--velox-ink-muted)]"
                      }`}
                    >
                      {notificationsEnabled ? <Bell className="w-4 h-4" /> : <BellOff className="w-4 h-4" />}
                    </span>
                    <div className="min-w-0">
                      <div className="text-[length:var(--velox-text-md)] text-[var(--velox-ink)]">
                        {t("settings.notify.title")}
                      </div>
                      <div className="text-[length:var(--velox-text-xs)] text-[var(--velox-ink-soft)]">
                        {notificationsEnabled
                          ? t("settings.notify.onDesc")
                          : t("settings.notify.offDesc")}
                      </div>
                    </div>
                  </div>
                  <ToggleSwitch
                    checked={notificationsEnabled}
                    ariaLabel={t("settings.notify.title")}
                    onChange={(next) => updateImmediate({ notifications: next })}
                  />
                </div>

                {/* Default project folder */}
                <div>
                  <label className="block text-[length:var(--velox-text-sm)] text-[var(--velox-ink-secondary)] mb-1.5">
                    {t("settings.defaultCwd")}
                  </label>
                  <div className="flex gap-2">
                    <input
                      type="text"
                      value={draft.defaultCwd}
                      onChange={(e) => updateDebounced({ defaultCwd: e.target.value })}
                      onBlur={() => void persistNow(draft)}
                      className="flex-1 h-9 px-2.5 rounded-[var(--velox-radius-md)] bg-[var(--velox-canvas)] border border-[var(--velox-border)] text-[length:var(--velox-text-sm)] font-mono text-[var(--velox-ink)] focus:border-[var(--velox-accent)]/60 transition-colors"
                    />
                    <button
                      type="button"
                      onClick={() => void handlePickDefaultCwd()}
                      className="h-9 px-3 rounded-[var(--velox-radius-md)] bg-[var(--velox-elevated)] hover:bg-[var(--velox-hover)] active:scale-[0.97] border border-[var(--velox-border)] text-[length:var(--velox-text-sm)] text-[var(--velox-ink)] inline-flex items-center gap-1.5 transition-colors duration-[var(--velox-dur-fast)] cursor-pointer"
                    >
                      <FolderOpen className="w-3.5 h-3.5 text-[var(--velox-ink-secondary)]" />
                      <span>{t("settings.browse")}</span>
                    </button>
                  </div>
                </div>
              </div>
            )}

            {section === "appearance" && (
              <div className="space-y-6">
                {/* Shared theme gallery from ThemePickerModal (single source of truth) */}
                <ThemeGalleryContent
                  selected={themePreference}
                  colorMode={colorMode}
                  animatedBackgrounds={draft.animatedBackgrounds}
                  onSelectTheme={onSelectTheme}
                  onChangeColorMode={onChangeColorMode}
                  onToggleAnimated={() =>
                    updateImmediate({ animatedBackgrounds: !draft.animatedBackgrounds })
                  }
                  sceneIntensity={sceneIntensity}
                  onChangeSceneIntensity={(val) => onChangeSceneIntensity?.(val)}
                  showHeaderControls
                />

                {/* AgentCrew footer mascots toggle (on by default) */}
                <div className="flex items-center justify-between gap-4 px-3.5 py-2.5 rounded-[var(--velox-radius-md)] bg-[var(--velox-canvas)]/80 border border-[var(--velox-border-subtle)]">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <span className="h-8 w-8 rounded-[var(--velox-radius-md)] bg-[var(--velox-accent)]/12 border border-[var(--velox-accent)]/25 flex items-center justify-center shrink-0 text-[var(--velox-accent-soft)]">
                      <Sparkles className="w-4 h-4" />
                    </span>
                    <div className="min-w-0">
                      <div className="text-[length:var(--velox-text-md)] text-[var(--velox-ink)]">
                        {t("settings.agentCrew.title")}
                      </div>
                      <div className="text-[length:var(--velox-text-xs)] text-[var(--velox-ink-soft)]">
                        {t("settings.agentCrew.desc")}
                      </div>
                    </div>
                  </div>
                  <ToggleSwitch
                    checked={showAgentCrew}
                    ariaLabel={t("settings.agentCrew.title")}
                    onChange={setShowAgentCrew}
                  />
                </div>

                {/* Terminal font settings */}
                <div className="space-y-3 pt-4 border-t border-[var(--velox-border-subtle)]">
                  <h4 className="text-[length:var(--velox-text-sm)] font-medium text-[var(--velox-ink)]">
                    {t("settings.section.terminalFont")}
                  </h4>
                  <div className="grid grid-cols-3 gap-2.5">
                    <div className="col-span-2">
                      <label className="block text-[length:var(--velox-text-xs)] text-[var(--velox-ink-secondary)] mb-1">
                        {t("settings.fontFamily")}
                      </label>
                      <input
                        type="text"
                        value={draft.fontFamily}
                        onChange={(e) => updateDebounced({ fontFamily: e.target.value })}
                        onBlur={() => void persistNow(draft)}
                        className="w-full h-9 px-2.5 rounded-[var(--velox-radius-md)] bg-[var(--velox-canvas)] border border-[var(--velox-border)] text-[length:var(--velox-text-sm)] font-mono text-[var(--velox-ink)] focus:border-[var(--velox-accent)]/60 transition-colors"
                      />
                    </div>
                    <div>
                      <label className="block text-[length:var(--velox-text-xs)] text-[var(--velox-ink-secondary)] mb-1">
                        {t("settings.fontSize", { size: draft.fontSize })}
                      </label>
                      <div className="flex items-center gap-1.5 h-9">
                        <button
                          type="button"
                          aria-label={t("settings.fontSize.decrease")}
                          onClick={() =>
                            updateImmediate({ fontSize: Math.max(10, draft.fontSize - 1) })
                          }
                          className="h-9 w-9 rounded-[var(--velox-radius-md)] bg-[var(--velox-elevated)] hover:bg-[var(--velox-hover)] active:scale-95 border border-[var(--velox-border)] text-[var(--velox-ink)] font-mono transition-colors cursor-pointer"
                        >
                          -
                        </button>
                        <span className="flex-1 text-center font-mono text-[length:var(--velox-text-md)] tabular-nums text-[var(--velox-ink)]">
                          {draft.fontSize}
                        </span>
                        <button
                          type="button"
                          aria-label={t("settings.fontSize.increase")}
                          onClick={() =>
                            updateImmediate({ fontSize: Math.min(20, draft.fontSize + 1) })
                          }
                          className="h-9 w-9 rounded-[var(--velox-radius-md)] bg-[var(--velox-elevated)] hover:bg-[var(--velox-hover)] active:scale-95 border border-[var(--velox-border)] text-[var(--velox-ink)] font-mono transition-colors cursor-pointer"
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
                        onClick={() => updateImmediate({ fontFamily: fp.value })}
                        className={`px-2.5 py-1 rounded-[var(--velox-radius-sm)] text-[length:var(--velox-text-xs)] border transition-colors duration-[var(--velox-dur-fast)] cursor-pointer ${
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
                    className="px-3 py-2.5 rounded-[var(--velox-radius-md)] bg-[var(--velox-canvas)] border border-[var(--velox-border-subtle)] text-[var(--velox-ink-secondary)] truncate"
                    style={{
                      fontFamily: draft.fontFamily,
                      fontSize: `${draft.fontSize}px`,
                    }}
                  >
                    <span className="text-[var(--velox-accent-soft)]">~/Projects/velox</span>{" "}
                    <span className="text-[var(--velox-accent)]">❯</span> cargo test --release
                  </div>
                </div>
              </div>
            )}

            {section === "sessions" && (
              <div className="space-y-4">
                <div className="flex items-center justify-between gap-4 px-3.5 py-2.5 rounded-[var(--velox-radius-md)] bg-[var(--velox-canvas)]/80 border border-[var(--velox-border-subtle)]">
                  <div>
                    <div className="text-[length:var(--velox-text-md)] text-[var(--velox-ink)]">
                      {t("settings.lazyRestore.title")}
                    </div>
                    <div className="text-[length:var(--velox-text-xs)] text-[var(--velox-ink-soft)]">
                      {t("settings.lazyRestore.desc")}
                    </div>
                    <RestartNote label={t("settings.requiresRestart")} />
                  </div>
                  <ToggleSwitch
                    checked={draft.lazyRestoreOnStartup}
                    ariaLabel={t("settings.lazyRestore.title")}
                    onChange={(checked) => updateImmediate({ lazyRestoreOnStartup: checked })}
                  />
                </div>

                <div>
                  <div className="flex items-center justify-between mb-1.5">
                    <span className="text-[length:var(--velox-text-sm)] text-[var(--velox-ink-secondary)]">
                      {t("settings.hibernate.title")}
                    </span>
                    <span className="text-[length:var(--velox-text-xs)] font-mono tabular-nums text-[var(--velox-ink-soft)]">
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
                        onClick={() => updateImmediate({ autoHibernateMinutes: mins })}
                        className={`flex-1 h-8 rounded-[var(--velox-radius-md)] text-[length:var(--velox-text-sm)] font-mono border transition-colors duration-[var(--velox-dur-fast)] cursor-pointer ${
                          draft.autoHibernateMinutes === mins
                            ? "bg-[var(--velox-active)] border-[var(--velox-accent)]/50 text-[var(--velox-accent-soft)]"
                            : "bg-[var(--velox-canvas)]/80 border-[var(--velox-border-subtle)] text-[var(--velox-ink-soft)] hover:text-[var(--velox-ink)] hover:border-[var(--velox-border-strong)]"
                        }`}
                      >
                        {mins === 0
                          ? t("settings.hibernate.off")
                          : t("settings.hibernate.minutesShort", { n: mins })}
                      </button>
                    ))}
                  </div>
                </div>

                <div>
                  <div className="flex items-center justify-between mb-1.5">
                    <div>
                      <span className="text-[length:var(--velox-text-sm)] text-[var(--velox-ink-secondary)]">
                        {t("settings.scrollback.title")}
                      </span>
                      <span className="ml-2 text-[10.5px] text-[var(--velox-ink-muted)]">
                        · {t("settings.appliesNewSessions")}
                      </span>
                    </div>
                    <span className="text-[length:var(--velox-text-xs)] font-mono tabular-nums text-[var(--velox-ink-soft)]">
                      {Math.round(draft.scrollbackBytes / (1024 * 1024))} MB
                    </span>
                  </div>
                  <div className="grid grid-cols-4 gap-1.5">
                    {SCROLLBACK_OPTIONS.map((opt) => (
                      <button
                        key={opt.bytes}
                        type="button"
                        onClick={() => updateImmediate({ scrollbackBytes: opt.bytes })}
                        className={`h-8 rounded-[var(--velox-radius-md)] text-[length:var(--velox-text-sm)] font-mono border transition-colors duration-[var(--velox-dur-fast)] cursor-pointer ${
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

                {/* == Lane I2: Agent orchestration == */}
                <OrchestrationSettingsSection
                  value={draft.orchestration}
                  onChange={(orchestration) => updateImmediate({ orchestration })}
                />
              </div>
            )}

            {section === "mcp" && (
              <div className="space-y-4">
                <div className="flex items-center justify-between gap-4 px-3.5 py-2.5 rounded-[var(--velox-radius-md)] bg-[var(--velox-canvas)]/80 border border-[var(--velox-border-subtle)]">
                  <div>
                    <div className="text-[length:var(--velox-text-md)] text-[var(--velox-ink)]">
                      {t("settings.mcp.enable")}
                    </div>
                    <div className="text-[length:var(--velox-text-xs)] text-[var(--velox-ink-soft)]">
                      {t("settings.mcp.enableDesc")}
                    </div>
                    <RestartNote label={t("settings.requiresRestart")} />
                  </div>
                  <ToggleSwitch
                    checked={draft.mcpGatewayEnabled}
                    ariaLabel={t("settings.mcp.enable")}
                    onChange={(checked) => updateImmediate({ mcpGatewayEnabled: checked })}
                  />
                </div>

                <div className="grid grid-cols-3 gap-2.5">
                  <div>
                    <label className="block text-[length:var(--velox-text-xs)] text-[var(--velox-ink-secondary)] mb-1">
                      {t("settings.mcp.port")}
                    </label>
                    <input
                      type="text"
                      inputMode="numeric"
                      value={mcpPortInput}
                      onChange={(e) => {
                        const nextStr = e.target.value;
                        if (!/^\d*$/.test(nextStr)) return;
                        setMcpPortInput(nextStr);
                        setSaveError(null);
                        const n = Number(nextStr);
                        if (nextStr.length > 0 && Number.isInteger(n) && n >= 1024 && n <= 65535) {
                          updateDebounced({ mcpGatewayPort: n });
                        }
                      }}
                      className={`w-full h-9 px-2.5 rounded-[var(--velox-radius-md)] bg-[var(--velox-canvas)] border text-[length:var(--velox-text-md)] font-mono tabular-nums text-[var(--velox-ink)] focus:border-[var(--velox-accent)]/60 transition-colors ${
                        mcpPortError
                          ? "border-[var(--velox-danger-border)]"
                          : "border-[var(--velox-border)]"
                      }`}
                    />
                  </div>
                  <div className="col-span-2">
                    <label className="block text-[length:var(--velox-text-xs)] text-[var(--velox-ink-secondary)] mb-1">
                      {t("settings.mcp.backendsPath")}
                    </label>
                    <input
                      type="text"
                      value={draft.mcpBackendsPath}
                      onChange={(e) => updateDebounced({ mcpBackendsPath: e.target.value })}
                      onBlur={() => void persistNow(draft)}
                      className="w-full h-9 px-2.5 rounded-[var(--velox-radius-md)] bg-[var(--velox-canvas)] border border-[var(--velox-border)] text-[length:var(--velox-text-sm)] font-mono text-[var(--velox-ink)] focus:border-[var(--velox-accent)]/60 transition-colors"
                    />
                  </div>
                </div>
                {mcpPortError ? (
                  <div className="text-[length:var(--velox-text-xs)] text-[var(--velox-danger-text)]">
                    {mcpPortError}
                  </div>
                ) : (
                  <RestartNote label={t("settings.requiresRestart")} />
                )}

                {onOpenMcpDrawer && (
                  <div className="pt-2">
                    <button
                      type="button"
                      onClick={() => {
                        handleClose();
                        onOpenMcpDrawer();
                      }}
                      className="h-8 px-3 rounded-[var(--velox-radius-md)] bg-[var(--velox-elevated)] hover:bg-[var(--velox-hover)] border border-[var(--velox-border)] text-[length:var(--velox-text-sm)] text-[var(--velox-ink)] inline-flex items-center gap-2 transition-colors duration-[var(--velox-dur-fast)] cursor-pointer"
                    >
                      <Server className="w-3.5 h-3.5 text-[var(--velox-accent-soft)]" />
                      <span>{t("settings.mcp.openDrawer")}</span>
                    </button>
                  </div>
                )}
              </div>
            )}

            {/* == Lane K: Connectors settings section (1 line) == */}

            {section === "team" && (
              <TeamSettingsSection
                embedded
                value={teamDraft}
                teamStatus={team}
                validation={teamValidation}
                savedPeerNames={(config?.team?.peers ?? []).map((p) => p.name)}
                onTogglePeerFullControl={onTogglePeerFullControl}
                onChange={(nextTeam) => {
                  setSaveError(null);
                  const next = { ...draft, team: nextTeam };
                  setDraft(next);
                  const check = validateTeamConfig(nextTeam);
                  if (check.valid) {
                    schedulePersist(next);
                  }
                }}
              />
            )}

            {/* == Lane L: Mobile settings section == */}
            {section === "mobile" && (
              <MobileSettingsSection
                config={config}
                onSave={onSave}
                onApplied={(mobile) => setDraft((prev) => (prev ? { ...prev, mobile } : prev))}
              />
            )}

            {section === "usage" && (
              <div className="space-y-4">
                <p className="text-[length:var(--velox-text-sm)] text-[var(--velox-ink-soft)]">
                  {t("settings.usage.summary")}
                </p>

                <div className="flex items-center justify-between gap-4 px-3.5 py-2.5 rounded-[var(--velox-radius-md)] bg-[var(--velox-canvas)]/80 border border-[var(--velox-border-subtle)]">
                  <div className="text-[length:var(--velox-text-md)] text-[var(--velox-ink)]">
                    {t("usage.showMeters")}
                  </div>
                  <ToggleSwitch
                    checked={usageDraft.enabled}
                    ariaLabel={t("usage.showMeters.aria")}
                    onChange={(enabled) =>
                      updateImmediate({ usage: { ...usageDraft, enabled } })
                    }
                  />
                </div>

                <div className="flex items-center justify-between gap-4 px-3.5 py-2.5 rounded-[var(--velox-radius-md)] bg-[var(--velox-canvas)]/80 border border-[var(--velox-border-subtle)]">
                  <div className="text-[length:var(--velox-text-md)] text-[var(--velox-ink)]">
                    {t("usage.showPercent")}
                  </div>
                  <ToggleSwitch
                    checked={usageDraft.showPercent}
                    ariaLabel={t("usage.showPercent.aria")}
                    onChange={(showPercent) =>
                      updateImmediate({ usage: { ...usageDraft, showPercent } })
                    }
                  />
                </div>

                <div>
                  <div className="text-[length:var(--velox-text-sm)] text-[var(--velox-ink-secondary)] mb-1.5">
                    {t("usage.window")}
                  </div>
                  <div className="grid grid-cols-3 gap-1.5">
                    {USAGE_DISPLAY_OPTIONS.map((opt) => (
                      <button
                        key={opt.value}
                        type="button"
                        onClick={() =>
                          updateImmediate({ usage: { ...usageDraft, display: opt.value } })
                        }
                        className={`h-8 rounded-[var(--velox-radius-md)] text-[length:var(--velox-text-sm)] border transition-colors duration-[var(--velox-dur-fast)] cursor-pointer ${
                          usageDraft.display === opt.value
                            ? "bg-[var(--velox-active)] border-[var(--velox-accent)]/50 text-[var(--velox-accent-soft)]"
                            : "bg-[var(--velox-canvas)]/80 border-[var(--velox-border-subtle)] text-[var(--velox-ink-soft)] hover:text-[var(--velox-ink)]"
                        }`}
                      >
                        {t(opt.labelKey)}
                      </button>
                    ))}
                  </div>
                </div>

                {onOpenUsage && (
                  <div className="pt-2">
                    <button
                      type="button"
                      onClick={() => {
                        handleClose();
                        onOpenUsage();
                      }}
                      className="h-8 px-3 rounded-[var(--velox-radius-md)] bg-[var(--velox-elevated)] hover:bg-[var(--velox-hover)] border border-[var(--velox-border)] text-[length:var(--velox-text-sm)] text-[var(--velox-ink)] inline-flex items-center gap-2 transition-colors duration-[var(--velox-dur-fast)] cursor-pointer"
                    >
                      <SlidersHorizontal className="w-3.5 h-3.5 text-[var(--velox-accent-soft)]" />
                      <span>{t("settings.usage.openAdvanced")}</span>
                    </button>
                  </div>
                )}
              </div>
            )}

            {section === "shortcuts" && <ShortcutsContent />}
          </div>
        </div>

        {/* Footer: instant-apply live status + Close */}
        <div className="px-5 py-2.5 bg-[var(--velox-canvas)]/60 border-t border-[var(--velox-border-subtle)] flex items-center justify-between gap-3 shrink-0">
          <div className="min-w-0 flex items-center gap-2 text-[length:var(--velox-text-xs)]">
            {footerError ? (
              <span className="text-[var(--velox-danger-text)] truncate">{footerError}</span>
            ) : saveState === "saving" ? (
              <span className="text-[var(--velox-ink-muted)]">{t("common.saving")}</span>
            ) : saveState === "saved" ? (
              <span className="inline-flex items-center gap-1 text-[var(--velox-success-text)]">
                <Check className="w-3.5 h-3.5" />
                <span>{t("settings.autoSaved")}</span>
              </span>
            ) : (
              <span className="text-[var(--velox-ink-muted)]">
                {t("settings.appliesInstantly")}
              </span>
            )}
          </div>
          <button
            type="button"
            onClick={handleClose}
            className="h-7 px-3.5 rounded-[var(--velox-radius-md)] bg-[var(--velox-elevated)] hover:bg-[var(--velox-hover)] border border-[var(--velox-border)] text-[length:var(--velox-text-sm)] font-medium text-[var(--velox-ink)] transition-colors duration-[var(--velox-dur-fast)] cursor-pointer shrink-0"
          >
            {t("common.close")}
          </button>
        </div>
      </div>
    </div>
  );
}
