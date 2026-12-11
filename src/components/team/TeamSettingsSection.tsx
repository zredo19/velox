import { useEffect, useRef, useState } from "react";
import {
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  Link2,
  Plus,
  Radio,
  ShieldAlert,
  Trash2,
} from "lucide-react";
import { getErrorMessage } from "../../lib/errors";
import {
  buildInviteCode,
  formatShortEndpointId,
  isValidEndpointId,
  isValidRelayUrl,
  parsePeerInviteInput,
} from "../../lib/teamInvite";
import type { PeerConfig, PeerStatus, TeamConfig, TeamSnapshot } from "../../types/ipc";
import { t, useT } from "../../i18n";

export const DEFAULT_TEAM_CONFIG: TeamConfig = {
  enabled: false,
  displayName: "",
  autoApproveLocal: false,
  relayUrl: "",
  peers: [],
};

export interface TeamValidationResult {
  valid: boolean;
  relayUrlError: string | null;
  peerErrors: Record<number, string>;
  summaryError: string | null;
}

export function validateTeamConfig(team: TeamConfig): TeamValidationResult {
  let relayUrlError: string | null = null;
  if (!isValidRelayUrl(team.relayUrl ?? "")) {
    relayUrlError = "Custom relay URL must be a valid https:// or http:// URL.";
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

    const rawId = (peer.endpointId ?? "").trim();
    if (rawId.length > 0) {
      const parsed = parsePeerInviteInput(rawId);
      if (!isValidEndpointId(parsed.endpointId)) {
        peerErrors[index] =
          "Invalid Velox Peer ID (expected 64-char hex ID or velox:// invite).";
      }
    }
  });

  const firstPeerErr = Object.values(peerErrors)[0] ?? null;
  const summaryError = relayUrlError ?? firstPeerErr;
  return {
    valid: !summaryError,
    relayUrlError,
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

function renderPeerPathBadge(peerStatus: PeerStatus | null) {
  if (!peerStatus) return null;
  if (!peerStatus.online) {
    return (
      <span
        title={peerStatus.lastError ?? "Offline"}
        className="px-1.5 py-0.5 rounded bg-[var(--velox-elevated)] border border-[var(--velox-border)] text-[10.5px] font-mono text-[var(--velox-ink-muted)] shrink-0"
      >
        Offline
      </span>
    );
  }
  const rttSuffix = peerStatus.rttMs != null ? ` · ${peerStatus.rttMs} ms` : "";
  if (peerStatus.connectionKind === "direct") {
    return (
      <span
        title="Encrypted direct UDP P2P connection"
        className="px-1.5 py-0.5 rounded bg-emerald-500/15 border border-emerald-500/35 text-[10.5px] font-mono tabular-nums text-[var(--velox-success-text)] shrink-0"
      >
        Direct{rttSuffix}
      </span>
    );
  }
  if (peerStatus.connectionKind === "relay") {
    return (
      <span
        title="Encrypted P2P connection via relay (NAT traversal fallback)"
        className="px-1.5 py-0.5 rounded bg-amber-500/15 border border-amber-500/35 text-[10.5px] font-mono tabular-nums text-[var(--velox-warning-text)] shrink-0"
      >
        Relay{rttSuffix}
      </span>
    );
  }
  return (
    <span className="px-1.5 py-0.5 rounded bg-emerald-500/15 border border-emerald-500/35 text-[10.5px] font-mono text-[var(--velox-success-text)] shrink-0">
      Online
    </span>
  );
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
  const [copiedMode, setCopiedMode] = useState<"invite" | "id" | null>(null);
  const [copyError, setCopyError] = useState<string | null>(null);
  const [advancedOpen, setAdvancedOpen] = useState(
    () => Boolean(value.relayUrl?.trim()) || Boolean(validation.relayUrlError),
  );
  const [fullControlError, setFullControlError] = useState<string | null>(null);
  const [togglingPeer, setTogglingPeer] = useState<string | null>(null);
  const copyTimerRef = useRef<number | undefined>(undefined);

  useEffect(() => () => window.clearTimeout(copyTimerRef.current), []);

  useEffect(() => {
    if (validation.relayUrlError) {
      setAdvancedOpen(true);
    }
  }, [validation.relayUrlError]);

  const myEndpointId = teamStatus?.endpointId ?? null;
  const effectiveDisplayName = value.displayName.trim() || teamStatus?.displayName || "";
  const inviteCode = myEndpointId
    ? buildInviteCode(myEndpointId, effectiveDisplayName)
    : teamStatus?.inviteCode ?? null;

  const copyText = async (text: string, mode: "invite" | "id") => {
    if (!text) return;
    setCopyError(null);
    try {
      await navigator.clipboard.writeText(text);
      setCopiedMode(mode);
      window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => setCopiedMode(null), 1600);
    } catch {
      setCopyError("Clipboard copy failed");
    }
  };

  const updatePeer = (index: number, patch: Partial<PeerConfig>) => {
    const nextPeers = value.peers.map((p, i) =>
      i === index ? { ...p, ...patch } : p,
    );
    onChange({ ...value, peers: nextPeers });
  };

  const handlePeerIdChange = (index: number, raw: string) => {
    const peer = value.peers[index];
    if (!peer) return;
    const parsed = parsePeerInviteInput(raw);
    if (parsed.fromInviteUri && isValidEndpointId(parsed.endpointId)) {
      const patch: Partial<PeerConfig> = { endpointId: parsed.endpointId };
      if (!peer.name.trim() && parsed.suggestedName) {
        patch.name = parsed.suggestedName;
      }
      updatePeer(index, patch);
      return;
    }
    updatePeer(index, { endpointId: raw });
  };

  const addPeer = () => {
    onChange({
      ...value,
      peers: [...value.peers, { name: "", endpointId: "", fullControl: false }],
    });
  };

  const handleToggleFullControl = async (
    index: number,
    peer: PeerConfig,
    nextEnabled: boolean,
  ) => {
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

  let statusPillLabel = "Disabled";
  let statusPillClass =
    "bg-[var(--velox-elevated)] border-[var(--velox-border)] text-[var(--velox-ink-soft)]";
  let statusPillTitle: string | undefined;

  if (teamStatus?.serverError) {
    statusPillLabel = "P2P Error";
    statusPillClass =
      "bg-rose-500/12 border-rose-500/35 text-[var(--velox-danger-text)]";
    statusPillTitle = teamStatus.serverError;
  } else if (teamStatus?.enabled) {
    if (teamStatus.endpointReady && teamStatus.homeRelayUrl) {
      statusPillLabel = "P2P Ready · Relay connected";
      statusPillClass =
        "bg-emerald-500/12 border-emerald-500/30 text-[var(--velox-success-text)]";
      statusPillTitle = `Home relay: ${teamStatus.homeRelayUrl}`;
    } else if (teamStatus.endpointReady) {
      statusPillLabel = "P2P Ready";
      statusPillClass =
        "bg-emerald-500/12 border-emerald-500/30 text-[var(--velox-success-text)]";
      statusPillTitle = "Direct P2P / LAN ready";
    } else {
      statusPillLabel = "Starting P2P…";
      statusPillClass =
        "bg-amber-500/12 border-amber-500/30 text-[var(--velox-warning-text)]";
    }
  }

  return (
    <section className={embedded ? "space-y-3.5" : "space-y-3.5 pt-4 border-t border-[var(--velox-border-subtle)]"}>
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-[12.5px] font-medium text-[var(--velox-ink)]">
          {t("team.title")}
        </h3>
        <span
          title={statusPillTitle}
          className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full border text-[10.5px] font-mono ${statusPillClass}`}
        >
          <Radio className="w-3 h-3 shrink-0" />
          <span>{statusPillLabel}</span>
        </span>
      </div>

      {/* Live server error line */}
      {teamStatus?.serverError && (
        <div className="px-3 py-2 rounded-lg border text-[11.5px] font-mono bg-rose-500/10 border-rose-500/28 text-[var(--velox-danger-text)]">
          {teamStatus.serverError}
        </div>
      )}

      {/* My Velox Identity card — always visible so user can copy before enabling */}
      <div className="p-3 rounded-xl bg-[var(--velox-canvas)]/80 border border-[var(--velox-border-subtle)] space-y-2">
        <div className="flex items-center justify-between gap-2">
          <div className="min-w-0">
            <div className="text-[11.5px] font-medium text-[var(--velox-ink)]">
              My Velox Identity
            </div>
            <div
              title={myEndpointId ?? undefined}
              className="text-[11px] font-mono text-[var(--velox-ink-soft)] truncate select-all"
            >
              {myEndpointId ? formatShortEndpointId(myEndpointId) : "Loading identity…"}
            </div>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              disabled={!myEndpointId}
              onClick={() => myEndpointId && void copyText(myEndpointId, "id")}
              title="Copy raw Velox EndpointId"
              className="h-8 px-2.5 rounded-lg bg-[var(--velox-elevated)] hover:bg-[var(--velox-hover)] disabled:opacity-40 border border-[var(--velox-border)] text-[11.5px] text-[var(--velox-ink-secondary)] hover:text-[var(--velox-ink)] inline-flex items-center gap-1.5 cursor-pointer"
            >
              {copiedMode === "id" ? (
                <Check className="w-3.5 h-3.5 text-[var(--velox-success-text)]" />
              ) : (
                <Copy className="w-3.5 h-3.5" />
              )}
              <span>{copiedMode === "id" ? "Copied" : "ID"}</span>
            </button>

            <button
              type="button"
              disabled={!inviteCode}
              onClick={() => inviteCode && void copyText(inviteCode, "invite")}
              title="Copy 1-click velox:// invite link"
              className="h-8 px-3 rounded-lg bg-[var(--velox-accent)]/15 hover:bg-[var(--velox-accent)]/25 disabled:opacity-40 border border-[var(--velox-accent)]/35 text-[11.5px] font-medium text-[var(--velox-accent-soft)] inline-flex items-center gap-1.5 cursor-pointer"
            >
              {copiedMode === "invite" ? (
                <Check className="w-3.5 h-3.5 text-[var(--velox-success-text)]" />
              ) : (
                <Link2 className="w-3.5 h-3.5" />
              )}
              <span>{copiedMode === "invite" ? "Copied" : "Copy invite"}</span>
            </button>
          </div>
        </div>

        <p className="text-[11px] text-[var(--velox-ink-soft)] leading-relaxed">
          Share your invite with a teammate and add theirs below. Encrypted peer-to-peer — no
          Tailscale or server required.
        </p>

        {copyError && (
          <div className="text-[11px] text-[var(--velox-danger-text)]">{copyError}</div>
        )}
      </div>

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
          onClick={() => onChange({ ...value, autoApproveLocal: !value.autoApproveLocal })}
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
            No teammates added yet. Click &quot;Add peer&quot; and paste a teammate&apos;s{" "}
            <span className="font-mono">velox://</span> invite.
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
              const missingId = !peer.endpointId?.trim();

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
                      className={`w-[30%] h-8 px-2.5 rounded-lg bg-[var(--velox-canvas)] border text-[12px] text-[var(--velox-ink)] placeholder:text-[var(--velox-ink-faint)] outline-none focus:border-[var(--velox-accent)]/60 ${
                        rowError ? "border-rose-500/50" : "border-[var(--velox-border)]"
                      }`}
                    />
                    <input
                      type="text"
                      value={peer.endpointId ?? ""}
                      placeholder="Peer ID or velox:// invite"
                      onChange={(e) => handlePeerIdChange(index, e.target.value)}
                      onPaste={(e) => {
                        const pasted = e.clipboardData.getData("text");
                        const parsed = parsePeerInviteInput(pasted);
                        if (parsed.fromInviteUri && isValidEndpointId(parsed.endpointId)) {
                          e.preventDefault();
                          handlePeerIdChange(index, pasted);
                        }
                      }}
                      className={`flex-1 h-8 px-2.5 rounded-lg bg-[var(--velox-canvas)] border text-[11.5px] font-mono text-[var(--velox-ink)] placeholder:text-[var(--velox-ink-faint)] outline-none focus:border-[var(--velox-accent)]/60 ${
                        rowError ? "border-rose-500/50" : "border-[var(--velox-border)]"
                      }`}
                    />
                    {renderPeerPathBadge(peerStatus)}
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

                  {missingId && peer.name.trim().length > 0 && (
                    <div className="text-[11px] text-[var(--velox-warning-text)] pl-0.5">
                      Paste teammate&apos;s Velox ID to reconnect without Tailscale.
                    </div>
                  )}

                  {peerStatus && !peerStatus.online && peerStatus.lastError && !missingId && (
                    <div
                      title={peerStatus.lastError}
                      className="text-[11px] text-[var(--velox-ink-muted)] truncate pl-0.5"
                    >
                      {peerStatus.lastError}
                    </div>
                  )}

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

      {/* Collapsed Advanced (Custom relay) disclosure */}
      <div className="rounded-lg border border-[var(--velox-border-subtle)] bg-[var(--velox-canvas)]/50 overflow-hidden">
        <button
          type="button"
          onClick={() => setAdvancedOpen((v) => !v)}
          aria-expanded={advancedOpen}
          className="w-full px-3 py-2 flex items-center justify-between text-[11.5px] text-[var(--velox-ink-secondary)] hover:text-[var(--velox-ink)] cursor-pointer"
        >
          <span className="inline-flex items-center gap-1.5">
            {advancedOpen ? (
              <ChevronDown className="w-3.5 h-3.5" />
            ) : (
              <ChevronRight className="w-3.5 h-3.5" />
            )}
            <span>Advanced (Custom relay)</span>
          </span>
          {value.relayUrl?.trim() && (
            <span className="text-[10.5px] font-mono text-[var(--velox-accent-soft)] truncate max-w-[180px]">
              Custom
            </span>
          )}
        </button>

        {advancedOpen && (
          <div className="px-3 pb-3 pt-1 space-y-1.5 border-t border-[var(--velox-border-subtle)]">
            <label className="block text-[11px] text-[var(--velox-ink-soft)]">
              Relay URL (leave empty to use n0 public relays)
            </label>
            <input
              type="text"
              value={value.relayUrl ?? ""}
              placeholder="Default (n0 public relays)"
              onChange={(e) => onChange({ ...value, relayUrl: e.target.value })}
              className={`w-full h-8 px-2.5 rounded-lg bg-[var(--velox-canvas)] border text-[12px] font-mono text-[var(--velox-ink)] placeholder:text-[var(--velox-ink-faint)] outline-none focus:border-[var(--velox-accent)]/60 ${
                validation.relayUrlError
                  ? "border-rose-500/50"
                  : "border-[var(--velox-border)]"
              }`}
            />
            {validation.relayUrlError && (
              <div className="text-[11px] text-[var(--velox-danger-text)]">
                {validation.relayUrlError}
              </div>
            )}
          </div>
        )}
      </div>
    </section>
  );
}
