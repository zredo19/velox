import { lazy, memo, Suspense, useCallback, useEffect } from "react";
import { useT } from "../../i18n";
import {
  AGENT_PRODUCT_NAMES,
  dispatchAgentInstall,
  installedPresetOf,
} from "../../lib/agentInstall";
import { agentInstallApi } from "../../lib/agentInstallApi";
import { useAgentInstall } from "../../lib/useAgentInstall";
import type { AgentKind, AgentPreset, SessionRecord } from "../../types/ipc";

const AgentInstallDialog = lazy(() =>
  import("./AgentInstallViews").then((m) => ({ default: m.AgentInstallDialog })),
);
const AgentInstallCards = lazy(() =>
  import("./AgentInstallViews").then((m) => ({ default: m.AgentInstallCards })),
);

export interface AgentInstallHostProps {
  presets: AgentPreset[];
  onPresets: (presets: AgentPreset[]) => void;
  /** The install tab exists: show it. */
  onSessionStarted: (session: SessionRecord) => void;
  onLaunchPreset: (presetId: string) => void;
}

/**
 * Mounted once in App. Owns the install confirmation and the small status cards; any "Install"
 * button only calls `requestAgentInstall(kind)`.
 */
export const AgentInstallHost = memo(function AgentInstallHost({
  presets,
  onPresets,
  onSessionStarted,
  onLaunchPreset,
}: AgentInstallHostProps) {
  const t = useT();
  const { asking, jobs } = useAgentInstall();

  const refresh = useCallback(async () => {
    const next = await agentInstallApi.refreshPresets();
    onPresets(next);
    dispatchAgentInstall({ type: "detected", presets: next });
  }, [onPresets]);

  useEffect(() => {
    let active = true;
    let unlisten: (() => void) | undefined;
    void agentInstallApi
      .onFinished((event) => {
        dispatchAgentInstall({ type: "finished", event });
        void refresh().catch(() => {});
      })
      .then((stop) => {
        if (active) unlisten = stop;
        else stop();
      })
      .catch(() => {
        // Outside the Tauri runtime there is nothing to listen to.
      });
    return () => {
      active = false;
      unlisten?.();
    };
  }, [refresh]);

  const handleConfirm = useCallback(
    async (kind: AgentKind) => {
      const session = await agentInstallApi.install(
        kind,
        t("agentInstall.tabTitle", { agent: AGENT_PRODUCT_NAMES[kind] }),
      );
      dispatchAgentInstall({ type: "started", kind, sessionId: session.id });
      onSessionStarted(session);
    },
    [onSessionStarted, t],
  );

  const handleOpen = useCallback(
    (kind: AgentKind) => {
      const preset = installedPresetOf(presets, kind);
      if (!preset) return;
      dispatchAgentInstall({ type: "dismiss", kind });
      onLaunchPreset(preset.id);
    },
    [presets, onLaunchPreset],
  );

  return (
    <Suspense fallback={null}>
      {asking && <AgentInstallDialog key={asking} kind={asking} onConfirm={handleConfirm} />}
      {jobs.length > 0 && (
        <AgentInstallCards jobs={jobs} onOpenAgent={handleOpen} onCheckAgain={refresh} />
      )}
    </Suspense>
  );
});
