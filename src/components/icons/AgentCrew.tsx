import { memo } from "react";
import { useT } from "../../i18n";
import { isAgentInUse } from "../../lib/agentsInUse";
import type { AgentKind } from "../../types/ipc";
import { AgentIcon } from "./AgentIcons";

const CREW: readonly { kind: AgentKind; name: string }[] = [
  { kind: "claude", name: "Claude" },
  { kind: "agy", name: "Antigravity" },
  { kind: "opencode", name: "OpenCode" },
  { kind: "codex", name: "Codex" },
];

/** The agents in use, at the foot of the sidebar, as the same marks the rows use. Click to launch;
 *  "+ New" offers them all. */
export const AgentCrew = memo(function AgentCrew({
  usedAgents,
  onLaunch,
  className = "",
}: {
  usedAgents: readonly AgentKind[];
  onLaunch?: (kind: AgentKind) => void;
  className?: string;
}) {
  const t = useT();
  return (
    <div
      role="group"
      className={`velox-crew flex items-center justify-around px-4 pt-1.5 pb-3 ${className}`}
      aria-label={t("sidebar.agents")}
    >
      {CREW.filter(({ kind }) => isAgentInUse(kind, usedAgents)).map(({ kind, name }) => (
        <button
          key={kind}
          type="button"
          title={t("launcher.launch", { agent: name })}
          aria-label={t("launcher.launch", { agent: name })}
          className="velox-crew-button"
          onClick={() => onLaunch?.(kind)}
        >
          <AgentIcon kind={kind} className="w-[18px] h-[18px]" />
        </button>
      ))}
    </div>
  );
});
