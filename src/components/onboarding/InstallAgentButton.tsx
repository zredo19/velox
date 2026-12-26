import { Download } from "lucide-react";
import { useT } from "../../i18n";
import {
  AGENT_PRODUCT_NAMES,
  isInstalling,
  missingAgentKinds,
  requestAgentInstall,
} from "../../lib/agentInstall";
import { useAgentInstall } from "../../lib/useAgentInstall";
import type { AgentKind, AgentPreset } from "../../types/ipc";
import { AgentIcon } from "../icons/AgentIcons";

/** "Install" for one missing agent. Opens the confirmation; nothing runs from here. */
export function InstallAgentButton({
  kind,
  beforeAsk,
}: {
  kind: AgentKind;
  beforeAsk?: () => void;
}) {
  const t = useT();
  const installing = isInstalling(useAgentInstall(), kind);
  return (
    <button
      type="button"
      disabled={installing}
      aria-label={t("agentInstall.title", { agent: AGENT_PRODUCT_NAMES[kind] })}
      onClick={() => {
        beforeAsk?.();
        requestAgentInstall(kind);
      }}
      className="shrink-0 h-7 px-2.5 rounded-[var(--velox-radius-sm)] bg-[var(--velox-accent)] hover:brightness-110 active:scale-[0.98] text-[length:var(--velox-text-xs)] font-semibold text-[var(--velox-accent-fg)] inline-flex items-center gap-1 transition-all cursor-pointer disabled:opacity-50 disabled:cursor-default"
    >
      <Download className="w-3 h-3" />
      <span>{installing ? t("agentInstall.installing") : t("agentInstall.install")}</span>
    </button>
  );
}

/** Launcher row with the agents this PC does not have yet. */
export function MissingAgentsRow({
  presets,
  beforeAsk,
}: {
  presets: readonly AgentPreset[];
  beforeAsk: () => void;
}) {
  const t = useT();
  const missing = missingAgentKinds(presets);
  if (missing.length === 0) return null;
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2 px-3 py-2 rounded-[var(--velox-radius-md)] bg-[var(--velox-canvas)]/70 border border-[var(--velox-border-subtle)]">
      <span className="text-[length:var(--velox-text-sm)] text-[var(--velox-ink-muted)]">
        {t("agentInstall.missingRow")}
      </span>
      {missing.map((kind) => (
        <span
          key={kind}
          className="inline-flex items-center gap-1.5 text-[length:var(--velox-text-sm)] font-medium text-[var(--velox-ink)]"
        >
          <AgentIcon kind={kind} className="w-3.5 h-3.5" />
          {AGENT_PRODUCT_NAMES[kind]}
          <InstallAgentButton kind={kind} beforeAsk={beforeAsk} />
        </span>
      ))}
    </div>
  );
}
