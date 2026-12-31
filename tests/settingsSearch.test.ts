// == Lane S == Unit tests for settings search, keyboard nav, config dir, and JSON export/import.
import test from "node:test";
import assert from "node:assert/strict";
import {
  SETTINGS_EXPORT_FORMAT,
  SETTINGS_EXPORT_VERSION,
  SETTINGS_INDEX,
  buildSettingsExport,
  deriveConfigDir,
  filterSettings,
  nextSectionId,
  normalizeSearchText,
  parseSettingsImport,
  type SettingsSectionId,
} from "../src/lib/settingsSearch.ts";
import { en } from "../src/i18n/en.ts";
import { es } from "../src/i18n/es.ts";
import type { VeloxConfig } from "../src/types/ipc.ts";

const SECTION_LABELS_ES: Record<SettingsSectionId, string> = {
  general: es["settings.nav.general"],
  appearance: es["settings.nav.appearance"],
  sessions: es["settings.nav.sessions"],
  mcp: es["settings.nav.mcp"],
  team: es["settings.nav.team"],
  mobile: es["mobile.title"],
  usage: es["settings.nav.usage"],
  shortcuts: es["settings.nav.shortcuts"],
  about: es["settings.nav.about"],
};

const SECTION_LABELS_EN: Record<SettingsSectionId, string> = {
  general: en["settings.nav.general"],
  appearance: en["settings.nav.appearance"],
  sessions: en["settings.nav.sessions"],
  mcp: en["settings.nav.mcp"],
  team: en["settings.nav.team"],
  mobile: en["mobile.title"],
  usage: en["settings.nav.usage"],
  shortcuts: en["settings.nav.shortcuts"],
  about: en["settings.nav.about"],
};

const lookup = (dict: Record<string, string>) => (key: string) => dict[key] ?? key;

function sampleConfig(): VeloxConfig {
  return {
    scrollbackBytes: 2 * 1024 * 1024,
    autoHibernateMinutes: 20,
    lazyRestoreOnStartup: true,
    mcpGatewayEnabled: true,
    mcpGatewayPort: 43111,
    mcpBackendsPath: "C:\\Users\\demo\\AppData\\Roaming\\velox\\mcp-backends.json",
    defaultCwd: "C:\\Users\\demo\\Projects",
    fontFamily: "'JetBrains Mono', monospace",
    fontSize: 14,
    animatedBackgrounds: true,
    completionSound: true,
    completionSoundId: "kalimba",
    completionSoundVolume: 65,
    customCompletionSoundName: "private-sound.wav",
    notifications: true,
    recentDirs: ["C:\\secret-client\\repo"],
    workspaces: [{ id: "ws-1", name: "private-ws", path: "C:\\secret-client\\repo" }],
    usage: {
      enabled: true,
      refreshMinutes: 5,
      display: "max",
      warnPercent: 75,
      criticalPercent: 90,
      showPercent: true,
      hidden: ["secret-acct"],
      order: [],
      labels: { "secret-acct": "Work" },
      sources: [
        {
          id: "custom-1",
          label: "Private API",
          icon: "claude",
          command: "curl -H 'Authorization: Bearer SUPER_SECRET' https://internal.example",
          enabled: true,
        },
      ],
    },
    team: {
      enabled: true,
      displayName: "Rodolfo",
      relayUrl: "https://relay.private.example",
      peers: [{ name: "Teammate", endpointId: "secret-endpoint-id-123", fullControl: true }],
    },
    mobile: {
      enabled: true,
      port: 43200,
      bindHost: "192.168.1.50",
      machineName: "work-laptop",
      remote: true,
      webAppUrl: "https://mobile.example",
      relayUrl: "",
    },
    orchestration: {
      maxSpawned: 6,
      autoApproveSpawn: false,
      autoOrchestrate: true,
      maxWorkersPerTask: 5,
      relayTokens: 0,
      relayUsagePercent: 85,
      relayExcludedPresets: ["claude-trabajo"],
      balanceAccounts: false,
    },
  };
}

test("normalizeSearchText strips diacritics and normalizes case/whitespace", () => {
  assert.equal(normalizeSearchText("  Hibernación Automática  "), "hibernacion automatica");
  assert.equal(normalizeSearchText("MÓVIL / Configuración"), "movil / configuracion");
});

test("every SETTINGS_INDEX entry references existing EN and ES keys", () => {
  const seen = new Set<string>();
  for (const entry of SETTINGS_INDEX) {
    assert.ok(!seen.has(entry.id), `duplicate setting id: ${entry.id}`);
    seen.add(entry.id);
    assert.ok(entry.titleKey in en, `missing EN titleKey: ${entry.titleKey}`);
    assert.ok(entry.titleKey in es, `missing ES titleKey: ${entry.titleKey}`);
    if (entry.descKey) {
      assert.ok(entry.descKey in en, `missing EN descKey: ${entry.descKey}`);
      assert.ok(entry.descKey in es, `missing ES descKey: ${entry.descKey}`);
    }
  }
});

test("filterSettings returns empty array on blank query", () => {
  assert.deepEqual(
    filterSettings(SETTINGS_INDEX, "   ", lookup(es), (s) => SECTION_LABELS_ES[s]),
    [],
  );
});

test("filterSettings matches Spanish titles ignoring accents and ranks title hits first", () => {
  const hits = filterSettings(SETTINGS_INDEX, "restauracion", lookup(es), (s) => SECTION_LABELS_ES[s]);
  assert.ok(hits.length >= 1);
  assert.equal(hits[0].entry.id, "sessions-lazy-restore");
  assert.equal(hits[0].entry.section, "sessions");
});

test("filterSettings supports multi-word and bilingual queries across sections", () => {
  const hitsEs = filterSettings(SETTINGS_INDEX, "exportar json", lookup(es), (s) => SECTION_LABELS_ES[s]);
  assert.equal(hitsEs[0]?.entry.id, "about-backup");
  assert.equal(hitsEs[0]?.entry.section, "about");

  const hitsEn = filterSettings(SETTINGS_INDEX, "coffee awake", lookup(en), (s) => SECTION_LABELS_EN[s]);
  assert.equal(hitsEn[0]?.entry.id, "sessions-keep-awake");

  const none = filterSettings(SETTINGS_INDEX, "xyzzynotasetting", lookup(en), (s) => SECTION_LABELS_EN[s]);
  assert.deepEqual(none, []);
});

test("nextSectionId wraps around cleanly in both directions", () => {
  const list = ["general", "appearance", "about"] as const;
  assert.equal(nextSectionId(list, "general", 1), "appearance");
  assert.equal(nextSectionId(list, "about", 1), "general");
  assert.equal(nextSectionId(list, "general", -1), "about");
});

test("deriveConfigDir extracts Windows and Unix parent folders with safe fallback", () => {
  assert.equal(
    deriveConfigDir("C:\\Users\\me\\AppData\\Roaming\\velox\\mcp-backends.json"),
    "C:\\Users\\me\\AppData\\Roaming\\velox",
  );
  assert.equal(deriveConfigDir("/home/me/.config/velox/mcp-backends.json"), "/home/me/.config/velox");
  assert.equal(deriveConfigDir(""), "%APPDATA%\\velox");
  assert.equal(deriveConfigDir(null), "%APPDATA%\\velox");
});

test("buildSettingsExport strips secrets, peers, mobile config, custom commands, and machine paths", () => {
  const payload = buildSettingsExport(
    sampleConfig(),
    { language: "es", theme: "claude", colorMode: "dark", sceneIntensity: "balanced", showAgentCrew: true },
    "2026-12-13T20:00:00.000Z",
  );
  const serialized = JSON.stringify(payload);

  assert.equal(payload.format, SETTINGS_EXPORT_FORMAT);
  assert.equal(payload.version, SETTINGS_EXPORT_VERSION);
  assert.equal(payload.settings.fontSize, 14);
  assert.equal(payload.settings.autoHibernateMinutes, 20);
  assert.equal(payload.ui?.language, "es");

  // Must NEVER leak secrets, peers, mobile settings, custom commands, workspaces, or backend paths
  assert.ok(!serialized.includes("SUPER_SECRET"));
  assert.ok(!serialized.includes("secret-endpoint-id-123"));
  assert.ok(!serialized.includes("192.168.1.50"));
  assert.ok(!serialized.includes("private-ws"));
  assert.ok(!serialized.includes("mcp-backends.json"));
  assert.ok(!serialized.includes("secret-acct"));
  assert.ok(!serialized.includes("private-sound.wav"));
  assert.equal(payload.settings.completionSoundId, "kalimba");
  assert.equal(payload.settings.completionSoundVolume, 65);
});

test("a custom completion sound is not carried to another PC", () => {
  const payload = buildSettingsExport({ ...sampleConfig(), completionSoundId: "custom" });
  assert.equal(payload.settings.completionSoundId, undefined);
  for (const completionSoundId of ["custom", "unknown-sound", ""]) {
    const res = parseSettingsImport(
      JSON.stringify({ ...payload, settings: { ...payload.settings, completionSoundId } }),
    );
    assert.equal(res.ok && "completionSoundId" in res.configPatch, false, completionSoundId);
  }
});

test("parseSettingsImport round-trips valid exports and rejects invalid or out-of-range inputs", () => {
  const payload = buildSettingsExport(sampleConfig(), {
    language: "en",
    theme: "nord",
    colorMode: "light",
    sceneIntensity: "subtle",
    showAgentCrew: false,
  });
  const res = parseSettingsImport(JSON.stringify(payload));
  assert.equal(res.ok, true);
  if (res.ok) {
    assert.equal(res.configPatch.fontSize, 14);
    assert.equal(res.configPatch.mcpGatewayPort, 43111);
    assert.equal(res.configPatch.completionSoundId, "kalimba");
    assert.equal(res.configPatch.completionSoundVolume, 65);
    assert.equal(res.usagePatch.display, "max");
    assert.equal(res.uiPatch.colorMode, "light");
    assert.equal(res.uiPatch.showAgentCrew, false);
    assert.ok(res.appliedCount >= 15);
  }

  // Bad JSON
  assert.deepEqual(parseSettingsImport("{broken"), { ok: false, errorCode: "invalid_json" });

  // Wrong format/version
  assert.deepEqual(parseSettingsImport(JSON.stringify({ format: "other", version: 1, settings: {} })), {
    ok: false,
    errorCode: "invalid_format",
  });

  // Out-of-range values are ignored; if nothing valid remains, returns empty
  assert.deepEqual(
    parseSettingsImport(
      JSON.stringify({
        format: SETTINGS_EXPORT_FORMAT,
        version: SETTINGS_EXPORT_VERSION,
        settings: { fontSize: 999, mcpGatewayPort: 80, autoHibernateMinutes: -5 },
      }),
    ),
    { ok: false, errorCode: "empty" },
  );
});
