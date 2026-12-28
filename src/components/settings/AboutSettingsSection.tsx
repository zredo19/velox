// == Lane S + Lane V3 == Settings -> About section: version, auto-updates, repository link,
// config directory (copy + open in file manager), and secret-free JSON export / import.
import { useCallback, useEffect, useRef, useState } from "react";
import {
  Check,
  Copy,
  Download,
  ExternalLink,
  FolderOpen,
  GitBranch,
  Info,
  ShieldCheck,
  Upload,
} from "lucide-react";
import { getVersion } from "@tauri-apps/api/app";
import { useT } from "../../i18n";
import {
  buildSettingsExport,
  deriveConfigDir,
  parseSettingsImport,
  type PortableUiPrefs,
  type PortableUsageSettings,
} from "../../lib/settingsSearch";
import { openConfigDir } from "../../lib/updater"; // == Lane V3 ==
import type { VeloxConfig } from "../../types/ipc";
import { Badge } from "../ui";
import { SettingGroup, SettingRow } from "./SettingRow";
import { UpdateCard } from "./UpdateCard"; // == Lane V3 ==

const REPO_URL = "https://github.com/zredo19/velox";
const FALLBACK_VERSION = "0.1.0";

export interface AboutSettingsSectionProps {
  config: VeloxConfig;
  uiPrefs: PortableUiPrefs;
  highlightedId?: string | null;
  onImportSettings: (
    configPatch: Partial<VeloxConfig>,
    usagePatch: Partial<PortableUsageSettings>,
    uiPatch: PortableUiPrefs,
  ) => Promise<void>;
}

export function AboutSettingsSection({
  config,
  uiPrefs,
  highlightedId,
  onImportSettings,
}: AboutSettingsSectionProps) {
  const t = useT();
  const [version, setVersion] = useState<string>(FALLBACK_VERSION);
  const [resolvedConfigDir, setResolvedConfigDir] = useState<string | null>(null);
  const [copiedField, setCopiedField] = useState<"dir" | "repo" | null>(null);
  const [dirError, setDirError] = useState<string | null>(null);
  const [backupNotice, setBackupNotice] = useState<{
    tone: "success" | "error";
    text: string;
  } | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const copyTimerRef = useRef<number | undefined>(undefined);

  useEffect(() => {
    let active = true;
    const inTauri = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
    if (inTauri) {
      void getVersion()
        .then((v) => {
          if (active && v) setVersion(v);
        })
        .catch(() => {
          // Keep fallback version when unavailable
        });
    }
    return () => {
      active = false;
      window.clearTimeout(copyTimerRef.current);
    };
  }, []);

  const handleVersionResolved = useCallback((v: string) => setVersion(v), []);
  const handleConfigDirResolved = useCallback((d: string) => setResolvedConfigDir(d), []);

  const configDir = resolvedConfigDir || deriveConfigDir(config.mcpBackendsPath);

  const handleCopy = async (field: "dir" | "repo", text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedField(field);
      window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => setCopiedField(null), 1800);
    } catch {
      // Clipboard unavailable in restricted contexts
    }
  };

  const handleOpenConfigDir = async () => {
    setDirError(null);
    try {
      const opened = await openConfigDir();
      if (opened) setResolvedConfigDir(opened);
    } catch {
      setDirError(t("updater.openFolderErr"));
    }
  };

  const handleExport = () => {
    const payload = buildSettingsExport(config, uiPrefs);
    const json = JSON.stringify(payload, null, 2);
    const blob = new Blob([json], { type: "application/json;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "velox-settings.json";
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    setBackupNotice({ tone: "success", text: t("settings.about.exportDone") });
  };

  const handleImportFile = async (file: File | undefined) => {
    if (!file) return;
    try {
      const raw = await file.text();
      const result = parseSettingsImport(raw);
      if (!result.ok) {
        const msgKey =
          result.errorCode === "invalid_json"
            ? "settings.about.importErrJson"
            : result.errorCode === "invalid_format"
              ? "settings.about.importErrFormat"
              : "settings.about.importErrEmpty";
        setBackupNotice({ tone: "error", text: t(msgKey) });
        return;
      }
      await onImportSettings(result.configPatch, result.usagePatch, result.uiPatch);
      setBackupNotice({
        tone: "success",
        text: t("settings.about.importDone", { count: result.appliedCount }),
      });
    } catch {
      setBackupNotice({ tone: "error", text: t("settings.about.importErrJson") });
    }
  };

  return (
    <SettingGroup>
      {/* Version & identity card */}
      <SettingRow
        settingId="about-version"
        highlighted={highlightedId === "about-version"}
        icon={<Info />}
        iconTone="accent"
        title="Velox"
        titleMeta={
          <>
            <Badge tone="accent" mono>
              v{version}
            </Badge>
            <Badge tone="neutral">Tauri v2 · React 19</Badge>
          </>
        }
        description={t("settings.about.versionDesc")}
      />

      {/* == Lane V3 == Automatic updates */}
      <UpdateCard
        highlighted={highlightedId === "about-updates"}
        onVersionResolved={handleVersionResolved}
        onConfigDirResolved={handleConfigDirResolved}
      />

      {/* Repository links */}
      <SettingRow
        settingId="about-repo"
        highlighted={highlightedId === "about-repo"}
        icon={<GitBranch />}
        title={t("settings.about.repoTitle")}
        description={t("settings.about.repoDesc")}
        control={
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => void handleCopy("repo", REPO_URL)}
              className="h-8 px-2.5 rounded-[var(--velox-radius-md)] velox-settings-btn border text-[length:var(--velox-text-xs)] text-[var(--velox-ink-secondary)] hover:text-[var(--velox-ink)] inline-flex items-center gap-1.5 transition-colors duration-[var(--velox-dur-fast)] cursor-pointer"
            >
              {copiedField === "repo" ? (
                <>
                  <Check className="w-3.5 h-3.5 text-[var(--velox-success-text)]" />
                  <span>{t("settings.about.copied")}</span>
                </>
              ) : (
                <>
                  <Copy className="w-3.5 h-3.5" />
                  <span>{t("settings.about.copy")}</span>
                </>
              )}
            </button>
            <a
              href={REPO_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="h-8 px-3 rounded-[var(--velox-radius-md)] velox-settings-btn border text-[length:var(--velox-text-xs)] font-medium text-[var(--velox-ink)] inline-flex items-center gap-1.5 transition-colors duration-[var(--velox-dur-fast)]"
            >
              <span>GitHub</span>
              <ExternalLink className="w-3.5 h-3.5 text-[var(--velox-accent-soft)]" />
            </a>
          </div>
        }
      >
        <div className="px-2.5 py-1.5 rounded-[var(--velox-radius-sm)] bg-[var(--velox-modal-bg)]/70 border border-[var(--velox-border-subtle)] text-[length:var(--velox-text-xs)] font-mono text-[var(--velox-ink-muted)] truncate">
          {REPO_URL}
        </div>
      </SettingRow>

      {/* Configuration folder */}
      <SettingRow
        settingId="about-config-dir"
        highlighted={highlightedId === "about-config-dir"}
        icon={<FolderOpen />}
        title={t("settings.about.configDirTitle")}
        description={t("settings.about.configDirDesc")}
        control={
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => void handleCopy("dir", configDir)}
              className="h-8 px-2.5 rounded-[var(--velox-radius-md)] velox-settings-btn border text-[length:var(--velox-text-xs)] text-[var(--velox-ink-secondary)] hover:text-[var(--velox-ink)] inline-flex items-center gap-1.5 transition-colors duration-[var(--velox-dur-fast)] cursor-pointer"
            >
              {copiedField === "dir" ? (
                <>
                  <Check className="w-3.5 h-3.5 text-[var(--velox-success-text)]" />
                  <span>{t("settings.about.copied")}</span>
                </>
              ) : (
                <>
                  <Copy className="w-3.5 h-3.5" />
                  <span>{t("settings.about.copyPath")}</span>
                </>
              )}
            </button>
            <button
              type="button"
              onClick={() => void handleOpenConfigDir()}
              className="h-8 px-3 rounded-[var(--velox-radius-md)] velox-settings-btn border text-[length:var(--velox-text-xs)] font-medium text-[var(--velox-ink)] inline-flex items-center gap-1.5 transition-colors duration-[var(--velox-dur-fast)] cursor-pointer"
            >
              <FolderOpen className="w-3.5 h-3.5 text-[var(--velox-accent-soft)]" />
              <span>{t("updater.openFolder")}</span>
            </button>
          </div>
        }
      >
        <div className="space-y-2">
          <div
            title={configDir}
            className="px-2.5 py-1.5 rounded-[var(--velox-radius-sm)] bg-[var(--velox-modal-bg)]/70 border border-[var(--velox-border-subtle)] text-[length:var(--velox-text-xs)] font-mono text-[var(--velox-ink-secondary)] truncate"
          >
            {configDir}
          </div>
          {dirError && (
            <div
              role="alert"
              className="px-3 py-2 rounded-[var(--velox-radius-sm)] bg-[var(--velox-danger-bg)]/60 border border-[var(--velox-danger-border)] text-[length:var(--velox-text-xs)] text-[var(--velox-danger-text)]"
            >
              {dirError}
            </div>
          )}
        </div>
      </SettingRow>

      {/* Export / Import settings (secret-free JSON) */}
      <SettingRow
        settingId="about-backup"
        highlighted={highlightedId === "about-backup"}
        icon={<ShieldCheck />}
        iconTone="default"
        title={t("settings.about.backupTitle")}
        titleMeta={<Badge tone="success">{t("settings.about.noSecrets")}</Badge>}
        description={t("settings.about.backupDesc")}
        control={
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={handleExport}
              className="h-8 px-3 rounded-[var(--velox-radius-md)] velox-settings-btn border text-[length:var(--velox-text-xs)] font-medium text-[var(--velox-ink)] inline-flex items-center gap-1.5 transition-colors duration-[var(--velox-dur-fast)] cursor-pointer"
            >
              <Download className="w-3.5 h-3.5 text-[var(--velox-accent-soft)]" />
              <span>{t("settings.about.export")}</span>
            </button>
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="h-8 px-3 rounded-[var(--velox-radius-md)] velox-settings-btn border text-[length:var(--velox-text-xs)] font-medium text-[var(--velox-ink)] inline-flex items-center gap-1.5 transition-colors duration-[var(--velox-dur-fast)] cursor-pointer"
            >
              <Upload className="w-3.5 h-3.5 text-[var(--velox-ink-secondary)]" />
              <span>{t("settings.about.import")}</span>
            </button>
            <input
              ref={fileInputRef}
              type="file"
              accept=".json,application/json"
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0];
                e.target.value = "";
                void handleImportFile(file);
              }}
            />
          </div>
        }
      >
        {backupNotice && (
          <div
            role="status"
            className={`px-3 py-2 rounded-[var(--velox-radius-sm)] border text-[length:var(--velox-text-xs)] ${
              backupNotice.tone === "success"
                ? "bg-[var(--velox-success-bg)]/50 border-[var(--velox-success-border)] text-[var(--velox-success-text)]"
                : "bg-[var(--velox-danger-bg)]/60 border-[var(--velox-danger-border)] text-[var(--velox-danger-text)]"
            }`}
          >
            {backupNotice.text}
          </div>
        )}
      </SettingRow>
    </SettingGroup>
  );
}
