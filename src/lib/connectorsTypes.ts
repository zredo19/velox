/** IPC shapes for connectors (lane K), mirroring `src-tauri/src/connectors/*`. */

export interface Localized {
  en: string;
  es: string;
}

export type ConnectorAuth = "none" | "token" | "oauth";
export type FieldKind = "text" | "secret" | "folder";
export type ConnectorState = "off" | "on" | "error";
export type TargetKind = "claude" | "antigravity" | "codex" | "openCode";

export interface ConnectorField {
  key: string;
  label: Localized;
  kind: FieldKind;
  required: boolean;
  placeholder?: string;
  helpUrl?: string;
}

export interface ConnectorRuntime {
  running: boolean;
  memoryMb: number;
  lastUsedAt?: string | null;
}

export interface ConnectorInfo {
  id: string;
  name: string;
  /** code | projects | docs | data | web | design | custom */
  category: string;
  description: Localized;
  icon: { letter: string; color: string };
  docsUrl?: string;
  auth: ConnectorAuth;
  command: string;
  args: string[];
  env: Record<string, string>;
  fields: ConnectorField[];
  custom: boolean;
  state: ConnectorState;
  error?: string;
  /** Target ids where the entry is in place right now. */
  installedIn: string[];
  fieldValues: Record<string, string>;
  /** Secret field keys with a value in the Credential Manager. */
  storedSecrets: string[];
  /** What runs (secrets never shown), displayed before "Connect". */
  commandLine: string;
  url: string;
  runtime: ConnectorRuntime;
}

export interface ConnectorTarget {
  /** `claude`, `claude:<profile>`, `antigravity`, `codex`, `opencode`. */
  id: string;
  kind: TargetKind;
  profile?: string;
  paths: string[];
}

export interface ConnectorsOverview {
  connectors: ConnectorInfo[];
  targets: ConnectorTarget[];
  gatewayPort: number;
}

export interface TargetResult {
  target: string;
  ok: boolean;
  error?: string;
}

export interface EnableConnectorResult {
  outcome: { backend: string; url: string; targets: TargetResult[] };
  overview: ConnectorsOverview;
}

export interface DisableConnectorResult {
  outcome: { skipped: string[] };
  overview: ConnectorsOverview;
}

export interface CustomEnvVar {
  name: string;
  secret: boolean;
}

/** The "custom connector" form: a local command, or a remote URL. */
export interface CustomConnectorDef {
  name: string;
  description: string;
  url: string | null;
  command: string | null;
  args: string[];
  env: CustomEnvVar[];
}

/** An MCP server in a Claude Code config that can become a connector (no env values). */
export interface ImportCandidate {
  name: string;
  configPath: string;
  profile: string | null;
  summary: string;
  envNames: string[];
  alreadyImported: boolean;
}

export interface ConnectorTestResult {
  toolCount: number;
  tools: string[];
}
