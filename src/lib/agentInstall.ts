/**
 * State of the "Install" buttons: which agent is waiting for confirmation and how each running
 * installer is going. The command itself lives in Rust (`agent_install.rs`); the UI only names
 * the agent. Kept outside React so the welcome guide, the launcher and the status card share it.
 */
import type { AgentKind, AgentPreset } from "../types/ipc";

/** What the backend tells about an installer, for the confirmation dialog. */
export interface AgentInstallerInfo {
  kind: AgentKind;
  vendor: string;
  /** Exact command that will run. */
  command: string;
  docsUrl: string;
  /** The command needs Node.js and it is not on this PC. */
  missingNode: boolean;
}

/** Payload of the `agent-install-finished` event. */
export interface AgentInstallFinishedEvent {
  sessionId: string;
  kind: AgentKind;
  installed: boolean;
}

export type AgentInstallPhase = "running" | "installed" | "failed";

export interface AgentInstallJob {
  kind: AgentKind;
  /** Terminal tab the installer runs in. */
  sessionId: string;
  phase: AgentInstallPhase;
}

export interface AgentInstallState {
  /** Agent whose confirmation dialog is open. */
  asking: AgentKind | null;
  jobs: readonly AgentInstallJob[];
  /** Grows with every installer started, so open dialogs can step aside for its terminal. */
  startedCount: number;
}

export type AgentInstallAction =
  | { type: "ask"; kind: AgentKind }
  | { type: "cancel" }
  | { type: "started"; kind: AgentKind; sessionId: string }
  | { type: "finished"; event: AgentInstallFinishedEvent }
  | { type: "detected"; presets: readonly AgentPreset[] }
  | { type: "dismiss"; kind: AgentKind };

export const INITIAL_AGENT_INSTALL_STATE: AgentInstallState = {
  asking: null,
  jobs: [],
  startedCount: 0,
};

/** Product names, used as plain text only. */
export const AGENT_PRODUCT_NAMES: Record<AgentKind, string> = {
  claude: "Claude Code",
  agy: "Antigravity",
  codex: "Codex",
  opencode: "OpenCode",
  shell: "PowerShell",
};

function withJob(jobs: readonly AgentInstallJob[], job: AgentInstallJob): AgentInstallJob[] {
  return [...jobs.filter((j) => j.kind !== job.kind), job];
}

export function reduceAgentInstall(
  state: AgentInstallState,
  action: AgentInstallAction,
): AgentInstallState {
  switch (action.type) {
    case "ask":
      if (action.kind === "shell" || isInstalling(state, action.kind)) return state;
      return { ...state, asking: action.kind };
    case "cancel":
      return state.asking === null ? state : { ...state, asking: null };
    case "started": {
      const { kind, sessionId } = action;
      // The end of a very short run can be announced before the start call returns.
      const alreadyEnded = state.jobs.some((j) => j.sessionId === sessionId);
      return {
        asking: null,
        jobs: alreadyEnded
          ? state.jobs
          : withJob(state.jobs, { kind, sessionId, phase: "running" }),
        startedCount: state.startedCount + 1,
      };
    }
    case "finished": {
      const { kind, sessionId, installed } = action.event;
      const phase = installed ? "installed" : "failed";
      return { ...state, jobs: withJob(state.jobs, { kind, sessionId, phase }) };
    }
    case "detected": {
      const found = (job: AgentInstallJob) =>
        job.phase !== "installed" && installedPresetOf(action.presets, job.kind) !== null;
      if (!state.jobs.some(found)) return state;
      return {
        ...state,
        jobs: state.jobs.map((j) => (found(j) ? { ...j, phase: "installed" as const } : j)),
      };
    }
    case "dismiss":
      return { ...state, jobs: state.jobs.filter((j) => j.kind !== action.kind) };
  }
}

export function isInstalling(state: AgentInstallState, kind: AgentKind): boolean {
  return state.jobs.some((j) => j.kind === kind && j.phase === "running");
}

/** Preset that "Open and sign in" launches: the default account first, then any profile. */
export function installedPresetOf(
  presets: readonly AgentPreset[],
  kind: AgentKind,
): AgentPreset | null {
  const installed = presets.filter((p) => p.kind === kind && p.installed);
  return installed.find((p) => p.profile === null) ?? installed[0] ?? null;
}

/** Agents not found on this PC, one per kind (profiles collapse) and without PowerShell. */
export function missingAgentKinds(presets: readonly AgentPreset[]): AgentKind[] {
  const missing = presets.filter((p) => !p.installed && p.kind !== "shell").map((p) => p.kind);
  return [...new Set(missing)];
}

// ---- Shared store --------------------------------------------------------------------------

let current = INITIAL_AGENT_INSTALL_STATE;
const listeners = new Set<() => void>();

export function getAgentInstallState(): AgentInstallState {
  return current;
}

export function dispatchAgentInstall(action: AgentInstallAction): void {
  const next = reduceAgentInstall(current, action);
  if (next === current) return;
  current = next;
  for (const listener of [...listeners]) listener();
}

export function subscribeAgentInstall(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Opens the confirmation dialog for an agent. Nothing runs until the user accepts there. */
export function requestAgentInstall(kind: AgentKind): void {
  dispatchAgentInstall({ type: "ask", kind });
}
