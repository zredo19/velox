/** Agent installer IPC, with an interactive stand-in for `pnpm dev` in a browser. */
import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import type { AgentKind, AgentPreset, SessionRecord } from "../types/ipc";
import type { AgentInstallerInfo, AgentInstallFinishedEvent } from "./agentInstall";
import { veloxApi } from "./tauri";

export interface AgentInstallApi {
  listInstallers: () => Promise<AgentInstallerInfo[]>;
  /** Runs the vendor's installer of `kind` in a new visible tab. */
  install: (kind: AgentKind, title: string) => Promise<SessionRecord>;
  /** Looks for the agents again, including PATH entries added since Velox started. */
  refreshPresets: () => Promise<AgentPreset[]>;
  onFinished: (cb: (event: AgentInstallFinishedEvent) => void) => Promise<UnlistenFn>;
}

const tauriInstallApi: AgentInstallApi = {
  listInstallers: () => invoke<AgentInstallerInfo[]>("list_agent_installers"),
  install: (kind, title) =>
    invoke<SessionRecord>("install_agent", { kind, title, cols: 120, rows: 34 }),
  refreshPresets: () => invoke<AgentPreset[]>("refresh_agent_presets"),
  onFinished: (cb) =>
    listen<AgentInstallFinishedEvent>("agent-install-finished", (e) => cb(e.payload)),
};

function createDevMock(): AgentInstallApi {
  const callbacks = new Set<(event: AgentInstallFinishedEvent) => void>();
  const info = (
    kind: AgentKind,
    vendor: string,
    command: string,
    docsUrl: string,
    missingNode = false,
  ): AgentInstallerInfo => ({ kind, vendor, command, docsUrl, missingNode });
  return {
    listInstallers: async () => [
      info("claude", "Anthropic", "irm https://claude.ai/install.ps1 | iex", "https://code.claude.com/docs/en/setup"),
      info("agy", "Google", "irm https://antigravity.google/cli/install.ps1 | iex", "https://antigravity.google/docs/getting-started"),
      info("codex", "OpenAI", "irm https://chatgpt.com/codex/install.ps1 | iex", "https://github.com/openai/codex"),
      info("opencode", "OpenCode", "npm install -g @opencode/cli", "https://opencode.ai/docs/", true),
    ],
    install: async (kind, title) => {
      const session = await veloxApi.createSession({ presetId: "shell", title, cols: 120, rows: 34 });
      window.setTimeout(() => {
        const event = { sessionId: session.id, kind, installed: kind !== "codex" };
        for (const cb of callbacks) cb(event);
      }, 3000);
      return session;
    },
    refreshPresets: () => veloxApi.listAgentPresets(),
    onFinished: async (cb) => {
      callbacks.add(cb);
      return () => callbacks.delete(cb);
    },
  };
}

export const agentInstallApi: AgentInstallApi =
  typeof import.meta.env !== "undefined" &&
  import.meta.env.DEV &&
  !(typeof window !== "undefined" && "__TAURI_INTERNALS__" in window)
    ? createDevMock()
    : tauriInstallApi;
