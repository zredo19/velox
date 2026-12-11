import { useEffect, useRef, useState } from "react";
import { Check, Copy, Eye, EyeOff, KeyRound, Plus, ShieldAlert, Trash2 } from "lucide-react";
import { getErrorMessage } from "../../lib/errors";
import { veloxApi } from "../../lib/tauri";
import type { PeerConfig, PeerStatus, TeamConfig, TeamSnapshot } from "../../types/ipc";
import { t, useT } from "../../i18n";

export const DEFAULT_TEAM_CONFIG: TeamConfig = {
  enabled: false,
  displayName: "",
  listenPort: 43120,
  bindHost: "",
  token: "",
  autoApproveLocal: false,
  peers: [],
};

export interface TeamValidationResult {
  valid: boolean;
  listenPortError: string | null;
  peerErrors: Record<number, string>;
  summaryError: string | null;
}

export function validateTeamConfig(team: TeamConfig): TeamValidationResult {
  let listenPortError: string | null = null;
  if (
    !Number.isInteger(team.listenPort) ||
    team.listenPort < 1 ||
    team.listenPort > 65535
  ) {
    listenPortError = t("team.err.listenPort");
  }

  const peerErrors: Record<number, string> = {};
  const seenNames = new Map<string, number>();

  team.peers.forEach((peer, index) => {
    const trimmedName = peer.name.trim();
    if (!trimmedName) {
      peerErrors[index] = t("team.err.nameRequired");
      return;
    }

    const key = trimmedName.toLowerCase();
    const firstIndex = seenNames.get(key);
    if (firstIndex !== undefined) {
      peerErrors[index] = t("team.err.duplicate", { name: trimmedName });
      if (!peerErrors[firstIndex]) {
        peerErrors[firstIndex] = t("team.err.duplicate", { name: trimmedName });
      }
      return;
    }
    seenNames.set(key, index);

    if (
      !Number.isInteger(peer.port) ||
      peer.port < 1 ||
      peer.port > 65535
    ) {
      peerErrors[index] = t("team.err.port");
    }
  });

  const firstPeerErr = Object.values(peerErrors)[0] ?? null;
  const summaryError = listenPortError ?? firstPeerErr;
  return {
    valid: !summaryError,
    listenPortError,
    peerErrors,
    summaryError,
  };
}

export interface TeamSettingsSectionProps {
  value: TeamConfig;
  teamStatus: TeamSnapshot | null;
  validation: TeamValidationResult;
  /** Names of peers already persisted in config.toml so Control total can toggle live immediately. */
  savedPeerNames?: string[];
  onTogglePeerFullControl?: (peerName: string, enabled: boolean) => Promise<void>;
  onChange: (next: TeamConfig) => void;
  /** Omits top divider when rendered inside its own dedicated Settings tab. */
  embedded?: boolean;
}

export function TeamSettingsSection({
  value,
  teamStatus,
  validation,
  savedPeerNames = [],
  onTogglePeerFullControl,
  onChange,
  embedded = false,
}: TeamSettingsSectionProps) {
  useT();
  const [showToken, setShowToken] = useState(false);
  const [generating, setGenerating] = useState(false);
  const [copied, setCopied] = useState(false);
  const [tokenError, setTokenError] = useState<string | null>(null);
  const [fullControlError, setFullControlError] = useState<string | null>(null);
  const [togglingPeer, setTogglingPeer] = useState<string | null>(null);
  const copyTimerRef = useRef<number | undefined>(undefined);

  useEffect(() => () => window.clearTimeout(copyTimerRef.current), []);

  const handleGenerateToken = async () => {
    setGenerating(true);
    setTokenError(null);
    try {
      const token = await veloxApi.generateTeamToken();
      onChange({ ...value, token });
    } catch (err) {
      setTokenError(getErrorMessage(err, t("team.err.token")));
    } finally {
      setGenerating(false);
    }
  };

  const handleCopyToken = async () => {
    if (!value.token) return;
    try {
      await navigator.clipboard.writeText(value.token);
      setCopied(true);
      window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => setCopied(false), 1500);
    } catch {
      setTokenError(t("team.err.clipboard"));
    }
  };

  const updatePeer = (index: number, patch: Partial<PeerConfig>) => {
    const nextPeers = value.peers.map((p, i) =>
      i === index ? { ...p, ...patch } : p,
    );
    onChange({ ...value, peers: nextPeers });
  };

  const addPeer = () => {
    onChange({
      ...value,
      peers: [...value.peers, { name: "", host: "", port: 43120, fullControl: false }],
    });
  };

  const handleToggleFullControl = async (index: number, peer: PeerConfig, nextEnabled: boolean) => {
    setFullControlError(null);
    updatePeer(index, { fullControl: nextEnabled });
    const trimmed = peer.name.trim();
    const isSaved =
      trimmed.length > 0 &&
      savedPeerNames.some((n) => n.toLowerCase() === trimmed.toLowerCase());
    if (isSaved && onTogglePeerFullControl) {
      setTogglingPeer(trimmed.toLowerCase());
      try {
        await onTogglePeerFullControl(trimmed, nextEnabled);
      } catch (err) {
        updatePeer(index, { fullControl: !nextEnabled });
        setFullControlError(
          getErrorMessage(err, t("team.err.fullControl")),
        );
      } finally {
        setTogglingPeer(null);
      }
    }
  };

  const findPeerStatus = (peerName: string): PeerStatus | null => {
    const trimmed = peerName.trim();
    if (!trimmed || !teamStatus) return null;
    return (
      teamStatus.peers.find(
        (p) => p.name.toLowerCase() === trimmed.toLowerCase(),
      ) ?? null
    );
  };

  const removePeer = (index: number) => {
    onChange({
      ...value,
      peers: value.peers.filter((_, i) => i !== index),
    });
  };

  return (
    <section className={embedded ? "space-y-3.5" : "space-y-3.5 pt-4 border-t border-[var(--velox-border-subtle)]"}>
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-[12.5px] font-medium text-[var(--velox-ink)]">
          {t("team.title")}
        </h3>
        <span className="text-[11px] font-mono tabular-nums text-[var(--velox-ink-soft)]">
          {t("team.tailscaleIp", { ip: teamStatus?.tailscaleIp ?? t("team.notDetected") })}
        </span>
      </div>

      {/* Live server status line */}
      {teamStatus && (teamStatus.listenAddr || teamStatus.serverError) && (
        <div
          className={`px-3 py-2 rounded-lg border text-[11.5px] font-mono ${
            teamStatus.listenAddr
              ? "bg-emerald-500/10 border-emerald-500/28 text-[var(--velox-success-text)]"
              : "bg-rose-500/10 border-rose-500/28 text-[var(--velox-danger-text)]"
          }`}
        >
          {teamStatus.listenAddr
            ? t("team.listening", { addr: teamStatus.listenAddr })
            : teamStatus.serverError}
        </div>
      )}

      <div className="flex items-center justify-between gap-4 px-3.5 py-2.5 rounded-[var(--velox-radius-md)] bg-[var(--velox-canvas)]/80 border border-[var(--velox-border-subtle)]">
        <div>
          <div className="text-[length:var(--velox-text-md)] text-[var(--velox-ink)]">
            {t("team.enable")}
          </div>
          <div className="text-[length:var(--velox-text-xs)] text-[var(--velox-ink-soft)]">
            {t("team.enable.hint")}
          </div>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={value.enabled}
          aria-label={t("team.enable")}
          onClick={() => onChange({ ...value, enabled: !value.enabled })}
          className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full border transition-colors duration-[var(--velox-dur-base)] cursor-pointer ${
            value.enabled
              ? "bg-[var(--velox-accent)] border-[var(--velox-accent)]"
              : "bg-[var(--velox-elevated)] border-[var(--velox-border-strong)]"
          }`}
        >
          <span
            className={`inline-block h-3.5 w-3.5 rounded-full bg-white shadow-sm transition-transform duration-[var(--velox-dur-base)] ${
              value.enabled ? "translate-x-[18px]" : "translate-x-[2px]"
            }`}
          />
        </button>
      </div>

      <div className="grid grid-cols-3 gap-2.5">
        <div>
          <label className="block text-[11.5px] text-[var(--velox-ink-secondary)] mb-1">
            {t("team.displayName")}
          </label>
          <input
            type="text"
            value={value.displayName}
            placeholder="Rodolfo"
            onChange={(e) =>
              onChange({ ...value, displayName: e.target.value })
            }
            className="w-full h-9 px-2.5 rounded-lg bg-[var(--velox-canvas)] border border-[var(--velox-border)] text-[12.5px] text-[var(--velox-ink)] placeholder:text-[var(--velox-ink-faint)] outline-none focus:border-[var(--velox-accent)]/60"
          />
        </div>

        <div>
          <label className="block text-[11.5px] text-[var(--velox-ink-secondary)] mb-1">
            {t("team.listenPort")}
          </label>
          <input
            type="number"
            min={1}
            max={65535}
            value={Number.isNaN(value.listenPort) ? "" : value.listenPort}
            onChange={(e) => {
              const parsed = e.target.value === "" ? 0 : Number(e.target.value);
              onChange({ ...value, listenPort: Math.trunc(parsed) });
            }}
            className={`w-full h-9 px-2.5 rounded-lg bg-[var(--velox-canvas)] border text-[12.5px] font-mono tabular-nums text-[var(--velox-ink)] outline-none focus:border-[var(--velox-accent)]/60 ${
              validation.listenPortError
                ? "border-rose-500/50"
                : "border-[var(--velox-border)]"
            }`}
          />
        </div>

        <div>
          <label className="block text-[11.5px] text-[var(--velox-ink-secondary)] mb-1">
            {t("team.bindHost")}
          </label>
          <input
            type="text"
            value={value.bindHost}
            placeholder={t("team.bindHost.placeholder")}
            onChange={(e) => onChange({ ...value, bindHost: e.target.value })}
            className="w-full h-9 px-2.5 rounded-lg bg-[var(--velox-canvas)] border border-[var(--velox-border)] text-[12px] font-mono text-[var(--velox-ink)] placeholder:text-[var(--velox-ink-faint)] outline-none focus:border-[var(--velox-accent)]/60"
          />
        </div>
      </div>

      {validation.listenPortError && (
        <div className="text-[11.5px] text-[var(--velox-danger-text)]">
          {validation.listenPortError}
        </div>
      )}

      <div>
        <label className="block text-[11.5px] text-[var(--velox-ink-secondary)] mb-1">
          {t("team.token")}
        </label>
        <div className="flex items-center gap-1.5">
          <div className="relative flex-1">
            <input
              type={showToken ? "text" : "password"}
              value={value.token}
              placeholder={t("team.token.placeholder")}
              onChange={(e) => {
                setTokenError(null);
                onChange({ ...value, token: e.target.value });
              }}
              className="w-full h-9 pl-2.5 pr-8 rounded-lg bg-[var(--velox-canvas)] border border-[var(--velox-border)] text-[12px] font-mono text-[var(--velox-ink)] placeholder:text-[var(--velox-ink-faint)] outline-none focus:border-[var(--velox-accent)]/60"
            />
            <button
              type="button"
              onClick={() => setShowToken((v) => !v)}
              title={showToken ? t("team.token.hide") : t("team.token.show")}
              aria-label={showToken ? t("team.token.hide") : t("team.token.show")}
              className="absolute right-1.5 top-1/2 -translate-y-1/2 h-6 w-6 flex items-center justify-center rounded text-[var(--velox-ink-soft)] hover:text-[var(--velox-ink)] cursor-pointer"
            >
              {showToken ? (
                <EyeOff className="w-3.5 h-3.5" />
              ) : (
                <Eye className="w-3.5 h-3.5" />
              )}
            </button>
          </div>

          <button
            type="button"
            disabled={generating}
            onClick={() => void handleGenerateToken()}
            className="h-9 px-2.5 rounded-lg bg-[var(--velox-elevated)] hover:bg-[var(--velox-hover)] disabled:opacity-50 border border-[var(--velox-border)] text-[12px] text-[var(--velox-ink)] inline-flex items-center gap-1.5 cursor-pointer shrink-0"
          >
            <KeyRound className="w-3.5 h-3.5 text-[var(--velox-accent-soft)]" />
            <span>{generating ? "…" : t("team.token.generate")}</span>
          </button>

          <button
            type="button"
            disabled={!value.token}
            onClick={() => void handleCopyToken()}
            className="h-9 px-2.5 rounded-lg bg-[var(--velox-elevated)] hover:bg-[var(--velox-hover)] disabled:opacity-40 border border-[var(--velox-border)] text-[12px] text-[var(--velox-ink)] inline-flex items-center gap-1.5 cursor-pointer shrink-0"
          >
            {copied ? (
              <Check className="w-3.5 h-3.5 text-[var(--velox-success-text)]" />
            ) : (
              <Copy className="w-3.5 h-3.5 text-[var(--velox-ink-secondary)]" />
            )}
            <span>{copied ? t("team.token.copied") : t("team.token.copy")}</span>
          </button>
        </div>
        {tokenError && (
          <div className="mt-1 text-[11.5px] text-[var(--velox-danger-text)]">{tokenError}</div>
        )}
      </div>

      <div className="flex items-center justify-between gap-4 px-3.5 py-2.5 rounded-[var(--velox-radius-md)] bg-[var(--velox-canvas)]/80 border border-[var(--velox-border-subtle)]">
        <div>
          <div className="text-[length:var(--velox-text-md)] text-[var(--velox-ink)]">
            {t("team.autoApprove")}
          </div>
          <div className="text-[length:var(--velox-text-xs)] text-[var(--velox-ink-soft)]">
            {t("team.autoApprove.hint")}
          </div>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={value.autoApproveLocal}
          aria-label={t("team.autoApprove")}
          onClick={() =>
            onChange({ ...value, autoApproveLocal: !value.autoApproveLocal })
          }
          className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full border transition-colors duration-[var(--velox-dur-base)] cursor-pointer ${
            value.autoApproveLocal
              ? "bg-[var(--velox-accent)] border-[var(--velox-accent)]"
              : "bg-[var(--velox-elevated)] border-[var(--velox-border-strong)]"
          }`}
        >
          <span
            className={`inline-block h-3.5 w-3.5 rounded-full bg-white shadow-sm transition-transform duration-[var(--velox-dur-base)] ${
              value.autoApproveLocal ? "translate-x-[18px]" : "translate-x-[2px]"
            }`}
          />
        </button>
      </div>

      {/* Peers editor */}
      <div className="space-y-2">
        <div className="flex items-center justify-between">
          <span className="text-[12px] text-[var(--velox-ink-secondary)]">{t("team.peers")}</span>
          <button
            type="button"
            onClick={addPeer}
            className="h-7 px-2.5 rounded-md bg-[var(--velox-accent)]/15 hover:bg-[var(--velox-accent)]/25 border border-[var(--velox-accent)]/30 text-[11.5px] font-medium text-[var(--velox-accent-soft)] inline-flex items-center gap-1 cursor-pointer"
          >
            <Plus className="w-3 h-3" />
            <span>{t("team.addPeer")}</span>
          </button>
        </div>

        {value.peers.length === 0 ? (
          <div className="px-3 py-2.5 rounded-lg bg-[var(--velox-canvas)]/80 border border-[var(--velox-border-subtle)] text-[11.5px] text-[var(--velox-ink-soft)]">
            {t("team.noPeers")}
          </div>
        ) : (
          <div className="space-y-2">
            {value.peers.map((peer, index) => {
              const rowError = validation.peerErrors[index];
              const peerStatus = findPeerStatus(peer.name);
              const peerLabel = peerStatus?.displayName || peer.name.trim() || t("team.peerFallback");
              const localOn = Boolean(peer.fullControl);
              const remoteOn = Boolean(peerStatus?.remoteFullControl);
              const mutualActive = Boolean(peerStatus?.fullControlActive && localOn);
              const isBusy =
                togglingPeer !== null &&
                togglingPeer === peer.name.trim().toLowerCase();

              let fcStatusLabel = t("team.fullControl.off");
              let fcStatusClass = "text-[var(--velox-ink-soft)]";
              if (mutualActive) {
                fcStatusLabel = t("team.fullControl.active");
                fcStatusClass =
                  "px-1.5 py-0.5 rounded bg-emerald-500/15 border border-emerald-500/35 text-[var(--velox-success-text)] font-medium";
              } else if (localOn) {
                fcStatusLabel = t("team.fullControl.waiting", { peer: peerLabel });
                fcStatusClass =
                  "px-1.5 py-0.5 rounded bg-amber-500/12 border border-amber-500/30 text-[var(--velox-warning-text)]";
              } else if (remoteOn) {
                fcStatusLabel = t("team.fullControl.remoteOn", { peer: peerLabel });
                fcStatusClass = "text-[var(--velox-info-text)]";
              }

              return (
                <div
                  key={index}
                  className="p-2.5 rounded-lg bg-[var(--velox-canvas)]/80 border border-[var(--velox-border-subtle)] space-y-2"
                >
                  <div className="flex items-center gap-1.5">
                    <input
                      type="text"
                      value={peer.name}
                      placeholder={t("team.peer.name")}
                      onChange={(e) =>
                        updatePeer(index, { name: e.target.value })
                      }
                      className={`w-[32%] h-8 px-2.5 rounded-lg bg-[var(--velox-canvas)] border text-[12px] text-[var(--velox-ink)] placeholder:text-[var(--velox-ink-faint)] outline-none focus:border-[var(--velox-accent)]/60 ${
                        rowError ? "border-rose-500/50" : "border-[var(--velox-border)]"
                      }`}
                    />
                    <input
                      type="text"
                      value={peer.host}
                      placeholder={t("team.peer.host")}
                      onChange={(e) =>
                        updatePeer(index, { host: e.target.value })
                      }
                      className="flex-1 h-8 px-2.5 rounded-lg bg-[var(--velox-canvas)] border border-[var(--velox-border)] text-[12px] font-mono text-[var(--velox-ink)] placeholder:text-[var(--velox-ink-faint)] outline-none focus:border-[var(--velox-accent)]/60"
                    />
                    <input
                      type="number"
                      min={1}
                      max={65535}
                      value={Number.isNaN(peer.port) ? "" : peer.port}
                      onChange={(e) => {
                        const parsed =
                          e.target.value === "" ? 0 : Number(e.target.value);
                        updatePeer(index, { port: Math.trunc(parsed) });
                      }}
                      className={`w-[82px] h-8 px-2 rounded-lg bg-[var(--velox-canvas)] border text-[12px] font-mono tabular-nums text-[var(--velox-ink)] outline-none focus:border-[var(--velox-accent)]/60 ${
                        rowError ? "border-rose-500/50" : "border-[var(--velox-border)]"
                      }`}
                    />
                    <button
                      type="button"
                      onClick={() => removePeer(index)}
                      title={t("team.peer.remove")}
                      aria-label={t("team.peer.remove")}
                      className="h-8 w-8 flex items-center justify-center rounded-lg text-[var(--velox-ink-soft)] hover:text-[var(--velox-danger-text)] hover:bg-rose-500/15 transition-colors cursor-pointer shrink-0"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>

                  {/* Mutual "Control total" toggle per peer */}
                  <div className="flex items-center justify-between gap-3 pt-1.5 border-t border-[var(--velox-border-subtle)]">
                    <div className="flex items-center gap-2 min-w-0 flex-wrap">
                      <span className="inline-flex items-center gap-1.5 text-[11.5px] font-medium text-[var(--velox-ink)]">
                        <ShieldAlert
                          className={`w-3.5 h-3.5 shrink-0 ${
                            mutualActive
                              ? "text-[var(--velox-success-text)]"
                              : localOn
                                ? "text-[var(--velox-warning-text)]"
                                : "text-[var(--velox-ink-soft)]"
                          }`}
                        />
                        <span>{t("team.fullControl")}</span>
                      </span>
                      <span className={`text-[11px] truncate ${fcStatusClass}`}>
                        {fcStatusLabel}
                      </span>
                    </div>

                    <button
                      type="button"
                      role="switch"
                      aria-checked={localOn}
                      aria-label={t("team.fullControl.aria", { peer: peerLabel })}
                      disabled={isBusy}
                      onClick={() => void handleToggleFullControl(index, peer, !localOn)}
                      className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full border transition-colors cursor-pointer disabled:opacity-50 ${
                        localOn
                          ? mutualActive
                            ? "bg-emerald-500 border-emerald-400"
                            : "bg-amber-500 border-amber-400"
                          : "bg-[var(--velox-elevated)] border-[var(--velox-border-strong)]"
                      }`}
                    >
                      <span
                        className={`inline-block h-3.5 w-3.5 rounded-full bg-white shadow-sm transition-transform ${
                          localOn ? "translate-x-[18px]" : "translate-x-[2px]"
                        }`}
                      />
                    </button>
                  </div>

                  {rowError && (
                    <div className="text-[11px] text-[var(--velox-danger-text)] pl-1">
                      {rowError}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
        {fullControlError && (
          <div className="px-2.5 py-1.5 rounded-lg bg-rose-500/10 border border-rose-500/25 text-[11.5px] text-[var(--velox-danger-text)]">
            {fullControlError}
          </div>
        )}
      </div>
    </section>
  );
}
