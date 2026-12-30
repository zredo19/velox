// == Lane V3 == Auto-update card inside Settings -> About.
import { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertCircle,
  CheckCircle2,
  Download,
  RefreshCw,
  RotateCcw,
  Sparkles,
} from "lucide-react";
import { useT } from "../../i18n";
import { getErrorMessage } from "../../lib/errors";
import {
  checkForUpdate,
  computeProgressPercent,
  formatBytes,
  getActiveUpdateMockMode,
  getUpdaterStatus,
  summarizeReleaseNotes,
  type UpdaterUiState,
} from "../../lib/updater";
import { announceUpdate, installUpdate, requestRestart, useUpdateNotice, withdrawUpdate } from "../../lib/updateNotice";
import { Badge } from "../ui";
import { SettingRow } from "./SettingRow";

export interface UpdateCardProps {
  highlighted?: boolean;
  onVersionResolved?: (version: string) => void;
  onConfigDirResolved?: (dir: string) => void;
}

function formatCheckedTime(iso: string): string {
  try {
    return new Date(iso).toLocaleTimeString([], {
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    });
  } catch {
    return "";
  }
}

export function UpdateCard({
  highlighted = false,
  onVersionResolved,
  onConfigDirResolved,
}: UpdateCardProps) {
  const t = useT();
  const [currentVersion, setCurrentVersion] = useState<string>("0.1.0");
  const [local, setLocal] = useState<UpdaterUiState>({ kind: "idle" });
  const mountedRef = useRef(true);
  // The title bar may be downloading it, or know of a version nobody asked for here yet.
  const notice = useUpdateNotice();
  // An offer replaces an older answer of this card, except the one that says why it failed.
  const showsOffer =
    notice?.kind === "available" &&
    notice.canInstall &&
    local.kind !== "checking" &&
    local.kind !== "unconfigured" &&
    !(local.kind === "available" && local.version === notice.version) &&
    !(local.kind === "error" && notice.failed);
  const state: UpdaterUiState =
    notice?.kind === "downloading" || notice?.kind === "ready"
      ? notice
      : notice && showsOffer
        ? { kind: "available", version: notice.version, date: null, body: null }
        : local;

  useEffect(() => {
    mountedRef.current = true;
    void getUpdaterStatus()
      .then((info) => {
        if (!mountedRef.current) return;
        if (info.currentVersion) {
          setCurrentVersion(info.currentVersion);
          onVersionResolved?.(info.currentVersion);
        }
        if (info.configDir) {
          onConfigDirResolved?.(info.configDir);
        }

        const mock = getActiveUpdateMockMode();
        if (!info.configured || mock === "unconfigured") {
          setLocal({ kind: "unconfigured" });
          return;
        }
        if (info.readyVersion) {
          setLocal({ kind: "ready", version: info.readyVersion });
        } else if (mock === "available") {
          setLocal({
            kind: "available",
            version: "0.2.0",
            date: "2026-12-13",
            body: [
              "• Always-awake sessions with coffee pin & RAM summary",
              "• First-class Settings with Ctrl+F search and JSON export",
              "• Faster startup and lower idle memory footprint",
            ].join("\n"),
          });
        } else if (mock === "upToDate") {
          setLocal({ kind: "upToDate", checkedAt: new Date().toISOString() });
        } else if (mock === "error") {
          setLocal({
            kind: "error",
            message: "Could not reach github.com (simulated network timeout)",
          });
        } else if (mock === "downloading") {
          setLocal({
            kind: "downloading",
            version: "0.2.0",
            downloaded: Math.round(7.8 * 1024 * 1024),
            total: Math.round(18.4 * 1024 * 1024),
          });
        }
      })
      .catch(() => {
        // Keep idle fallback if status cannot be fetched
      });

    return () => {
      mountedRef.current = false;
    };
  }, [onConfigDirResolved, onVersionResolved]);

  const handleCheck = useCallback(async () => {
    setLocal({ kind: "checking" });
    try {
      const res = await checkForUpdate();
      if (!mountedRef.current) return;
      if (res.currentVersion) {
        setCurrentVersion(res.currentVersion);
        onVersionResolved?.(res.currentVersion);
      }
      if (res.status === "unconfigured") {
        setLocal({ kind: "unconfigured" });
      } else if (res.status === "available" && res.version) {
        announceUpdate(res.version);
        setLocal({
          kind: "available",
          version: res.version,
          date: res.date,
          body: res.body,
        });
      } else {
        withdrawUpdate();
        setLocal({ kind: "upToDate", checkedAt: new Date().toISOString() });
      }
    } catch (err) {
      if (!mountedRef.current) return;
      setLocal({
        kind: "error",
        message: getErrorMessage(err, t("updater.err.generic")),
      });
    }
  }, [onVersionResolved, t]);

  const handleDownload = useCallback(
    async (version: string) => {
      announceUpdate(version);
      try {
        const outcome = await installUpdate();
        if (!mountedRef.current) return;
        setLocal(
          outcome === "current"
            ? { kind: "upToDate", checkedAt: new Date().toISOString() }
            : { kind: "idle" },
        );
      } catch (err) {
        if (!mountedRef.current) return;
        setLocal({
          kind: "error",
          message: getErrorMessage(err, t("updater.err.download")),
        });
      }
    },
    [t],
  );

  const icon =
    state.kind === "available" || state.kind === "ready" ? (
      <Sparkles />
    ) : state.kind === "upToDate" ? (
      <CheckCircle2 />
    ) : state.kind === "error" ? (
      <AlertCircle />
    ) : (
      <RefreshCw className={state.kind === "checking" ? "animate-spin" : ""} />
    );

  const iconTone =
    state.kind === "available" || state.kind === "ready" || state.kind === "downloading"
      ? "accent"
      : state.kind === "unconfigured"
        ? "muted"
        : "default";

  const titleMeta =
    state.kind === "unconfigured" ? (
      <Badge tone="neutral">{t("updater.badge.local")}</Badge>
    ) : state.kind === "upToDate" ? (
      <Badge tone="success">{t("updater.badge.upToDate")}</Badge>
    ) : state.kind === "available" ? (
      <Badge tone="accent" mono>
        v{state.version}
      </Badge>
    ) : state.kind === "downloading" ? (
      <Badge tone="accent">{t("updater.badge.downloading")}</Badge>
    ) : state.kind === "ready" ? (
      <Badge tone="success">{t("updater.badge.ready")}</Badge>
    ) : state.kind === "error" ? (
      <Badge tone="danger">{t("updater.badge.error")}</Badge>
    ) : (
      <Badge tone="neutral" mono>
        v{currentVersion}
      </Badge>
    );

  const description =
    state.kind === "unconfigured"
      ? t("updater.unconfiguredDesc")
      : state.kind === "checking"
        ? t("updater.checkingDesc")
        : state.kind === "upToDate"
          ? t("updater.upToDateDesc", {
              version: currentVersion,
              time: formatCheckedTime(state.checkedAt),
            })
          : state.kind === "available"
            ? state.date
              ? t("updater.availableWithDateDesc", {
                  version: state.version,
                  date: state.date.slice(0, 10),
                })
              : t("updater.availableDesc", { version: state.version })
            : state.kind === "downloading"
              ? t("updater.downloadingDesc", { version: state.version })
              : state.kind === "ready"
                ? t("updater.readyDesc", { version: state.version })
                : state.kind === "error"
                  ? t("updater.errorDesc")
                  : t("updater.idleDesc", { version: currentVersion });

  const control =
    state.kind === "unconfigured" ? null : state.kind === "checking" ? (
      <button
        type="button"
        disabled
        className="h-8 px-3 rounded-[var(--velox-radius-md)] bg-[var(--velox-elevated)] border border-[var(--velox-border)] text-[length:var(--velox-text-xs)] font-medium text-[var(--velox-ink-muted)] inline-flex items-center gap-1.5 opacity-70 cursor-not-allowed"
      >
        <RefreshCw className="w-3.5 h-3.5 animate-spin" />
        <span>{t("updater.action.checking")}</span>
      </button>
    ) : state.kind === "available" ? (
      <button
        type="button"
        onClick={() => void handleDownload(state.version)}
        className="h-8 px-3 rounded-[var(--velox-radius-md)] bg-[var(--velox-accent)] hover:opacity-90 text-[length:var(--velox-text-xs)] font-medium text-white inline-flex items-center gap-1.5 transition-opacity duration-[var(--velox-dur-fast)] cursor-pointer"
      >
        <Download className="w-3.5 h-3.5" />
        <span>{t("updater.action.install")}</span>
      </button>
    ) : state.kind === "downloading" ? null : state.kind === "ready" ? (
      <button
        type="button"
        onClick={requestRestart}
        className="h-8 px-3 rounded-[var(--velox-radius-md)] bg-[var(--velox-accent)] hover:opacity-90 text-[length:var(--velox-text-xs)] font-medium text-white inline-flex items-center gap-1.5 transition-opacity duration-[var(--velox-dur-fast)] cursor-pointer"
      >
        <RotateCcw className="w-3.5 h-3.5" />
        <span>{t("updater.action.restart")}</span>
      </button>
    ) : (
      <button
        type="button"
        onClick={() => void handleCheck()}
        className="h-8 px-3 rounded-[var(--velox-radius-md)] velox-settings-btn border text-[length:var(--velox-text-xs)] font-medium text-[var(--velox-ink)] inline-flex items-center gap-1.5 transition-colors duration-[var(--velox-dur-fast)] cursor-pointer"
      >
        <RefreshCw className="w-3.5 h-3.5 text-[var(--velox-accent-soft)]" />
        <span>
          {state.kind === "error" ? t("updater.action.retry") : t("updater.action.check")}
        </span>
      </button>
    );

  const notes = state.kind === "available" ? summarizeReleaseNotes(state.body) : [];
  const pct =
    state.kind === "downloading" ? computeProgressPercent(state.downloaded, state.total) : null;

  return (
    <SettingRow
      settingId="about-updates"
      highlighted={highlighted}
      icon={icon}
      iconTone={iconTone}
      title={t("updater.title")}
      titleMeta={titleMeta}
      description={description}
      control={control}
    >
      {state.kind === "available" && notes.length > 0 && (
        <div className="px-3 py-2.5 rounded-[var(--velox-radius-sm)] bg-[var(--velox-modal-bg)]/70 border border-[var(--velox-border-subtle)] space-y-1">
          <div className="text-[11px] font-medium text-[var(--velox-ink-secondary)]">
            {t("updater.releaseNotes")}
          </div>
          <ul className="space-y-0.5 text-[length:var(--velox-text-xs)] text-[var(--velox-ink-soft)]">
            {notes.map((line, i) => (
              <li key={i} className="truncate" title={line}>
                {line}
              </li>
            ))}
          </ul>
        </div>
      )}

      {state.kind === "downloading" && (
        <div className="space-y-1.5">
          <div className="flex items-center justify-between text-[length:var(--velox-text-xs)] font-mono tabular-nums text-[var(--velox-ink-secondary)]">
            <span>
              {state.total
                ? `${formatBytes(state.downloaded)} / ${formatBytes(state.total)}`
                : formatBytes(state.downloaded)}
            </span>
            <span>{pct !== null ? `${pct}%` : "…"}</span>
          </div>
          <div
            role="progressbar"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={pct ?? undefined}
            className="h-2 w-full overflow-hidden rounded-full bg-[var(--velox-elevated)] border border-[var(--velox-border-subtle)]"
          >
            <div
              className="h-full rounded-full bg-[var(--velox-accent)] transition-all duration-200"
              style={{ width: `${pct ?? 35}%` }}
            />
          </div>
        </div>
      )}

      {state.kind === "error" && (
        <div
          role="alert"
          className="px-3 py-2 rounded-[var(--velox-radius-sm)] bg-[var(--velox-danger-bg)]/60 border border-[var(--velox-danger-border)] text-[length:var(--velox-text-xs)] text-[var(--velox-danger-text)]"
        >
          {state.message}
        </div>
      )}
    </SettingRow>
  );
}
