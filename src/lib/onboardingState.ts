import type { ConnectorAuth, ConnectorInfo } from "./connectorsTypes";
import type { ThemePreference } from "../themes/types";
import type { AgentKind, AgentPreset } from "../types/ipc";

export const ONBOARDING_COMPLETED_KEY = "velox.onboarding.completed.v1";
export const ONBOARDING_PREFERRED_AGENT_KEY = "velox.onboarding.preferredAgent.v1";
export const OPEN_ONBOARDING_EVENT = "velox:open-onboarding";

export const ONBOARDING_STEPS = ["welcome", "theme", "agents", "connectors"] as const;
export type OnboardingStepId = (typeof ONBOARDING_STEPS)[number];

/** Curated showcase of Velox's best dark, light, reactive and agent themes for Step 2. */
export const CURATED_ONBOARDING_THEME_IDS: readonly ThemePreference[] = [
  "auto",
  "default",
  "claude",
  "aurora",
  "obsidian",
  "alabaster",
  "tokyo-night",
  "catppuccin",
];

/** Canonical display order for detected agent presets in Step 3. */
export const ONBOARDING_AGENT_ORDER: readonly AgentKind[] = [
  "claude",
  "agy",
  "codex",
  "opencode",
  "shell",
];

/** Official installation / docs links shown when an agent CLI is not detected on the machine. */
export const AGENT_INSTALL_URLS: Record<AgentKind, string | null> = {
  claude: "https://code.claude.com/docs/en/setup",
  agy: "https://antigravity.google/docs/getting-started",
  codex: "https://github.com/openai/codex",
  opencode: "https://opencode.ai/docs/",
  shell: null,
};

/** Priority order for the 6 recommended connectors shown in Step 4. */
export const RECOMMENDED_CONNECTOR_PRIORITY: readonly string[] = [
  "github",
  "linear",
  "notion",
  "playwright",
  "context7",
  "fetch",
  "supabase",
  "sentry",
  "chrome-devtools",
];

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem?(key: string): void;
}

function defaultStorage(): StorageLike | null {
  try {
    return typeof window !== "undefined" ? window.localStorage : null;
  } catch {
    return null;
  }
}

/** Dispatches the window event that opens the onboarding modal from anywhere (e.g. Command Palette). */
export function openOnboarding(): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent(OPEN_ONBOARDING_EVENT));
}

/** Returns true when `?onboarding=1` (or `?onboarding=true`) forces onboarding for QA. */
export function isOnboardingForcedByQuery(
  search: string = typeof window !== "undefined" ? window.location.search : "",
): boolean {
  try {
    const params = new URLSearchParams(search);
    if (!params.has("onboarding")) return false;
    const raw = (params.get("onboarding") ?? "").trim().toLowerCase();
    return raw !== "0" && raw !== "false";
  } catch {
    return false;
  }
}

export function isOnboardingCompleted(storage: StorageLike | null = defaultStorage()): boolean {
  if (!storage) return false;
  try {
    const raw = storage.getItem(ONBOARDING_COMPLETED_KEY);
    return raw === "1" || raw === "true";
  } catch {
    return false;
  }
}

export function markOnboardingCompleted(storage: StorageLike | null = defaultStorage()): void {
  if (!storage) return;
  try {
    storage.setItem(ONBOARDING_COMPLETED_KEY, "1");
  } catch {
    // Ignore storage failures
  }
}

export function loadPreferredAgentId(storage: StorageLike | null = defaultStorage()): string | null {
  if (!storage) return null;
  try {
    const raw = storage.getItem(ONBOARDING_PREFERRED_AGENT_KEY)?.trim();
    return raw ? raw : null;
  } catch {
    return null;
  }
}

export function savePreferredAgentId(
  presetId: string,
  storage: StorageLike | null = defaultStorage(),
): void {
  if (!storage) return;
  try {
    storage.setItem(ONBOARDING_PREFERRED_AGENT_KEY, presetId);
  } catch {
    // Ignore storage failures
  }
}

export interface AutoOpenInput {
  loading: boolean;
  sessionCount: number;
  completed: boolean;
  forcedByQuery: boolean;
}

/**
 * First-run visibility rule:
 * - Always opens when `?onboarding=1` is present (QA / screenshots).
 * - Otherwise waits until sessions finish loading, and opens ONLY when there are no prior
 *   sessions and onboarding has never been completed.
 */
export function shouldAutoOpenOnboarding(input: AutoOpenInput): boolean {
  if (input.forcedByQuery) return true;
  if (input.loading) return false;
  if (input.completed) return false;
  return input.sessionCount === 0;
}

/**
 * Returning users who already have saved sessions when upgrading to Round 5 are silently
 * marked completed so they are never interrupted later if they close all tabs.
 */
export function shouldSilentlyCompleteForExistingUser(input: AutoOpenInput): boolean {
  return !input.forcedByQuery && !input.loading && !input.completed && input.sessionCount > 0;
}

export function clampOnboardingStep(index: number): number {
  if (!Number.isFinite(index)) return 0;
  return Math.max(0, Math.min(ONBOARDING_STEPS.length - 1, Math.trunc(index)));
}

export function nextOnboardingStep(index: number): number {
  return clampOnboardingStep(index + 1);
}

export function prevOnboardingStep(index: number): number {
  return clampOnboardingStep(index - 1);
}

/** Orders presets canonically (Claude -> Antigravity -> Codex -> OpenCode -> Shell). */
export function sortOnboardingPresets(presets: readonly AgentPreset[]): AgentPreset[] {
  return [...presets].sort((a, b) => {
    const ai = ONBOARDING_AGENT_ORDER.indexOf(a.kind);
    const bi = ONBOARDING_AGENT_ORDER.indexOf(b.kind);
    return (ai === -1 ? 99 : ai) - (bi === -1 ? 99 : bi);
  });
}

/** Picks the best default preset to pre-select in Step 3. */
export function pickPreferredAgentPreset(
  presets: readonly AgentPreset[],
  savedPreferredId: string | null = null,
): AgentPreset | null {
  if (presets.length === 0) return null;
  const ordered = sortOnboardingPresets(presets);
  if (savedPreferredId) {
    const saved = ordered.find((p) => p.id === savedPreferredId && p.installed);
    if (saved) return saved;
  }
  const installedAi = ordered.find((p) => p.installed && p.kind !== "shell");
  if (installedAi) return installedAi;
  const anyInstalled = ordered.find((p) => p.installed);
  return anyInstalled ?? ordered[0];
}

/** Picks up to `max` featured/recommended connectors in curated priority order. */
export function pickRecommendedConnectors(
  connectors: readonly ConnectorInfo[],
  max = 6,
): ConnectorInfo[] {
  if (connectors.length === 0 || max <= 0) return [];
  const byId = new Map(connectors.map((c) => [c.id, c]));
  const picked: ConnectorInfo[] = [];
  const seen = new Set<string>();

  for (const id of RECOMMENDED_CONNECTOR_PRIORITY) {
    const item = byId.get(id);
    if (item && !seen.has(item.id)) {
      picked.push(item);
      seen.add(item.id);
      if (picked.length >= max) return picked;
    }
  }

  for (const item of connectors) {
    if (item.featured && !seen.has(item.id)) {
      picked.push(item);
      seen.add(item.id);
      if (picked.length >= max) return picked;
    }
  }

  for (const item of connectors) {
    if (!seen.has(item.id)) {
      picked.push(item);
      seen.add(item.id);
      if (picked.length >= max) return picked;
    }
  }

  return picked;
}

export type ConnectorAccessKind = "connected" | "noSetup" | "oneClick" | "apiToken";

/** Maps a connector's state/auth mode to its concise Step 4 badge. */
export function classifyConnectorAccess(
  connector: Pick<ConnectorInfo, "state" | "auth">,
): ConnectorAccessKind {
  if (connector.state === "on") return "connected";
  const auth: ConnectorAuth = connector.auth;
  if (auth === "none") return "noSetup";
  if (auth === "oauth") return "oneClick";
  return "apiToken";
}
