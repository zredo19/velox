import { useCallback, useEffect, useRef, useState } from "react";
import { QrCode, Trash2 } from "lucide-react";
import { useT } from "../../i18n";
import { getErrorMessage } from "../../lib/errors";
import type {
  MobileConfig,
  MobilePairingInfo,
  MobileStatus,
  VeloxConfig,
} from "../../types/ipc";
import { mobileApi } from "./mobileApi";
import {
  DEFAULT_MOBILE_CONFIG,
  classifyMobileStatus,
  pairedSince,
  sortDevices,
  svgDataUrl,
  takeMobilePairingRequest,
  validateMobileConfig,
} from "./mobileSettings";

export interface MobileSettingsSectionProps {
  /** Stored config (changes here apply live, saved on top of it like the notifications toggle). */
  config: VeloxConfig | null;
  onSave: (next: VeloxConfig) => Promise<void>;
  /** Keeps the settings draft in step after a live save. */
  onApplied?: (mobile: MobileConfig) => void;
}

const inputClass =
  "w-full h-9 px-2.5 rounded-lg bg-[var(--velox-canvas)] border border-[var(--velox-border)] text-[12px] text-[var(--velox-ink)] placeholder:text-[var(--velox-ink-faint)] outline-none focus:border-[var(--velox-accent)]/60";

function formatTime(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime())
    ? iso
    : d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

function formatDateTime(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime())
    ? iso
    : d.toLocaleString([], { dateStyle: "medium", timeStyle: "short" });
}

/** Settings section "Mobile": switch, status, pairing QR and paired phones. */
export function MobileSettingsSection({ config, onSave, onApplied }: MobileSettingsSectionProps) {
  const t = useT();
  const stored = config?.mobile ?? DEFAULT_MOBILE_CONFIG;
  const [status, setStatus] = useState<MobileStatus | null>(null);
  const [pairing, setPairing] = useState<MobilePairingInfo | null>(null);
  const [pairedName, setPairedName] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [advanced, setAdvanced] = useState<MobileConfig>(stored);
  const devicesAtPairingRef = useRef<MobileStatus["devices"]>([]);
  const sectionRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    setAdvanced(stored);
    // Only when the stored values change, not on every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    stored.enabled,
    stored.port,
    stored.bindHost,
    stored.machineName,
    stored.tailscaleServe,
    stored.serveHttpsPort,
  ]);

  // Live status while the section is on screen (event-driven, no polling).
  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | undefined;
    void mobileApi
      .getStatus()
      .then((s) => !disposed && setStatus(s))
      .catch(() => {});
    void mobileApi
      .onUpdated((s) => setStatus(s))
      .then((u) => {
        if (disposed) u();
        else unlisten = u;
      })
      .catch(() => {});
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);

  // A new phone showed up while the QR was open: close it.
  useEffect(() => {
    if (!pairing || !status) return;
    const added = pairedSince(devicesAtPairingRef.current, status.devices);
    if (added) {
      setPairing(null);
      setPairedName(added.name);
    }
  }, [pairing, status]);

  const kind = classifyMobileStatus(status, stored.enabled);
  const running = kind === "running";

  const apply = useCallback(
    async (next: MobileConfig) => {
      if (!config) return;
      setBusy(true);
      setError(null);
      try {
        await onSave({ ...config, mobile: next });
        onApplied?.(next);
        if (!next.enabled) setPairing(null);
      } catch (err) {
        setError(t("mobile.err.generic", { detail: getErrorMessage(err, "") }));
      } finally {
        setBusy(false);
      }
    },
    [config, onSave, onApplied, t],
  );

  const startPairing = useCallback(async () => {
    setError(null);
    setPairedName(null);
    try {
      devicesAtPairingRef.current = status?.devices ?? [];
      setPairing(await mobileApi.startPairing());
    } catch (err) {
      setError(getErrorMessage(err, t("mobile.pair.needsRunning")));
    }
  }, [status, t]);

  // Opened from the command palette ("Pair phone"): scroll here and pair right away.
  const pairingRequestedRef = useRef<boolean | null>(null);
  if (pairingRequestedRef.current === null) pairingRequestedRef.current = takeMobilePairingRequest();
  useEffect(() => {
    if (!pairingRequestedRef.current) return;
    // After the modal's own focus-on-open frame, which would scroll back to the top.
    const timer = window.setTimeout(
      () => sectionRef.current?.scrollIntoView({ block: "start", behavior: "smooth" }),
      120,
    );
    return () => window.clearTimeout(timer);
  }, []);
  // Also set by "Turn on and pair": pair as soon as the server is reachable.
  const [pairRequested, setPairRequested] = useState(Boolean(pairingRequestedRef.current));
  useEffect(() => {
    if (pairRequested && running) {
      pairingRequestedRef.current = false;
      setPairRequested(false);
      void startPairing();
    }
  }, [pairRequested, running, startPairing]);

  const enableAndPair = () => {
    setPairRequested(true);
    void apply({ ...stored, enabled: true });
  };

  const revoke = async (deviceId: string) => {
    setError(null);
    try {
      setStatus(await mobileApi.revokeDevice(deviceId));
    } catch (err) {
      setError(t("mobile.err.generic", { detail: getErrorMessage(err, "") }));
    }
  };

  const applyAdvanced = () => {
    const res = validateMobileConfig(advanced);
    if (!res.ok) {
      setError(
        t(
          res.error === "port"
            ? "mobile.err.port"
            : res.error === "servePort"
              ? "mobile.err.servePort"
              : "mobile.err.bindHost",
        ),
      );
      return;
    }
    void apply(res.value);
  };

  const statusText = (() => {
    switch (kind) {
      case "off":
        return t("mobile.status.off");
      case "starting":
        return t("mobile.status.starting");
      case "running":
        return t("mobile.status.running", { url: status?.url ?? "" });
      case "noTailscale":
        return t("mobile.status.noTailscale");
      case "unsafeBind":
        return t("mobile.status.unsafeBind");
      default:
        return t("mobile.status.error", { detail: status?.error ?? "" });
    }
  })();
  const statusTone =
    kind === "running"
      ? "text-emerald-500"
      : kind === "off" || kind === "starting"
        ? "text-[var(--velox-ink-soft)]"
        : "text-[var(--velox-danger-text)]";

  const devices = sortDevices(status?.devices ?? []);
  const connected = new Set(status?.connectedDeviceIds ?? []);
  const advancedDirty =
    advanced.port !== stored.port ||
    advanced.bindHost !== stored.bindHost ||
    advanced.machineName !== stored.machineName ||
    advanced.tailscaleServe !== stored.tailscaleServe ||
    advanced.serveHttpsPort !== stored.serveHttpsPort;

  return (
    <section
      ref={sectionRef}
      className="space-y-3.5"
    >
      {status?.tailscaleIp && (
        <div className="flex items-center justify-end">
          <span className="text-[11px] font-mono tabular-nums text-[var(--velox-ink-soft)]">
            Tailscale: {status.tailscaleIp}
          </span>
        </div>
      )}

      <div className="flex items-center justify-between gap-4 px-3.5 py-2.5 rounded-[var(--velox-radius-md)] bg-[var(--velox-canvas)]/80 border border-[var(--velox-border-subtle)]">
        <div>
          <div className="text-[length:var(--velox-text-md)] text-[var(--velox-ink)]">{t("mobile.enable")}</div>
          <div className="text-[length:var(--velox-text-xs)] text-[var(--velox-ink-soft)]">
            {t("mobile.enable.hint")}
          </div>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={stored.enabled}
          aria-label={t("mobile.enable")}
          disabled={busy || !config}
          onClick={() => void apply({ ...stored, enabled: !stored.enabled })}
          className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full border transition-colors duration-[var(--velox-dur-base)] cursor-pointer disabled:opacity-50 ${
            stored.enabled
              ? "bg-[var(--velox-accent)] border-[var(--velox-accent)]"
              : "bg-[var(--velox-elevated)] border-[var(--velox-border-strong)]"
          }`}
        >
          <span
            className={`inline-block h-3.5 w-3.5 rounded-full bg-white shadow-sm transition-transform duration-[var(--velox-dur-base)] ${
              stored.enabled ? "translate-x-[18px]" : "translate-x-[2px]"
            }`}
          />
        </button>
      </div>

      <div className={`text-[11.5px] break-all ${statusTone}`}>{statusText}</div>
      {running && status && !status.assetsAvailable && (
        <div className="text-[11.5px] text-amber-500">{t("mobile.noAssets")}</div>
      )}

      {pairRequested && !stored.enabled && (
        <button
          type="button"
          disabled={busy || !config}
          onClick={enableAndPair}
          className="h-8 px-3 inline-flex items-center gap-1.5 rounded-lg text-[12.5px] bg-[var(--velox-accent)] text-white disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
        >
          <QrCode className="w-3.5 h-3.5" />
          {t("mobile.enableAndPair")}
        </button>
      )}

      {stored.enabled && (
        <div className="space-y-3">
          <ol className="list-decimal pl-5 space-y-0.5 text-[11.5px] text-[var(--velox-ink-secondary)]">
            <li>{t("mobile.steps.1")}</li>
            <li>{t("mobile.steps.2")}</li>
            <li>{t("mobile.steps.3")}</li>
          </ol>

          <button
            type="button"
            disabled={!running}
            title={running ? undefined : t("mobile.pair.needsRunning")}
            onClick={() => void startPairing()}
            className="h-8 px-3 inline-flex items-center gap-1.5 rounded-lg text-[12.5px] bg-[var(--velox-accent)] text-white disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
          >
            <QrCode className="w-3.5 h-3.5" />
            {pairing ? t("mobile.pair.again") : t("mobile.pair")}
          </button>

          {pairing && (
            <div className="flex flex-col sm:flex-row items-center gap-4 p-3 rounded-lg bg-[var(--velox-canvas)]/80 border border-[var(--velox-border-subtle)]">
              <img
                src={svgDataUrl(pairing.qrSvg)}
                alt={t("mobile.pair.qrAlt")}
                className="w-48 h-48 rounded-md bg-white p-1 shrink-0"
              />
              <div className="min-w-0 space-y-1.5">
                <div className="text-[11.5px] text-[var(--velox-ink-secondary)]">
                  {t("mobile.pair.code")}
                </div>
                <div className="text-[22px] font-mono font-semibold tracking-[0.2em] text-[var(--velox-ink)] select-all">
                  {pairing.code}
                </div>
                <div className="text-[11px] font-mono text-[var(--velox-ink-soft)] break-all select-all">
                  {pairing.url}
                </div>
                <div className="text-[11px] text-[var(--velox-ink-soft)]">
                  {t("mobile.pair.expires", { time: formatTime(pairing.expiresAt) })}
                </div>
              </div>
            </div>
          )}
          {pairedName && (
            <div className="text-[11.5px] text-emerald-500">
              {t("mobile.pair.done", { name: pairedName })}
            </div>
          )}
        </div>
      )}

      <div className="space-y-1.5">
        <div className="text-[11.5px] text-[var(--velox-ink-secondary)]">
          {t("mobile.devices.title")}
        </div>
        {devices.length === 0 ? (
          <div className="text-[11.5px] text-[var(--velox-ink-soft)]">
            {t("mobile.devices.empty")}
          </div>
        ) : (
          <ul className="space-y-1">
            {devices.map((d) => (
              <li
                key={d.id}
                className="flex items-center justify-between gap-3 px-3 py-2 rounded-lg bg-[var(--velox-canvas)]/80 border border-[var(--velox-border-subtle)]"
              >
                <div className="min-w-0">
                  <div className="text-[12.5px] text-[var(--velox-ink)] truncate flex items-center gap-2">
                    {d.name}
                    {connected.has(d.id) && (
                      <span className="text-[10.5px] px-1.5 rounded bg-emerald-500/15 text-emerald-500">
                        {t("mobile.devices.connected")}
                      </span>
                    )}
                  </div>
                  <div className="text-[11px] text-[var(--velox-ink-soft)]">
                    {t("mobile.devices.lastSeen", { when: formatDateTime(d.lastSeenAt) })}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => void revoke(d.id)}
                  title={t("mobile.devices.removeTitle", { name: d.name })}
                  className="h-7 px-2 inline-flex items-center gap-1 rounded-md text-[12px] text-[var(--velox-ink-secondary)] hover:text-[var(--velox-danger-text)] hover:bg-[var(--velox-hover)] cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  {t("mobile.devices.remove")}
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>

      <details className="group">
        <summary className="text-[11.5px] text-[var(--velox-ink-secondary)] cursor-pointer select-none">
          {t("mobile.advanced")}
        </summary>
        <div className="mt-2 grid grid-cols-3 gap-2.5">
          <div>
            <label className="block text-[11.5px] text-[var(--velox-ink-secondary)] mb-1">
              {t("mobile.port")}
            </label>
            <input
              type="number"
              min={1024}
              max={65535}
              value={Number.isNaN(advanced.port) ? "" : advanced.port}
              onChange={(e) =>
                setAdvanced({ ...advanced, port: Math.trunc(Number(e.target.value || 0)) })
              }
              className={`${inputClass} font-mono tabular-nums`}
            />
          </div>
          <div>
            <label className="block text-[11.5px] text-[var(--velox-ink-secondary)] mb-1">
              {t("mobile.bindHost")}
            </label>
            <input
              type="text"
              value={advanced.bindHost}
              placeholder={t("mobile.bindHost.placeholder")}
              onChange={(e) => setAdvanced({ ...advanced, bindHost: e.target.value })}
              className={`${inputClass} font-mono`}
            />
          </div>
          <div>
            <label className="block text-[11.5px] text-[var(--velox-ink-secondary)] mb-1">
              {t("mobile.machineName")}
            </label>
            <input
              type="text"
              value={advanced.machineName}
              placeholder={status?.machineName ?? ""}
              onChange={(e) => setAdvanced({ ...advanced, machineName: e.target.value })}
              className={inputClass}
            />
          </div>
        </div>
        <label className="mt-2.5 flex items-center justify-between gap-4 px-3 py-2 rounded-lg bg-[var(--velox-canvas)]/80 border border-[var(--velox-border-subtle)] cursor-pointer">
          <div>
            <div className="text-[12px] text-[var(--velox-ink)]">{t("mobile.serve")}</div>
            <div className="text-[11px] text-[var(--velox-ink-soft)]">{t("mobile.serve.hint")}</div>
          </div>
          <input
            type="checkbox"
            checked={advanced.tailscaleServe}
            onChange={(e) => setAdvanced({ ...advanced, tailscaleServe: e.target.checked })}
            className="w-4 h-4 accent-[var(--velox-accent)] cursor-pointer"
          />
        </label>
        {advanced.tailscaleServe && (
          <div className="mt-2 w-1/3">
            <label className="block text-[11.5px] text-[var(--velox-ink-secondary)] mb-1">
              {t("mobile.serveHttpsPort")}
            </label>
            <input
              type="number"
              min={1}
              max={65535}
              value={Number.isNaN(advanced.serveHttpsPort) ? "" : advanced.serveHttpsPort}
              onChange={(e) =>
                setAdvanced({
                  ...advanced,
                  serveHttpsPort: Math.trunc(Number(e.target.value || 0)),
                })
              }
              className={` font-mono tabular-nums`}
            />
          </div>
        )}
        <div className="mt-2 flex justify-end">
          <button
            type="button"
            disabled={!advancedDirty || busy || !config}
            onClick={applyAdvanced}
            className="h-8 px-3 rounded-lg text-[12.5px] border border-[var(--velox-border)] text-[var(--velox-ink)] hover:bg-[var(--velox-hover)] disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
          >
            {t("mobile.apply")}
          </button>
        </div>
      </details>

      {error && <div className="text-[11.5px] text-[var(--velox-danger-text)]">{error}</div>}
    </section>
  );
}
