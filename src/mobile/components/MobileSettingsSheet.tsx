import { memo, useState } from "react";
import { Bell, BellOff, Globe, LogOut, Monitor, X } from "lucide-react";
import type { ConnectionSnapshot } from "../connection.ts";
import { getMobileLocale, setMobileLocale, useMobileT } from "../i18n.ts";
import { ConnectionBadge } from "./StatusPill.tsx";

export interface MobileSettingsSheetProps {
  open: boolean;
  conn: ConnectionSnapshot;
  canEnableNotifications: boolean;
  notificationsEnabled: boolean;
  onEnableNotifications: () => void;
  onUnpair: () => void;
  onClose: () => void;
}

export const MobileSettingsSheet = memo(function MobileSettingsSheet({
  open,
  conn,
  canEnableNotifications,
  notificationsEnabled,
  onEnableNotifications,
  onUnpair,
  onClose,
}: MobileSettingsSheetProps) {
  const t = useMobileT();
  const locale = getMobileLocale();
  const [confirmUnpair, setConfirmUnpair] = useState(false);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-40 flex flex-col justify-end bg-[var(--velox-backdrop)]"
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          setConfirmUnpair(false);
          onClose();
        }
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={t("settings.title")}
        className="w-full max-h-[82dvh] flex flex-col rounded-t-3xl bg-[var(--velox-surface)] border-t border-[var(--velox-border-strong)] velox-safe-bottom"
      >
        <div className="shrink-0 flex items-center justify-between px-5 pt-4 pb-3 border-b border-[var(--velox-border-subtle)]">
          <h2 className="text-[19px] font-semibold text-[var(--velox-ink)]">
            {t("settings.title")}
          </h2>
          <button
            type="button"
            onClick={() => {
              setConfirmUnpair(false);
              onClose();
            }}
            aria-label={t("newSession.closeAria")}
            className="velox-tap w-[44px] h-[44px] rounded-xl bg-[var(--velox-elevated)] border border-[var(--velox-border)] text-[var(--velox-ink-secondary)] flex items-center justify-center cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="flex-1 velox-mobile-scroll px-5 py-4 space-y-5">
          {/* Paired machine card */}
          <div className="rounded-2xl bg-[var(--velox-elevated)] border border-[var(--velox-border)] p-4 flex items-center justify-between gap-3">
            <div className="flex items-center gap-3 min-w-0">
              <div className="w-10 h-10 rounded-xl bg-[var(--velox-surface)] border border-[var(--velox-border)] flex items-center justify-center shrink-0">
                <Monitor className="w-5 h-5 text-[var(--velox-accent-soft)]" />
              </div>
              <div className="min-w-0">
                <div className="text-[13px] text-[var(--velox-ink-muted)]">
                  {t("settings.machineLabel")}
                </div>
                <div className="text-[16px] font-semibold text-[var(--velox-ink)] truncate">
                  {conn.machineName || "Velox"}
                </div>
                <div className="text-[12.5px] text-[var(--velox-ink-secondary)]">
                  {conn.transport === "remote"
                    ? t("conn.transportRemote")
                    : t("conn.transportLocal")}
                </div>
              </div>
            </div>
            <ConnectionBadge state={conn.state} transport={conn.transport} />
          </div>

          {/* Language selector */}
          <div>
            <div className="flex items-center gap-2 text-[15px] font-medium text-[var(--velox-ink-secondary)] mb-2">
              <Globe className="w-4 h-4" />
              <span>{t("conn.language")}</span>
            </div>
            <div className="grid grid-cols-2 gap-2.5">
              {(
                [
                  { id: "es", label: "Español" },
                  { id: "en", label: "English" },
                ] as const
              ).map((opt) => {
                const active = locale === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setMobileLocale(opt.id)}
                    className={`velox-tap min-h-[48px] rounded-2xl border text-[15px] font-semibold cursor-pointer ${
                      active
                        ? "bg-[var(--velox-active)] border-[var(--velox-accent)] text-[var(--velox-ink)]"
                        : "bg-[var(--velox-elevated)] border-[var(--velox-border)] text-[var(--velox-ink-secondary)]"
                    }`}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Optional system notifications (HTTPS only) */}
          {canEnableNotifications && (
            <button
              type="button"
              onClick={onEnableNotifications}
              className={`velox-tap w-full min-h-[50px] px-4 rounded-2xl border flex items-center justify-between text-[15px] font-medium cursor-pointer ${
                notificationsEnabled
                  ? "bg-emerald-500/12 border-emerald-500/35 text-[var(--velox-success-text)]"
                  : "bg-[var(--velox-elevated)] border-[var(--velox-border)] text-[var(--velox-ink)]"
              }`}
            >
              <span className="flex items-center gap-2.5">
                {notificationsEnabled ? (
                  <Bell className="w-5 h-5" />
                ) : (
                  <BellOff className="w-5 h-5 text-[var(--velox-ink-muted)]" />
                )}
                <span>{notificationsEnabled ? t("notify.enabled") : t("notify.enable")}</span>
              </span>
            </button>
          )}

          {/* Unpair phone */}
          <div className="pt-1 border-t border-[var(--velox-border-subtle)]">
            {confirmUnpair ? (
              <div className="rounded-2xl bg-rose-500/10 border border-rose-500/35 p-3.5 space-y-3">
                <p className="text-[15px] text-[var(--velox-ink)]">
                  {t("conn.unpairConfirm", { machine: conn.machineName || "Velox" })}
                </p>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => setConfirmUnpair(false)}
                    className="velox-tap min-h-[46px] rounded-xl bg-[var(--velox-elevated)] border border-[var(--velox-border)] text-[15px] font-medium text-[var(--velox-ink-secondary)] cursor-pointer"
                  >
                    {t("newSession.closeAria")}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setConfirmUnpair(false);
                      onClose();
                      onUnpair();
                    }}
                    className="velox-tap min-h-[46px] rounded-xl bg-rose-500/20 border border-rose-500/45 text-[15px] font-semibold text-[var(--velox-danger-text)] cursor-pointer"
                  >
                    {t("conn.unpair")}
                  </button>
                </div>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => setConfirmUnpair(true)}
                className="velox-tap w-full min-h-[48px] px-4 rounded-2xl bg-[var(--velox-elevated)] border border-[var(--velox-border)] text-[15px] font-medium text-[var(--velox-danger-text)] flex items-center justify-center gap-2 cursor-pointer"
              >
                <LogOut className="w-4 h-4" />
                <span>{t("conn.unpair")}</span>
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
});
