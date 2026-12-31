// == Lane S == Pure search model, keyboard nav helper, and secret-free JSON export/import
// for SettingsModal. Zero Tauri/React imports so `node --test` can run directly.
import type { UsageDisplay, VeloxConfig } from "../types/ipc";
import { CUSTOM_SOUND_ID, isBuiltinSoundId } from "./completionSound.ts";

export type SettingsSectionId =
  | "general"
  | "appearance"
  | "sessions"
  | "mcp"
  | "team"
  | "mobile"
  | "usage"
  | "shortcuts"
  | "about";

export interface SettingIndexEntry {
  /** Stable DOM id (`data-setting-id`) to scroll to and briefly highlight after jumping. */
  id: string;
  section: SettingsSectionId;
  /** i18n key for the setting title. */
  titleKey: string;
  /** Optional i18n key for the setting description. */
  descKey?: string;
  /** Bilingual search synonyms (space-separated). */
  keywords: string;
}

/** Every searchable setting across all sections, in display order. */
export const SETTINGS_INDEX: readonly SettingIndexEntry[] = [
  // General
  {
    id: "general-language",
    section: "general",
    titleKey: "language.title",
    descKey: "language.hint",
    keywords: "language idioma english espanol locale auto translate",
  },
  {
    id: "general-sound",
    section: "general",
    titleKey: "settings.sound.title",
    descKey: "settings.sound.onDesc",
    keywords: "sound audio chime bell marimba kalimba droplet chord ping custom file tone volume sonido aviso terminar volumen tono timbre archivo propio mp3 wav ogg m4a",
  },
  {
    id: "general-notifications",
    section: "general",
    titleKey: "settings.notify.title",
    descKey: "settings.notify.onDesc",
    keywords: "notifications desktop toast taskbar flash notificaciones escritorio alertas",
  },
  {
    id: "general-default-cwd",
    section: "general",
    titleKey: "settings.defaultCwd",
    descKey: "settings.defaultCwd.desc",
    keywords: "folder directory path cwd project carpeta trabajo proyecto defecto",
  },

  // Appearance
  {
    id: "appearance-theme",
    section: "appearance",
    titleKey: "settings.appearance.themeTitle",
    descKey: "settings.appearance.themeDesc",
    keywords: "theme dark light mode color palette background animated intensity tema oscuro claro fondo animado",
  },
  {
    id: "appearance-agent-crew",
    section: "appearance",
    titleKey: "settings.agentCrew.title",
    descKey: "settings.agentCrew.desc",
    keywords: "mascots crew pixel art sidebar footer mascotas agentes barra lateral",
  },
  {
    id: "appearance-font",
    section: "appearance",
    titleKey: "settings.section.terminalFont",
    descKey: "settings.appearance.fontDesc",
    keywords: "font family size monospace jetbrains cascadia fira consolas fuente tipografia tamano terminal",
  },

  // Sessions & memory
  {
    id: "sessions-lazy-restore",
    section: "sessions",
    titleKey: "settings.lazyRestore.title",
    descKey: "settings.lazyRestore.desc",
    keywords: "lazy restore startup sleeping ram memory restauracion diferida iniciar dormidas memoria",
  },
  {
    id: "sessions-auto-hibernate",
    section: "sessions",
    titleKey: "settings.hibernate.title",
    descKey: "keepAwake.settings.hibernateDesc",
    keywords: "hibernate sleep idle auto timeout never hibernar inactivas dormir automatico nunca",
  },
  {
    id: "sessions-keep-awake",
    section: "sessions",
    titleKey: "keepAwake.settings.title",
    descKey: "keepAwake.settings.desc",
    keywords: "keep awake pin coffee always never hibernate siempre despiertas fijadas cafe",
  },
  {
    id: "sessions-scrollback",
    section: "sessions",
    titleKey: "settings.scrollback.title",
    descKey: "settings.scrollback.desc",
    keywords: "scrollback buffer history limit mb historial limite panel memoria",
  },
  {
    id: "sessions-orchestration",
    section: "sessions",
    titleKey: "settings.orchestration.title",
    descKey: "settings.orchestration.autoApproveHint",
    keywords: "orchestration spawn workers worktree auto approve max orquestacion trabajadores automatica subagentes relevo contexto tokens relay accounts balance cuentas repartir",
  },
  {
    id: "sessions-pr-watch",
    section: "sessions",
    titleKey: "settings.prWatch.title",
    descKey: "settings.prWatch.desc",
    keywords: "pr pull request github ci checks follow watch watcher auto seguimiento revision",
  },

  // MCP
  {
    id: "mcp-connectors",
    section: "mcp",
    titleKey: "connectors.title",
    descKey: "settings.connectors.desc",
    keywords: "connectors plug integrations github notion conectores integraciones",
  },
  {
    id: "mcp-gateway",
    section: "mcp",
    titleKey: "settings.mcp.enable",
    descKey: "settings.mcp.enableDesc",
    keywords: "mcp gateway lazy scale zero servers servidores herramientas",
  },
  {
    id: "mcp-network",
    section: "mcp",
    titleKey: "settings.mcp.networkTitle",
    descKey: "settings.mcp.networkDesc",
    keywords: "mcp port backends json path puerto archivo ruta",
  },

  // Team
  {
    id: "team-online",
    section: "team",
    titleKey: "settings.nav.team",
    descKey: "settings.sectionDesc.team",
    keywords: "team peers share mirror iroh relay invite control equipo compartir pares",
  },

  // Mobile
  {
    id: "mobile-access",
    section: "mobile",
    titleKey: "mobile.title",
    descKey: "settings.sectionDesc.mobile",
    keywords: "mobile phone qr pair pwa lan remote movil telefono emparejar",
  },

  // Usage
  {
    id: "usage-meters",
    section: "usage",
    titleKey: "usage.showMeters",
    descKey: "settings.usage.showMetersDesc",
    keywords: "usage meters quota plan limit claude codex bar medidores uso cuota",
  },
  {
    id: "usage-percent",
    section: "usage",
    titleKey: "usage.showPercent",
    descKey: "settings.usage.showPercentDesc",
    keywords: "percent ring indicator porcentaje anillo",
  },
  {
    id: "usage-window",
    section: "usage",
    titleKey: "usage.window",
    descKey: "settings.usage.windowDesc",
    keywords: "window 5h weekly max short long ventana semanal horas",
  },

  // Shortcuts
  {
    id: "shortcuts-list",
    section: "shortcuts",
    titleKey: "settings.nav.shortcuts",
    descKey: "settings.sectionDesc.shortcuts",
    keywords: "keyboard shortcuts hotkeys keybindings ctrl shift atajos teclado",
  },

  // About
  {
    id: "about-version",
    section: "about",
    titleKey: "settings.about.versionTitle",
    descKey: "settings.about.versionDesc",
    keywords: "about version build velox acerca version",
  },
  // == Lane V3 ==
  {
    id: "about-updates",
    section: "about",
    titleKey: "updater.title",
    descKey: "updater.searchDesc",
    keywords: "update updates auto upgrade release version check download install actualizar actualizaciones descargar",
  },
  {
    id: "about-repo",
    section: "about",
    titleKey: "settings.about.repoTitle",
    descKey: "settings.about.repoDesc",
    keywords: "github repository source links issues repo enlaces codigo",
  },
  {
    id: "about-config-dir",
    section: "about",
    titleKey: "settings.about.configDirTitle",
    descKey: "settings.about.configDirDesc",
    keywords: "config folder directory appdata path carpeta configuracion abrir copiar",
  },
  {
    id: "about-backup",
    section: "about",
    titleKey: "settings.about.backupTitle",
    descKey: "settings.about.backupDesc",
    keywords: "export import backup json settings migrate exportar importar respaldo ajustes",
  },
];

/** Lowercase and strip combining diacritics so "hibernacion" matches "hibernación". */
export function normalizeSearchText(input: string): string {
  return input
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase()
    .trim();
}

export interface SettingSearchMatch {
  entry: SettingIndexEntry;
  title: string;
  description: string;
  sectionLabel: string;
  score: number;
}

/**
 * Filter searchable settings across all sections. Every whitespace-separated token in `query`
 * must match somewhere in the title, description, section label, or keywords.
 * Results are ranked by match quality (title prefix > title match > section/description > keywords).
 */
export function filterSettings(
  entries: readonly SettingIndexEntry[],
  query: string,
  resolveText: (key: string) => string,
  resolveSectionLabel: (section: SettingsSectionId) => string,
): SettingSearchMatch[] {
  const normalizedQuery = normalizeSearchText(query);
  if (!normalizedQuery) return [];
  const tokens = normalizedQuery.split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return [];

  const matches: SettingSearchMatch[] = [];
  for (const entry of entries) {
    const title = resolveText(entry.titleKey);
    const description = entry.descKey ? resolveText(entry.descKey) : "";
    const sectionLabel = resolveSectionLabel(entry.section);

    const nTitle = normalizeSearchText(title);
    const nDesc = normalizeSearchText(description);
    const nSection = normalizeSearchText(sectionLabel);
    const nKeywords = normalizeSearchText(entry.keywords);
    const haystack = `${nTitle} ${nDesc} ${nSection} ${nKeywords}`;

    if (!tokens.every((tok) => haystack.includes(tok))) continue;

    let score = 0;
    if (nTitle === normalizedQuery) score += 100;
    else if (nTitle.startsWith(normalizedQuery)) score += 70;
    else if (nTitle.includes(normalizedQuery)) score += 45;

    for (const tok of tokens) {
      if (nTitle.includes(tok)) score += 20;
      else if (nSection.includes(tok)) score += 10;
      else if (nDesc.includes(tok)) score += 8;
      else if (nKeywords.includes(tok)) score += 4;
    }

    matches.push({ entry, title, description, sectionLabel, score });
  }

  matches.sort((a, b) => b.score - a.score);
  return matches;
}

/** Circular keyboard step over the section list (ArrowUp / ArrowDown). */
export function nextSectionId<T extends string>(
  sections: readonly T[],
  current: T,
  delta: number,
): T {
  if (sections.length === 0) return current;
  const idx = sections.indexOf(current);
  const start = idx >= 0 ? idx : 0;
  const next = (start + delta + sections.length) % sections.length;
  return sections[next];
}

/** Extract the parent configuration folder from a path like `C:\Users\me\AppData\Roaming\velox\mcp-backends.json`. */
export function deriveConfigDir(mcpBackendsPath?: string | null): string {
  const raw = (mcpBackendsPath ?? "").trim();
  if (!raw) return "%APPDATA%\\velox";
  const cleaned = raw.replace(/[\\/]+$/, "");
  const sepIdx = Math.max(cleaned.lastIndexOf("\\"), cleaned.lastIndexOf("/"));
  if (sepIdx <= 0) return "%APPDATA%\\velox";
  return cleaned.slice(0, sepIdx);
}

// ---------------------------------------------------------------------------
// Secret-free JSON export / import
// ---------------------------------------------------------------------------

export const SETTINGS_EXPORT_FORMAT = "velox-settings";
export const SETTINGS_EXPORT_VERSION = 1;

export interface PortableUsageSettings {
  enabled: boolean;
  showPercent: boolean;
  display: UsageDisplay;
  refreshMinutes: number;
  warnPercent: number;
  criticalPercent: number;
}

export interface PortableVeloxSettings {
  scrollbackBytes: number;
  autoHibernateMinutes: number;
  lazyRestoreOnStartup: boolean;
  mcpGatewayEnabled: boolean;
  mcpGatewayPort: number;
  defaultCwd: string;
  fontFamily: string;
  fontSize: number;
  animatedBackgrounds: boolean;
  completionSound: boolean;
  completionSoundId?: string;
  completionSoundVolume?: number;
  notifications: boolean;
  usage: PortableUsageSettings;
  orchestration?: {
    maxSpawned: number;
    autoApproveSpawn: boolean;
    autoOrchestrate?: boolean;
    maxWorkersPerTask?: number;
    relayTokens?: number;
    relayUsagePercent?: number;
    relayExcludedPresets?: string[];
    balanceAccounts?: boolean;
  };
}

export interface PortableUiPrefs {
  language?: string;
  theme?: string;
  colorMode?: "dark" | "light";
  sceneIntensity?: "subtle" | "balanced" | "vivid";
  showAgentCrew?: boolean;
}

export interface SettingsExportPayload {
  format: typeof SETTINGS_EXPORT_FORMAT;
  version: typeof SETTINGS_EXPORT_VERSION;
  exportedAt: string;
  settings: PortableVeloxSettings;
  ui?: PortableUiPrefs;
}

/**
 * Build a portable JSON payload that deliberately strips secrets, device identities,
 * custom shell commands (`usage.sources`), team peers, mobile pairing data, and
 * machine-specific lists (`recentDirs`, `workspaces`, `mcpBackendsPath`).
 */
export function buildSettingsExport(
  config: VeloxConfig,
  ui?: PortableUiPrefs,
  exportedAt: string = new Date().toISOString(),
): SettingsExportPayload {
  const settings: PortableVeloxSettings = {
    scrollbackBytes: config.scrollbackBytes,
    autoHibernateMinutes: config.autoHibernateMinutes,
    lazyRestoreOnStartup: config.lazyRestoreOnStartup,
    mcpGatewayEnabled: config.mcpGatewayEnabled,
    mcpGatewayPort: config.mcpGatewayPort,
    defaultCwd: config.defaultCwd,
    fontFamily: config.fontFamily,
    fontSize: config.fontSize,
    animatedBackgrounds: config.animatedBackgrounds,
    completionSound: config.completionSound,
    // The user's own audio stays on this PC, so another one could not play it.
    completionSoundId:
      config.completionSoundId === CUSTOM_SOUND_ID ? undefined : config.completionSoundId,
    completionSoundVolume: config.completionSoundVolume,
    notifications: config.notifications,
    usage: {
      enabled: config.usage.enabled,
      showPercent: config.usage.showPercent,
      display: config.usage.display,
      refreshMinutes: config.usage.refreshMinutes,
      warnPercent: config.usage.warnPercent,
      criticalPercent: config.usage.criticalPercent,
    },
  };
  if (config.orchestration) {
    settings.orchestration = {
      maxSpawned: config.orchestration.maxSpawned,
      autoApproveSpawn: config.orchestration.autoApproveSpawn,
      autoOrchestrate: config.orchestration.autoOrchestrate,
      maxWorkersPerTask: config.orchestration.maxWorkersPerTask,
      relayTokens: config.orchestration.relayTokens,
      relayUsagePercent: config.orchestration.relayUsagePercent,
      relayExcludedPresets: config.orchestration.relayExcludedPresets,
      balanceAccounts: config.orchestration.balanceAccounts,
    };
  }
  const payload: SettingsExportPayload = {
    format: SETTINGS_EXPORT_FORMAT,
    version: SETTINGS_EXPORT_VERSION,
    exportedAt,
    settings,
  };
  if (ui && Object.keys(ui).length > 0) {
    payload.ui = { ...ui };
  }
  return payload;
}

export type SettingsImportResult =
  | {
      ok: true;
      configPatch: Partial<VeloxConfig>;
      usagePatch: Partial<PortableUsageSettings>;
      uiPatch: PortableUiPrefs;
      appliedCount: number;
    }
  | {
      ok: false;
      errorCode: "invalid_json" | "invalid_format" | "empty";
    };

const VALID_USAGE_DISPLAY = new Set<string>(["max", "short", "long"]);
const VALID_COLOR_MODES = new Set<string>(["dark", "light"]);
const VALID_INTENSITIES = new Set<string>(["subtle", "balanced", "vivid"]);
const VALID_LANGUAGES = new Set<string>(["auto", "en", "es"]);

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** Validate and sanitize an imported Velox settings JSON file. Never trusts unknown keys or out-of-range values. */
export function parseSettingsImport(rawJson: string): SettingsImportResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return { ok: false, errorCode: "invalid_json" };
  }
  if (!isPlainObject(parsed)) return { ok: false, errorCode: "invalid_format" };
  if (parsed.format !== SETTINGS_EXPORT_FORMAT || parsed.version !== SETTINGS_EXPORT_VERSION) {
    return { ok: false, errorCode: "invalid_format" };
  }
  if (!isPlainObject(parsed.settings)) return { ok: false, errorCode: "invalid_format" };

  const s = parsed.settings;
  const configPatch: Partial<VeloxConfig> = {};
  const usagePatch: Partial<PortableUsageSettings> = {};
  const uiPatch: PortableUiPrefs = {};
  let appliedCount = 0;

  if (
    typeof s.scrollbackBytes === "number" &&
    Number.isInteger(s.scrollbackBytes) &&
    s.scrollbackBytes >= 256 * 1024 &&
    s.scrollbackBytes <= 32 * 1024 * 1024
  ) {
    configPatch.scrollbackBytes = s.scrollbackBytes;
    appliedCount++;
  }
  if (
    typeof s.autoHibernateMinutes === "number" &&
    Number.isInteger(s.autoHibernateMinutes) &&
    s.autoHibernateMinutes >= 0 &&
    s.autoHibernateMinutes <= 1440
  ) {
    configPatch.autoHibernateMinutes = s.autoHibernateMinutes;
    appliedCount++;
  }
  if (typeof s.lazyRestoreOnStartup === "boolean") {
    configPatch.lazyRestoreOnStartup = s.lazyRestoreOnStartup;
    appliedCount++;
  }
  if (typeof s.mcpGatewayEnabled === "boolean") {
    configPatch.mcpGatewayEnabled = s.mcpGatewayEnabled;
    appliedCount++;
  }
  if (
    typeof s.mcpGatewayPort === "number" &&
    Number.isInteger(s.mcpGatewayPort) &&
    s.mcpGatewayPort >= 1024 &&
    s.mcpGatewayPort <= 65535
  ) {
    configPatch.mcpGatewayPort = s.mcpGatewayPort;
    appliedCount++;
  }
  if (typeof s.defaultCwd === "string" && s.defaultCwd.trim().length > 0) {
    configPatch.defaultCwd = s.defaultCwd.trim();
    appliedCount++;
  }
  if (typeof s.fontFamily === "string" && s.fontFamily.trim().length > 0 && s.fontFamily.length <= 200) {
    configPatch.fontFamily = s.fontFamily.trim();
    appliedCount++;
  }
  if (typeof s.fontSize === "number" && Number.isInteger(s.fontSize) && s.fontSize >= 10 && s.fontSize <= 20) {
    configPatch.fontSize = s.fontSize;
    appliedCount++;
  }
  if (typeof s.animatedBackgrounds === "boolean") {
    configPatch.animatedBackgrounds = s.animatedBackgrounds;
    appliedCount++;
  }
  if (typeof s.completionSound === "boolean") {
    configPatch.completionSound = s.completionSound;
    appliedCount++;
  }
  if (typeof s.completionSoundId === "string" && isBuiltinSoundId(s.completionSoundId)) {
    configPatch.completionSoundId = s.completionSoundId;
    appliedCount++;
  }
  if (
    typeof s.completionSoundVolume === "number" &&
    Number.isInteger(s.completionSoundVolume) &&
    s.completionSoundVolume >= 0 &&
    s.completionSoundVolume <= 100
  ) {
    configPatch.completionSoundVolume = s.completionSoundVolume;
    appliedCount++;
  }
  if (typeof s.notifications === "boolean") {
    configPatch.notifications = s.notifications;
    appliedCount++;
  }

  if (isPlainObject(s.usage)) {
    const u = s.usage;
    if (typeof u.enabled === "boolean") {
      usagePatch.enabled = u.enabled;
      appliedCount++;
    }
    if (typeof u.showPercent === "boolean") {
      usagePatch.showPercent = u.showPercent;
      appliedCount++;
    }
    if (typeof u.display === "string" && VALID_USAGE_DISPLAY.has(u.display)) {
      usagePatch.display = u.display as UsageDisplay;
      appliedCount++;
    }
    if (
      typeof u.refreshMinutes === "number" &&
      Number.isInteger(u.refreshMinutes) &&
      u.refreshMinutes >= 1 &&
      u.refreshMinutes <= 120
    ) {
      usagePatch.refreshMinutes = u.refreshMinutes;
      appliedCount++;
    }
    if (
      typeof u.warnPercent === "number" &&
      Number.isInteger(u.warnPercent) &&
      u.warnPercent >= 10 &&
      u.warnPercent <= 99
    ) {
      usagePatch.warnPercent = u.warnPercent;
      appliedCount++;
    }
    if (
      typeof u.criticalPercent === "number" &&
      Number.isInteger(u.criticalPercent) &&
      u.criticalPercent >= 10 &&
      u.criticalPercent <= 100
    ) {
      usagePatch.criticalPercent = u.criticalPercent;
      appliedCount++;
    }
  }

  if (isPlainObject(s.orchestration)) {
    const o = s.orchestration;
    const maxSpawned =
      typeof o.maxSpawned === "number" && Number.isInteger(o.maxSpawned) && o.maxSpawned >= 1 && o.maxSpawned <= 20
        ? o.maxSpawned
        : undefined;
    const autoApproveSpawn = typeof o.autoApproveSpawn === "boolean" ? o.autoApproveSpawn : undefined;
    if (maxSpawned !== undefined && autoApproveSpawn !== undefined) {
      // Files exported before these settings existed get the defaults.
      const intIn = (v: unknown, min: number, max: number, fallback: number) =>
        typeof v === "number" && Number.isInteger(v) && v >= min && v <= max ? v : fallback;
      configPatch.orchestration = {
        maxSpawned,
        autoApproveSpawn,
        autoOrchestrate: o.autoOrchestrate === true,
        maxWorkersPerTask: intIn(o.maxWorkersPerTask, 1, 20, 3),
        relayTokens: intIn(o.relayTokens, 0, 2_000_000, 200_000),
        relayUsagePercent: intIn(o.relayUsagePercent, 0, 100, 90),
        relayExcludedPresets: Array.isArray(o.relayExcludedPresets)
          ? o.relayExcludedPresets.filter((id): id is string => typeof id === "string")
          : [],
        balanceAccounts: o.balanceAccounts !== false,
      };
      appliedCount++;
    }
  }

  if (isPlainObject(parsed.ui)) {
    const ui = parsed.ui;
    if (typeof ui.language === "string" && VALID_LANGUAGES.has(ui.language)) {
      uiPatch.language = ui.language;
      appliedCount++;
    }
    if (typeof ui.theme === "string" && ui.theme.trim().length > 0 && ui.theme.length <= 40) {
      uiPatch.theme = ui.theme.trim();
      appliedCount++;
    }
    if (typeof ui.colorMode === "string" && VALID_COLOR_MODES.has(ui.colorMode)) {
      uiPatch.colorMode = ui.colorMode as "dark" | "light";
      appliedCount++;
    }
    if (typeof ui.sceneIntensity === "string" && VALID_INTENSITIES.has(ui.sceneIntensity)) {
      uiPatch.sceneIntensity = ui.sceneIntensity as "subtle" | "balanced" | "vivid";
      appliedCount++;
    }
    if (typeof ui.showAgentCrew === "boolean") {
      uiPatch.showAgentCrew = ui.showAgentCrew;
      appliedCount++;
    }
  }

  if (appliedCount === 0) {
    return { ok: false, errorCode: "empty" };
  }

  return { ok: true, configPatch, usagePatch, uiPatch, appliedCount };
}
