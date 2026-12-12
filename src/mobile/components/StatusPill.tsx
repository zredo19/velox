import { memo } from "react";
import { Globe, Wifi, WifiOff, RefreshCw } from "lucide-react";
import type { ConnectionState, TransportKind } from "../connection.ts";
import { useMobileT, type MobileMessageKey } from "../i18n.ts";
import type { SessionStatus } from "../protocol.ts";

const STATUS_KEYS: Record<SessionStatus, MobileMessageKey> = {
  starting: "sessions.status.starting",
  running: "sessions.status.running",
  idle: "sessions.status.idle",
  blocked: "sessions.status.blocked",
  sleeping: "sessions.status.sleeping",
  exited: "sessions.status.exited",
};

const STATUS_STYLE: Record<SessionStatus, { dot: string; text: string; bg: string }> = {
  blocked: {
    dot: "bg-[var(--velox-danger-text)]",
    text: "text-[var(--velox-danger-text)]",
    bg: "bg-rose-500/15 border-rose-500/30",
  },
  running: {
    dot: "bg-[var(--velox-accent)]",
    text: "text-[var(--velox-accent-soft)]",
    bg: "bg-[var(--velox-accent)]/15 border-[var(--velox-accent)]/30",
  },
  starting: {
    dot: "bg-[var(--velox-info-text)]",
    text: "text-[var(--velox-info-text)]",
    bg: "bg-sky-500/15 border-sky-500/30",
  },
  idle: {
    dot: "bg-[var(--velox-success-text)]",
    text: "text-[var(--velox-success-text)]",
    bg: "bg-emerald-500/12 border-emerald-500/25",
  },
  sleeping: {
    dot: "bg-[var(--velox-ink-muted)]",
    text: "text-[var(--velox-ink-muted)]",
    bg: "bg-[var(--velox-tint)] border-[var(--velox-border)]",
  },
  exited: {
    dot: "bg-[var(--velox-ink-faint)]",
    text: "text-[var(--velox-ink-muted)]",
    bg: "bg-[var(--velox-tint)] border-[var(--velox-border)]",
  },
};

export const SessionStatusInline = memo(function SessionStatusInline({
  status,
}: {
  status: SessionStatus;
}) {
  const t = useMobileT();
  const s = STATUS_STYLE[status] ?? STATUS_STYLE.idle;
  return (
    <span className={`inline-flex items-center gap-1.5 text-[13px] font-medium leading-none shrink-0 ${s.text}`}>
      <span className={`w-2 h-2 rounded-full shrink-0 ${s.dot}`} />
      <span>{t(STATUS_KEYS[status])}</span>
    </span>
  );
});

export const SessionStatusBadge = memo(function SessionStatusBadge({
  status,
  compact = false,
}: {
  status: SessionStatus;
  compact?: boolean;
}) {
  const t = useMobileT();
  const s = STATUS_STYLE[status] ?? STATUS_STYLE.idle;
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full border font-medium leading-none shrink-0 ${s.bg} ${s.text} ${
        compact ? "px-2.5 py-1 text-[13px]" : "px-2.5 py-1 text-[14px]"
      }`}
    >
      <span className={`w-2 h-2 rounded-full shrink-0 ${s.dot}`} />
      <span>{t(STATUS_KEYS[status])}</span>
    </span>
  );
});

export const ConnectionBadge = memo(function ConnectionBadge({
  state,
  transport,
  onTapRetry,
}: {
  state: ConnectionState;
  transport?: TransportKind;
  onTapRetry?: () => void;
}) {
  const t = useMobileT();

  const config = (() => {
    switch (state) {
      case "connected": {
        const label =
          transport === "remote"
            ? t("conn.connectedRemote")
            : transport === "local"
              ? t("conn.connectedLocal")
              : t("conn.connected");
        return {
          label,
          cls: "text-[var(--velox-success-text)] bg-emerald-500/12 border-emerald-500/25",
          dot: "bg-[var(--velox-success-text)]",
          icon:
            transport === "remote" ? (
              <Globe className="w-3.5 h-3.5 shrink-0" />
            ) : (
              <Wifi className="w-3.5 h-3.5 shrink-0" />
            ),
          canRetry: false,
        };
      }
      case "connecting":
      case "authenticating":
      case "reconnecting": {
        const label =
          state === "authenticating"
            ? t("conn.authenticating")
            : state === "connecting"
              ? transport === "remote"
                ? t("conn.connectingRemote")
                : transport === "local"
                  ? t("conn.connectingLocal")
                  : t("conn.connecting")
              : transport === "remote"
                ? t("conn.reconnectingRemote")
                : transport === "local"
                  ? t("conn.reconnectingLocal")
                  : t("conn.reconnecting");
        return {
          label,
          cls: "text-[var(--velox-warning-text)] bg-amber-500/15 border-amber-500/30",
          dot: "bg-[var(--velox-warning-text)]",
          icon: <RefreshCw className="w-3.5 h-3.5 shrink-0" />,
          canRetry: true,
        };
      }
      case "authFailed":
        return {
          label: t("conn.authFailed"),
          cls: "text-[var(--velox-danger-text)] bg-rose-500/15 border-rose-500/30",
          dot: "bg-[var(--velox-danger-text)]",
          icon: <WifiOff className="w-3.5 h-3.5 shrink-0" />,
          canRetry: false,
        };
      default:
        return {
          label: t("conn.disconnected"),
          cls: "text-[var(--velox-danger-text)] bg-rose-500/15 border-rose-500/30",
          dot: "bg-[var(--velox-danger-text)]",
          icon: <WifiOff className="w-3.5 h-3.5 shrink-0" />,
          canRetry: true,
        };
    }
  })();

  if (config.canRetry && onTapRetry) {
    return (
      <button
        type="button"
        onClick={onTapRetry}
        className={`velox-tap inline-flex items-center gap-1.5 min-h-[36px] px-2.5 rounded-full border text-[13px] font-medium cursor-pointer ${config.cls}`}
      >
        {config.icon}
        <span>{config.label}</span>
      </button>
    );
  }

  return (
    <span
      className={`inline-flex items-center gap-1.5 min-h-[30px] px-2.5 rounded-full border text-[13px] font-medium ${config.cls}`}
    >
      <span className={`w-2 h-2 rounded-full shrink-0 ${config.dot}`} />
      <span>{config.label}</span>
    </span>
  );
});
