import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Bell,
  BellOff,
  Check,
  Clock,
  Cpu,
  FolderOpen,
  Gauge,
  GitPullRequest,
  History,
  Info,
  Keyboard,
  Languages,
  Moon,
  Network,
  Palette,
  Plug,
  Percent,
  Power,
  Search,
  Server,
  Settings,
  SlidersHorizontal,
  Smartphone,
  Sparkles,
  Type,
  Users,
  Volume2,
  VolumeX,
  X,
} from "lucide-react";
import {
  LOCALE_OPTIONS,
  setLocalePreference,
  useLocalePreference,
  useT,
  type LocalePreference,
  type MessageKey,
} from "../i18n";
import { playCompletionSound } from "../lib/completionSound";
import { openConnectorsPanel } from "../lib/connectors";
import { getErrorMessage } from "../lib/errors";
import { setShowAgentCrew, useShowAgentCrew } from "../lib/agentCrewPref";
import { DEFAULT_USAGE_CONFIG, veloxApi } from "../lib/tauri";
import { parsePeerInviteInput } from "../lib/teamInvite";
import type { ColorMode, ThemePreference } from "../themes/types";
import type { SceneIntensity } from "../themes/sceneIntensity";
import type { SessionRecord, TeamSnapshot, UsageDisplay, VeloxConfig } from "../types/ipc";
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
// == Lane S ==
import { HIBERNATE_PRESETS } from "../lib/keepAwakeModel";
import {
  SETTINGS_INDEX,
  filterSettings,
  nextSectionId,
  type PortableUiPrefs,
  type PortableUsageSettings,
  type SettingSearchMatch,
  type SettingsSectionId,
} from "../lib/settingsSearch";
import { Badge, IconButton, ModalShell } from "./ui";
import { AboutSettingsSection } from "./settings/AboutSettingsSection";
import { KeepAwakeSettings } from "./settings/KeepAwakeSettings";
import { VeloxLogo } from "./icons/AgentIcons";
import {
  SegmentedControl,
  SettingGroup,
  SettingRow,
  SettingSectionHeader,
  ToggleSwitch,
} from "./settings/SettingRow";
import { SettingsSearchResults } from "./settings/SettingsSearchResults";

export type { SettingsSectionId };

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
  /** Local sessions, for the always-awake list (Lane S). */
  sessions?: readonly SessionRecord[];
}

const NO_SESSIONS: readonly SessionRecord[] = [];

interface NavItem {
  id: SettingsSectionId;
  labelKey: MessageKey;
  descKey: MessageKey;
  icon: typeof Settings;
}

const SETTINGS_NAV: NavItem[] = [
  { id: "general", labelKey: "settings.nav.general", descKey: "settings.sectionDesc.general", icon: Settings },
  { id: "appearance", labelKey: "settings.nav.appearance", descKey: "settings.sectionDesc.appearance", icon: Palette },
  { id: "sessions", labelKey: "settings.nav.sessions", descKey: "settings.sectionDesc.sessions", icon: Cpu },
  { id: "mcp", labelKey: "settings.nav.mcp", descKey: "settings.sectionDesc.mcp", icon: Server },
  { id: "team", labelKey: "settings.nav.team", descKey: "settings.sectionDesc.team", icon: Users },
  { id: "mobile", labelKey: "mobile.title", descKey: "settings.sectionDesc.mobile", icon: Smartphone }, // Lane L
  { id: "usage", labelKey: "settings.nav.usage", descKey: "settings.sectionDesc.usage", icon: Gauge },
  { id: "shortcuts", labelKey: "settings.nav.shortcuts", descKey: "settings.sectionDesc.shortcuts", icon: Keyboard },
  { id: "about", labelKey: "settings.nav.about", descKey: "settings.sectionDesc.about", icon: Info }, // == Lane S ==
];

const NAV_IDS = SETTINGS_NAV.map((n) => n.id);
const NAV_BY_ID = new Map(SETTINGS_NAV.map((n) => [n.id, n]));

const SCROLLBACK_OPTIONS = [
  { label: "1 MB", bytes: 1 * 1024 * 1024 },
  { label: "2 MB", bytes: 2 * 1024 * 1024 },
  { label: "4 MB", bytes: 4 * 1024 * 1024 },
  { label: "8 MB", bytes: 8 * 1024 * 1024 },
];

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
  sessions = NO_SESSIONS,
}: SettingsModalProps) {
  const t = useT();
  const localePref = useLocalePreference();
  const showAgentCrew = useShowAgentCrew();
  const [section, setSection] = useState<SettingsSectionId>(initialSection);
  const [draft, setDraft] = useState<VeloxConfig | null>(config);
  const [mcpPortInput, setMcpPortInput] = useState<string>(
    config ? String(config.mcpGatewayPort) : "43111",
  );
  const [saveState, setSaveState] = useState<"idle" | "saving" | "saved">("idle");
  const [saveError, setSaveError] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState<string>("");
  const [searchIndex, setSearchIndex] = useState<number>(0);
  const [highlightedId, setHighlightedId] = useState<string | null>(null);

  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const initializedOpenRef = useRef(false);
  const debounceTimerRef = useRef<number | undefined>(undefined);
  const savedBadgeTimerRef = useRef<number | undefined>(undefined);
  const highlightTimerRef = useRef<number | undefined>(undefined);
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

  useEffect(() => {
    return () => {
      window.clearTimeout(debounceTimerRef.current);
      window.clearTimeout(savedBadgeTimerRef.current);
      window.clearTimeout(highlightTimerRef.current);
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
      setSearchQuery("");
      setSearchIndex(0);
      setHighlightedId(null);
    }
  }, [open, config, initialSection]);

  const trimmedQuery = searchQuery.trim();
  const isSearching = trimmedQuery.length > 0;

  const searchMatches = useMemo(() => {
    if (!isSearching) return [];
    return filterSettings(
      SETTINGS_INDEX,
      trimmedQuery,
      (key) => t(key as MessageKey),
      (sec) => {
        const nav = NAV_BY_ID.get(sec);
        return nav ? t(nav.labelKey) : sec;
      },
    );
  }, [isSearching, trimmedQuery, t]);

  const matchCountBySection = useMemo(() => {
    const counts = new Map<SettingsSectionId, number>();
    for (const m of searchMatches) {
      counts.set(m.entry.section, (counts.get(m.entry.section) ?? 0) + 1);
    }
    return counts;
  }, [searchMatches]);

  useEffect(() => {
    setSearchIndex(0);
  }, [trimmedQuery]);

  const jumpToSetting = useCallback((match: SettingSearchMatch) => {
    setSearchQuery("");
    setSection(match.entry.section);
    setHighlightedId(match.entry.id);
    window.clearTimeout(highlightTimerRef.current);
    highlightTimerRef.current = window.setTimeout(() => setHighlightedId(null), 1900);
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        const target = panelRef.current?.querySelector<HTMLElement>(
          `[data-setting-id="${match.entry.id}"]`,
        );
        target?.scrollIntoView({ behavior: "smooth", block: "center" });
      });
    });
  }, []);

  // Capture Ctrl+F inside Settings to focus search, and Escape to clear search before closing.
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "f") {
        e.preventDefault();
        e.stopPropagation();
        searchInputRef.current?.focus();
        searchInputRef.current?.select();
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        if (searchQuery.trim().length > 0) {
          setSearchQuery("");
          searchInputRef.current?.focus();
        } else {
          handleClose();
        }
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [open, searchQuery, handleClose]);

  const handleNavKeyDown = (e: React.KeyboardEvent<HTMLElement>) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const next = nextSectionId(NAV_IDS, section, e.key === "ArrowDown" ? 1 : -1);
      setSection(next);
      setSearchQuery("");
      requestAnimationFrame(() => {
        const tab = document.querySelector<HTMLButtonElement>(`[data-settings-tab="${next}"]`);
        tab?.focus();
      });
    } else if (e.key === "Home") {
      e.preventDefault();
      setSection(NAV_IDS[0]);
      setSearchQuery("");
    } else if (e.key === "End") {
      e.preventDefault();
      setSection(NAV_IDS[NAV_IDS.length - 1]);
      setSearchQuery("");
    }
  };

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

  const handleImportSettings = async (
    configPatch: Partial<VeloxConfig>,
    usagePatch: Partial<PortableUsageSettings>,
    uiPatch: PortableUiPrefs,
  ) => {
    const nextUsage = { ...usageDraft, ...usagePatch };
    const next: VeloxConfig = {
      ...draft,
      ...configPatch,
      usage: nextUsage,
    };
    setDraft(next);
    if (configPatch.mcpGatewayPort !== undefined) {
      setMcpPortInput(String(configPatch.mcpGatewayPort));
    }
    if (uiPatch.language) {
      setLocalePreference(uiPatch.language as LocalePreference);
    }
    if (uiPatch.theme) {
      onSelectTheme(uiPatch.theme as ThemePreference);
    }
    if (uiPatch.colorMode) {
      onChangeColorMode(uiPatch.colorMode);
    }
    if (uiPatch.sceneIntensity && onChangeSceneIntensity) {
      onChangeSceneIntensity(uiPatch.sceneIntensity);
    }
    if (uiPatch.showAgentCrew !== undefined) {
      setShowAgentCrew(uiPatch.showAgentCrew);
    }
    await persistNow(next);
  };

  const activeNav = NAV_BY_ID.get(section) ?? SETTINGS_NAV[0];
  const footerError = saveError ?? mcpPortError ?? teamValidation.summaryError;

  const searchBox = (
    <div className="relative flex items-center w-[220px] sm:w-[280px]">
      <Search
        aria-hidden="true"
        className="pointer-events-none absolute left-2.5 w-3.5 h-3.5 text-[var(--velox-ink-muted)]"
      />
      <input
        ref={searchInputRef}
        type="text"
        value={searchQuery}
        onChange={(e) => setSearchQuery(e.target.value)}
        onKeyDown={(e) => {
          if (!isSearching) return;
          if (e.key === "ArrowDown") {
            e.preventDefault();
            if (searchMatches.length > 0) {
              setSearchIndex((i) => (i + 1) % searchMatches.length);
            }
          } else if (e.key === "ArrowUp") {
            e.preventDefault();
            if (searchMatches.length > 0) {
              setSearchIndex((i) => (i - 1 + searchMatches.length) % searchMatches.length);
            }
          } else if (e.key === "Enter") {
            e.preventDefault();
            const chosen = searchMatches[searchIndex];
            if (chosen) jumpToSetting(chosen);
          }
        }}
        placeholder={t("settings.search.placeholder")}
        aria-label={t("settings.search.aria")}
        className="velox-settings-field w-full h-8 pl-8 pr-14 rounded-[var(--velox-radius-md)] border text-[length:var(--velox-text-xs)] text-[var(--velox-ink)] placeholder:text-[var(--velox-ink-muted)] focus:outline-none focus:border-[var(--velox-accent)]/65 transition-colors"
      />
      {isSearching ? (
        <IconButton
          size="sm"
          label={t("settings.search.clear")}
          onClick={() => {
            setSearchQuery("");
            searchInputRef.current?.focus();
          }}
          className="absolute right-1 !h-6 !w-6"
        >
          <X className="w-3 h-3" />
        </IconButton>
      ) : (
        <kbd className="velox-kbd pointer-events-none absolute right-1.5">
          Ctrl+F
        </kbd>
      )}
    </div>
  );

  const saveStatus = (
    <div
      role="status"
      className="px-2.5 pt-3 pb-1 text-[length:var(--velox-text-xs)] leading-snug"
    >
      {footerError ? (
        <span className="text-[var(--velox-danger-text)]">{footerError}</span>
      ) : saveState === "saving" ? (
        <span className="text-[var(--velox-ink-muted)]">{t("common.saving")}</span>
      ) : saveState === "saved" ? (
        <span className="inline-flex items-center gap-1 text-[var(--velox-success-text)]">
          <Check className="w-3.5 h-3.5" />
          <span>{t("settings.autoSaved")}</span>
        </span>
      ) : (
        <span className="text-[var(--velox-ink-muted)]">{t("settings.appliesInstantly")}</span>
      )}
    </div>
  );

  return (
    <ModalShell
      open={open}
      onClose={handleClose}
      title={t("settings.title")}
      icon={<VeloxLogo className="!w-5 !h-5" />}
      headerActions={searchBox}
      width="xl"
      padded={false}
      closeOnEscape={false}
      className="velox-settings h-[min(660px,86vh)]"
      bodyClassName="flex flex-1 min-h-0 overflow-hidden"
      titleId="velox-settings-title"
    >
      {/* Left navigation rail */}
      <nav
        aria-label={t("settings.title")}
        role="tablist"
        aria-orientation="vertical"
        onKeyDown={handleNavKeyDown}
        className="velox-settings-nav relative w-[200px] shrink-0 flex flex-col gap-0.5 px-3 pb-3 pt-1 overflow-y-auto"
      >
        {SETTINGS_NAV.map((item) => {
          const Icon = item.icon;
          const active = !isSearching && section === item.id;
          const hitCount = isSearching ? (matchCountBySection.get(item.id) ?? 0) : 0;
          const dimmed = isSearching && hitCount === 0;
          return (
            <button
              key={item.id}
              type="button"
              role="tab"
              data-settings-tab={item.id}
              aria-selected={active}
              tabIndex={active || (isSearching && hitCount > 0) ? 0 : -1}
              onClick={() => {
                setSearchQuery("");
                setSection(item.id);
              }}
              className={`w-full px-2.5 py-2 rounded-[var(--velox-radius-md)] text-left text-[length:var(--velox-text-sm)] font-medium flex items-center gap-2.5 transition-colors duration-[var(--velox-dur-fast)] cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--velox-accent)]/55 ${
                active
                  ? "velox-row-active text-[var(--velox-ink)]"
                  : dimmed
                    ? "text-[var(--velox-ink-muted)]/60 hover:text-[var(--velox-ink-secondary)] velox-row"
                    : "text-[var(--velox-ink-secondary)] hover:text-[var(--velox-ink)] velox-row"
              }`}
            >
              <Icon
                className={`w-3.5 h-3.5 shrink-0 ${
                  active ? "text-[var(--velox-accent-soft)]" : "text-[var(--velox-ink-muted)]"
                }`}
              />
              <span className="truncate flex-1">{t(item.labelKey)}</span>
              {isSearching && hitCount > 0 && (
                <Badge tone="accent" size="xs" mono>
                  {hitCount}
                </Badge>
              )}
            </button>
          );
        })}
        <div className="mt-auto">{saveStatus}</div>
      </nav>

      {/* Right content area */}
      <div
        ref={panelRef}
        role="tabpanel"
        aria-label={isSearching ? t("settings.search.aria") : t(activeNav.labelKey)}
        className="flex-1 min-w-0 overflow-y-auto px-6 pb-6 pt-1 space-y-4"
      >
        {isSearching ? (
          <SettingsSearchResults
            query={trimmedQuery}
            matches={searchMatches}
            selectedIndex={searchIndex}
            onHoverIndex={setSearchIndex}
            onSelect={jumpToSetting}
            onClear={() => {
              setSearchQuery("");
              searchInputRef.current?.focus();
            }}
          />
        ) : (
          <>
            <SettingSectionHeader
              title={t(activeNav.labelKey)}
              description={t(activeNav.descKey)}
            />

            {section === "general" && (
              <SettingGroup>
                {/* Language */}
                <SettingRow
                  settingId="general-language"
                  highlighted={highlightedId === "general-language"}
                  icon={<Languages />}
                  iconTone="accent"
                  title={t("language.title")}
                  description={t("language.hint")}
                  control={
                    <SegmentedControl
                      ariaLabel={t("language.title")}
                      value={localePref}
                      onChange={setLocalePreference}
                      options={LOCALE_OPTIONS.map((opt) => ({
                        value: opt.id,
                        label: opt.id === "auto" ? t("language.auto") : opt.label,
                      }))}
                    />
                  }
                />

                {/* Sound */}
                <SettingRow
                  settingId="general-sound"
                  highlighted={highlightedId === "general-sound"}
                  icon={soundEnabled ? <Volume2 /> : <VolumeX />}
                  iconTone={soundEnabled ? "accent" : "muted"}
                  title={t("settings.sound.title")}
                  description={
                    soundEnabled ? t("settings.sound.onDesc") : t("settings.sound.offDesc")
                  }
                  control={
                    <div className="flex items-center gap-2.5">
                      <button
                        type="button"
                        onClick={() => playCompletionSound(true)}
                        title={t("settings.sound.testTooltip")}
                        className="h-7 px-2.5 rounded-[var(--velox-radius-sm)] velox-settings-btn border text-[length:var(--velox-text-xs)] text-[var(--velox-ink-secondary)] hover:text-[var(--velox-ink)] inline-flex items-center gap-1 transition-colors duration-[var(--velox-dur-fast)] cursor-pointer"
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
                  }
                />

                {/* Desktop notifications */}
                <SettingRow
                  settingId="general-notifications"
                  highlighted={highlightedId === "general-notifications"}
                  icon={notificationsEnabled ? <Bell /> : <BellOff />}
                  iconTone={notificationsEnabled ? "accent" : "muted"}
                  title={t("settings.notify.title")}
                  description={
                    notificationsEnabled
                      ? t("settings.notify.onDesc")
                      : t("settings.notify.offDesc")
                  }
                  control={
                    <ToggleSwitch
                      checked={notificationsEnabled}
                      ariaLabel={t("settings.notify.title")}
                      onChange={(next) => updateImmediate({ notifications: next })}
                    />
                  }
                />

                {/* Default project folder */}
                <SettingRow
                  settingId="general-default-cwd"
                  highlighted={highlightedId === "general-default-cwd"}
                  icon={<FolderOpen />}
                  title={t("settings.defaultCwd")}
                  description={t("settings.defaultCwd.desc")}
                >
                  <div className="flex gap-2">
                    <input
                      type="text"
                      aria-label={t("settings.defaultCwd")}
                      value={draft.defaultCwd}
                      onChange={(e) => updateDebounced({ defaultCwd: e.target.value })}
                      onBlur={() => void persistNow(draft)}
                      className="flex-1 min-w-0 h-9 px-2.5 rounded-[var(--velox-radius-md)] velox-settings-field border text-[length:var(--velox-text-sm)] font-mono text-[var(--velox-ink)] focus:outline-none focus:border-[var(--velox-accent)]/60 transition-colors"
                    />
                    <button
                      type="button"
                      onClick={() => void handlePickDefaultCwd()}
                      className="h-9 px-3 shrink-0 rounded-[var(--velox-radius-md)] velox-settings-btn active:scale-[0.97] border text-[length:var(--velox-text-sm)] text-[var(--velox-ink)] inline-flex items-center gap-1.5 transition-colors duration-[var(--velox-dur-fast)] cursor-pointer"
                    >
                      <FolderOpen className="w-3.5 h-3.5 text-[var(--velox-ink-secondary)]" />
                      <span>{t("settings.browse")}</span>
                    </button>
                  </div>
                </SettingRow>
              </SettingGroup>
            )}

            {section === "appearance" && (
              <div className="space-y-4">
                {/* Shared theme gallery from ThemePickerModal (single source of truth) */}
                <div
                  data-setting-id="appearance-theme"
                  className={`rounded-[var(--velox-radius-md)] transition-all duration-[var(--velox-dur-base)] ${
                    highlightedId === "appearance-theme"
                      ? "p-2 -m-2 bg-[var(--velox-accent)]/8 ring-1 ring-[var(--velox-accent)]/40"
                      : ""
                  }`}
                >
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
                </div>

                <SettingGroup>
                  {/* AgentCrew footer mascots toggle */}
                  <SettingRow
                    settingId="appearance-agent-crew"
                    highlighted={highlightedId === "appearance-agent-crew"}
                    icon={<Sparkles />}
                    iconTone={showAgentCrew ? "accent" : "muted"}
                    title={t("settings.agentCrew.title")}
                    description={t("settings.agentCrew.desc")}
                    control={
                      <ToggleSwitch
                        checked={showAgentCrew}
                        ariaLabel={t("settings.agentCrew.title")}
                        onChange={setShowAgentCrew}
                      />
                    }
                  />

                  {/* Terminal font settings */}
                  <SettingRow
                    settingId="appearance-font"
                    highlighted={highlightedId === "appearance-font"}
                    icon={<Type />}
                    title={t("settings.section.terminalFont")}
                    titleMeta={
                      <Badge tone="neutral" mono>
                        {draft.fontSize}px
                      </Badge>
                    }
                    description={t("settings.appearance.fontDesc")}
                  >
                    <div className="space-y-3">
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
                            className="w-full h-9 px-2.5 rounded-[var(--velox-radius-md)] velox-settings-field border text-[length:var(--velox-text-sm)] font-mono text-[var(--velox-ink)] focus:outline-none focus:border-[var(--velox-accent)]/60 transition-colors"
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
                              className="h-9 w-9 rounded-[var(--velox-radius-md)] velox-settings-btn active:scale-95 border text-[var(--velox-ink)] font-mono transition-colors cursor-pointer"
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
                              className="h-9 w-9 rounded-[var(--velox-radius-md)] velox-settings-btn active:scale-95 border text-[var(--velox-ink)] font-mono transition-colors cursor-pointer"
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
                                : "bg-[var(--velox-modal-bg)] border-[var(--velox-border-subtle)] text-[var(--velox-ink-soft)] hover:text-[var(--velox-ink)]"
                            }`}
                          >
                            {fp.label}
                          </button>
                        ))}
                      </div>

                      <div
                        className="px-3 py-2.5 rounded-[var(--velox-radius-md)] bg-[var(--velox-modal-bg)] border border-[var(--velox-border-subtle)] text-[var(--velox-ink-secondary)] truncate"
                        style={{
                          fontFamily: draft.fontFamily,
                          fontSize: `${draft.fontSize}px`,
                        }}
                      >
                        <span className="text-[var(--velox-accent-soft)]">~/Projects/velox</span>{" "}
                        <span className="text-[var(--velox-accent)]">❯</span> cargo test --release
                      </div>
                    </div>
                  </SettingRow>
                </SettingGroup>
              </div>
            )}

            {section === "sessions" && (
              <div className="space-y-4">
                <SettingGroup>
                  <SettingRow
                    settingId="sessions-lazy-restore"
                    highlighted={highlightedId === "sessions-lazy-restore"}
                    icon={<Power />}
                    iconTone={draft.lazyRestoreOnStartup ? "accent" : "muted"}
                    title={t("settings.lazyRestore.title")}
                    description={t("settings.lazyRestore.desc")}
                    restartNote={t("settings.requiresRestart")}
                    control={
                      <ToggleSwitch
                        checked={draft.lazyRestoreOnStartup}
                        ariaLabel={t("settings.lazyRestore.title")}
                        onChange={(checked) => updateImmediate({ lazyRestoreOnStartup: checked })}
                      />
                    }
                  />

                  {/* == Lane S: auto-hibernate with a clear "Never" + always-awake sessions == */}
                  <SettingRow
                    settingId="sessions-auto-hibernate"
                    highlighted={highlightedId === "sessions-auto-hibernate"}
                    icon={<Moon />}
                    iconTone={draft.autoHibernateMinutes > 0 ? "accent" : "default"}
                    title={t("settings.hibernate.title")}
                    titleMeta={
                      <Badge tone="neutral" mono={draft.autoHibernateMinutes > 0}>
                        {draft.autoHibernateMinutes === 0
                          ? t("keepAwake.settings.never")
                          : t("settings.hibernate.minutes", { n: draft.autoHibernateMinutes })}
                      </Badge>
                    }
                    description={t("keepAwake.settings.hibernateDesc")}
                  >
                    <SegmentedControl
                      fill
                      mono
                      ariaLabel={t("settings.hibernate.title")}
                      value={draft.autoHibernateMinutes}
                      onChange={(mins) => updateImmediate({ autoHibernateMinutes: mins })}
                      options={HIBERNATE_PRESETS.map((mins) => ({
                        value: mins,
                        label:
                          mins === 0
                            ? t("keepAwake.settings.never")
                            : t("settings.hibernate.minutesShort", { n: mins }),
                      }))}
                    />
                  </SettingRow>

                  <KeepAwakeSettings
                    sessions={sessions}
                    highlighted={highlightedId === "sessions-keep-awake"}
                  />

                  <SettingRow
                    settingId="sessions-scrollback"
                    highlighted={highlightedId === "sessions-scrollback"}
                    icon={<History />}
                    title={t("settings.scrollback.title")}
                    titleMeta={
                      <Badge tone="neutral" mono>
                        {Math.round(draft.scrollbackBytes / (1024 * 1024))} MB
                      </Badge>
                    }
                    description={t("settings.scrollback.desc")}
                    restartNote={t("settings.appliesNewSessions")}
                  >
                    <SegmentedControl
                      fill
                      mono
                      ariaLabel={t("settings.scrollback.title")}
                      value={draft.scrollbackBytes}
                      onChange={(scrollbackBytes) => updateImmediate({ scrollbackBytes })}
                      options={SCROLLBACK_OPTIONS.map((opt) => ({ value: opt.bytes, label: opt.label }))}
                    />
                  </SettingRow>

                </SettingGroup>

                {/* == Lane I2: Agent orchestration == */}
                <div
                  data-setting-id="sessions-orchestration"
                  className={
                    highlightedId === "sessions-orchestration"
                      ? "rounded-[var(--velox-radius-md)] ring-1 ring-[var(--velox-accent)]/45 p-1 -m-1"
                      : ""
                  }
                >
                  <OrchestrationSettingsSection
                    value={draft.orchestration}
                    onChange={(orchestration) => updateImmediate({ orchestration })}
                  />
                </div>
                <SettingGroup>
                  <SettingRow
                    settingId="sessions-pr-watch"
                    highlighted={highlightedId === "sessions-pr-watch"}
                    icon={<GitPullRequest />}
                    iconTone={(draft.prWatch?.enabled ?? true) ? "accent" : "muted"}
                    title={t("settings.prWatch.title")}
                    description={t("settings.prWatch.desc")}
                    control={
                      <ToggleSwitch
                        checked={draft.prWatch?.enabled ?? true}
                        ariaLabel={t("settings.prWatch.toggle")}
                        onChange={(enabled) => updateImmediate({ prWatch: { enabled } })}
                      />
                    }
                  />
                </SettingGroup>
              </div>
            )}

            {section === "mcp" && (
              <div className="space-y-3">
                <SettingGroup>
                  <SettingRow
                    settingId="mcp-connectors"
                    highlighted={highlightedId === "mcp-connectors"}
                    icon={<Plug />}
                    iconTone="accent"
                    title={t("connectors.title")}
                    description={t("settings.connectors.desc")}
                    control={
                      <button
                        type="button"
                        onClick={() => {
                          handleClose();
                          openConnectorsPanel();
                        }}
                        className="h-8 px-3 rounded-[var(--velox-radius-md)] velox-settings-btn border text-[length:var(--velox-text-sm)] text-[var(--velox-ink)] transition-colors duration-[var(--velox-dur-fast)] cursor-pointer"
                      >
                        {t("settings.connectors.open")}
                      </button>
                    }
                  />

                  <SettingRow
                    settingId="mcp-gateway"
                    highlighted={highlightedId === "mcp-gateway"}
                    icon={<Server />}
                    iconTone={draft.mcpGatewayEnabled ? "accent" : "muted"}
                    title={t("settings.mcp.enable")}
                    description={t("settings.mcp.enableDesc")}
                    restartNote={t("settings.requiresRestart")}
                    control={
                      <ToggleSwitch
                        checked={draft.mcpGatewayEnabled}
                        ariaLabel={t("settings.mcp.enable")}
                        onChange={(checked) => updateImmediate({ mcpGatewayEnabled: checked })}
                      />
                    }
                  />

                  <SettingRow
                    settingId="mcp-network"
                    highlighted={highlightedId === "mcp-network"}
                    icon={<Network />}
                    title={t("settings.mcp.networkTitle")}
                    description={t("settings.mcp.networkDesc")}
                    restartNote={mcpPortError ? undefined : t("settings.requiresRestart")}
                  >
                    <div className="space-y-2">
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
                            className={`w-full h-9 px-2.5 rounded-[var(--velox-radius-md)] bg-[var(--velox-modal-bg)] border text-[length:var(--velox-text-md)] font-mono tabular-nums text-[var(--velox-ink)] focus:outline-none focus:border-[var(--velox-accent)]/60 transition-colors ${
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
                            className="w-full h-9 px-2.5 rounded-[var(--velox-radius-md)] velox-settings-field border text-[length:var(--velox-text-sm)] font-mono text-[var(--velox-ink)] focus:outline-none focus:border-[var(--velox-accent)]/60 transition-colors"
                          />
                        </div>
                      </div>
                      {mcpPortError && (
                        <div className="text-[length:var(--velox-text-xs)] text-[var(--velox-danger-text)]">
                          {mcpPortError}
                        </div>
                      )}
                    </div>
                  </SettingRow>

                </SettingGroup>

                {onOpenMcpDrawer && (
                  <div className="pt-1">
                    <button
                      type="button"
                      onClick={() => {
                        handleClose();
                        onOpenMcpDrawer();
                      }}
                      className="h-8 px-3 rounded-[var(--velox-radius-md)] velox-settings-btn border text-[length:var(--velox-text-sm)] text-[var(--velox-ink)] inline-flex items-center gap-2 transition-colors duration-[var(--velox-dur-fast)] cursor-pointer"
                    >
                      <Server className="w-3.5 h-3.5 text-[var(--velox-accent-soft)]" />
                      <span>{t("settings.mcp.openDrawer")}</span>
                    </button>
                  </div>
                )}
              </div>
            )}

            {section === "team" && (
              <div data-setting-id="team-online">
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
              </div>
            )}

            {/* == Lane L: Mobile settings section == */}
            {section === "mobile" && (
              <div data-setting-id="mobile-access">
                <MobileSettingsSection
                  config={config}
                  onSave={onSave}
                  onApplied={(mobile) => setDraft((prev) => (prev ? { ...prev, mobile } : prev))}
                />
              </div>
            )}

            {section === "usage" && (
              <div className="space-y-3">
                <SettingGroup>
                  <SettingRow
                    settingId="usage-meters"
                    highlighted={highlightedId === "usage-meters"}
                    icon={<Gauge />}
                    iconTone={usageDraft.enabled ? "accent" : "muted"}
                    title={t("usage.showMeters")}
                    description={t("settings.usage.showMetersDesc")}
                    control={
                      <ToggleSwitch
                        checked={usageDraft.enabled}
                        ariaLabel={t("usage.showMeters.aria")}
                        onChange={(enabled) =>
                          updateImmediate({ usage: { ...usageDraft, enabled } })
                        }
                      />
                    }
                  />

                  <SettingRow
                    settingId="usage-percent"
                    highlighted={highlightedId === "usage-percent"}
                    icon={<Percent />}
                    iconTone={usageDraft.showPercent ? "accent" : "muted"}
                    title={t("usage.showPercent")}
                    description={t("settings.usage.showPercentDesc")}
                    control={
                      <ToggleSwitch
                        checked={usageDraft.showPercent}
                        ariaLabel={t("usage.showPercent.aria")}
                        onChange={(showPercent) =>
                          updateImmediate({ usage: { ...usageDraft, showPercent } })
                        }
                      />
                    }
                  />

                  <SettingRow
                    settingId="usage-window"
                    highlighted={highlightedId === "usage-window"}
                    icon={<Clock />}
                    title={t("usage.window")}
                    description={t("settings.usage.windowDesc")}
                  >
                    <SegmentedControl
                      fill
                      ariaLabel={t("usage.window")}
                      value={usageDraft.display}
                      onChange={(display) => updateImmediate({ usage: { ...usageDraft, display } })}
                      options={USAGE_DISPLAY_OPTIONS.map((opt) => ({
                        value: opt.value,
                        label: t(opt.labelKey),
                      }))}
                    />
                  </SettingRow>

                </SettingGroup>

                {onOpenUsage && (
                  <div className="pt-1">
                    <button
                      type="button"
                      onClick={() => {
                        handleClose();
                        onOpenUsage();
                      }}
                      className="h-8 px-3 rounded-[var(--velox-radius-md)] velox-settings-btn border text-[length:var(--velox-text-sm)] text-[var(--velox-ink)] inline-flex items-center gap-2 transition-colors duration-[var(--velox-dur-fast)] cursor-pointer"
                    >
                      <SlidersHorizontal className="w-3.5 h-3.5 text-[var(--velox-accent-soft)]" />
                      <span>{t("settings.usage.openAdvanced")}</span>
                    </button>
                  </div>
                )}
              </div>
            )}

            {section === "shortcuts" && (
              <div data-setting-id="shortcuts-list">
                <ShortcutsContent />
              </div>
            )}

            {/* == Lane S: About section == */}
            {section === "about" && (
              <AboutSettingsSection
                config={draft}
                uiPrefs={{
                  language: localePref,
                  theme: themePreference,
                  colorMode,
                  sceneIntensity,
                  showAgentCrew,
                }}
                highlightedId={highlightedId}
                onImportSettings={handleImportSettings}
              />
            )}
          </>
        )}
      </div>
    </ModalShell>
  );
}
