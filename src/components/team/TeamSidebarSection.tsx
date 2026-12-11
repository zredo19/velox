import { memo } from "react";
import { formatShortEndpointId } from "../../lib/teamInvite";
import type { RemoteSessionInfo, TeamSnapshot } from "../../types/ipc";
import { AgentIcon } from "../icons/AgentIcons";
import { getSessionStatusDotClass } from "./taskStyles";
import { useT } from "../../i18n";

export interface SelectedRemoteTarget {
  peer: string;
  sessionId: string;
}

export interface TeamSidebarSectionProps {
  team: TeamSnapshot | null;
  selectedRemote: SelectedRemoteTarget | null;
  onSelectRemote: (target: SelectedRemoteTarget) => void;
  onOpenSettings?: () => void;
}

export const TeamSidebarSection = memo(function TeamSidebarSection({
  team,
  selectedRemote,
  onSelectRemote,
  onOpenSettings,
}: TeamSidebarSectionProps) {
  const t = useT();
  if (!team?.enabled) return null;

  if (team.peers.length === 0) {
    return (
      <div className="pt-2.5 mt-2 border-t border-[var(--velox-border-subtle)]">
        <div className="px-2 pb-1 text-[11px] text-[var(--velox-ink-muted)]">
          {t("teamSidebar.title")}
        </div>
        {onOpenSettings ? (
          <button
            type="button"
            onClick={onOpenSettings}
            className="w-full px-2 py-1 text-left text-[11.5px] text-[var(--velox-ink-muted)] hover:text-[var(--velox-ink-secondary)] transition-colors cursor-pointer"
          >
            {t("teamSidebar.addHint")}
          </button>
        ) : (
          <div className="px-2 py-1 text-[11.5px] text-[var(--velox-ink-muted)]">
            {t("teamSidebar.addHint")}
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="pt-2.5 mt-2 border-t border-[var(--velox-border-subtle)] space-y-3">
      {team.peers.map((peer) => {
        const displayLabel = peer.displayName || peer.name;
        const shortId = peer.endpointId ? formatShortEndpointId(peer.endpointId) : "no ID";
        const pathLabel = peer.online
          ? peer.connectionKind === "direct"
            ? `Direct${peer.rttMs != null ? ` ${peer.rttMs} ms` : ""}`
            : peer.connectionKind === "relay"
              ? `Relay${peer.rttMs != null ? ` ${peer.rttMs} ms` : ""}`
              : "Online"
          : "Offline";
        const peerTitle = `${displayLabel} · ${pathLabel} (${shortId})`;

        return (
          <div key={peer.name} className="space-y-1">
            <div
              className="px-2 pb-0.5 flex items-center justify-between text-[11px] text-[var(--velox-ink-muted)]"
              title={peerTitle}
            >
              <div className="flex items-center gap-1.5 min-w-0">
                <span
                  className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                    peer.online ? "bg-emerald-500" : "bg-[var(--velox-ink-faint)]"
                  }`}
                />
                <span className="truncate font-medium text-[var(--velox-ink-secondary)]">
                  {peer.name}
                </span>
                {peer.online && peer.connectionKind && (
                  <span
                    className={`shrink-0 text-[9.5px] font-mono tabular-nums ${
                      peer.connectionKind === "direct"
                        ? "text-[var(--velox-success-text)]/80"
                        : "text-[var(--velox-warning-text)]/80"
                    }`}
                  >
                    {peer.connectionKind === "direct" ? "P2P" : "relay"}
                  </span>
                )}
                {peer.fullControlActive && (
                  <span
                    title={t("team.fullControl.mutual")}
                    className="shrink-0 px-1 py-0 rounded bg-amber-500/18 border border-amber-500/35 text-[9.5px] font-medium text-[var(--velox-warning-text)]"
                  >
                    {t("teamSidebar.controlBadge")}
                  </span>
                )}
              </div>
              <span className="font-mono text-[10.5px] tabular-nums shrink-0">
                {peer.sessions.length}
              </span>
            </div>

            {!peer.online ? (
              <div
                title={peer.lastError ?? undefined}
                className="px-2.5 py-1.5 text-[11.5px] text-[var(--velox-ink-muted)]"
              >
                {t("teamSidebar.offline")}
              </div>
            ) : peer.sessions.length === 0 ? (
              <div className="px-2.5 py-1 text-[11.5px] text-[var(--velox-ink-faint)]">
                {t("teamSidebar.noShared")}
              </div>
            ) : (
              <div className="space-y-1">
                {peer.sessions.map((session) => (
                  <RemoteSessionRow
                    key={`${peer.name}:${session.id}`}
                    peerName={peer.name}
                    session={session}
                    isActive={
                      selectedRemote?.peer === peer.name &&
                      selectedRemote?.sessionId === session.id
                    }
                    onSelect={() =>
                      onSelectRemote({ peer: peer.name, sessionId: session.id })
                    }
                  />
                ))}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
});

interface RemoteSessionRowProps {
  peerName: string;
  session: RemoteSessionInfo;
  isActive: boolean;
  onSelect: () => void;
}

const RemoteSessionRow = memo(function RemoteSessionRow({
  peerName,
  session,
  isActive,
  onSelect,
}: RemoteSessionRowProps) {
  const effectiveKind = session.activeAgent ?? session.agentKind;
  const isAsleep = session.status === "sleeping" || session.status === "exited";
  const secondaryLine = session.summary ?? session.folder;

  return (
    <div
      role="button"
      tabIndex={0}
      onClick={onSelect}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onSelect();
        }
      }}
      className={`group relative flex items-center gap-2.5 px-2.5 py-2 rounded-lg transition-colors cursor-pointer ${
        isActive
          ? "velox-row-active bg-[var(--velox-active)] border border-[var(--velox-border)]"
          : "velox-row border border-transparent hover:bg-[var(--velox-elevated)]"
      }`}
    >
      <div className="shrink-0" title={session.status}>
        <span className="flex w-[18px] h-[18px]">
          <AgentIcon
            kind={effectiveKind}
            className="w-[18px] h-[18px]"
            active={!isAsleep}
            blocked={session.status === "blocked"}
          />
        </span>
      </div>

      <div className="flex-1 min-w-0">
        <div className="flex items-center gap-1.5 min-w-0">
          <span
            className={`truncate text-[12.5px] font-medium ${
              isAsleep
                ? "text-[var(--velox-ink-soft)]"
                : "text-[var(--velox-ink)]"
            }`}
          >
            {session.title}
          </span>
          <span
            className="shrink-0 px-1 py-0.2 rounded text-[10px] font-medium bg-[var(--velox-tint)]"
            style={{ color: "var(--velox-peer-text)" }}
          >
            {peerName}
          </span>
          <span
            title={session.status}
            className={`w-1.5 h-1.5 rounded-full shrink-0 ml-auto ${getSessionStatusDotClass(
              session.status,
            )}`}
          />
        </div>
        <div
          title={secondaryLine}
          className="truncate text-[11px] font-mono text-[var(--velox-ink-muted)]"
        >
          {secondaryLine}
        </div>
      </div>
    </div>
  );
});
