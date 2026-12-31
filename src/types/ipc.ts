export type AgentKind = "claude" | "agy" | "codex" | "opencode" | "shell";

export type SessionStatus =
  | "starting"
  | "running"
  | "idle"
  | "blocked"
  | "sleeping"
  | "exited";

export interface AgentPreset {
  id: string;
  kind: AgentKind;
  label: string;
  profile: string | null;
  description: string;
  accentColor: string;
  command: string;
  args: string[];
  env: Record<string, string>;
  installed: boolean;
}

export interface SessionRecord {
  id: string;
  title: string;
  agentKind: AgentKind;
  activeAgent: AgentKind | null;
  presetId: string;
  profile: string | null;
  cwd: string;
  status: SessionStatus;
  agentSessionId: string | null;
  previousAgentSessionIds?: string[];
  pid: number | null;
  memoryMb: number;
  createdAt: string;
  lastActiveAt: string;
  exitCode: number | null;
  /** Velox Online: teammates can watch this session (read-only) and send it task requests. */
  shared: boolean;
  // == Lane I ==
  /** Git worktree Velox created for this session (absent/null: plain folder). */
  worktree?: WorktreeInfo | null;
  // == Round 5 (lane S) ==
  /** Pinned awake: never auto-hibernated nor put to sleep in bulk; woken on startup. */
  keepAwake?: boolean;
  /** Session that spawned this one as a worker. */
  spawnedBy?: string | null;
  /** Fresh session that took over this one's work. */
  relayedTo?: string | null;
  /** Sessions whose work ended up in this one; messages to their IDs come here. */
  relayedFrom?: string[];
}

// == Lane I ==
export interface WorktreeInfo {
  repoRoot: string;
  path: string;
  branch: string;
  baseBranch: string;
}

/** `pty-output` event (wire format). `veloxApi.subscribePtyOutput` hands panes a decoded `PtyChunk`. */
export interface PtyOutputEvent {
  sessionId: string;
  dataB64: string;
  /** PTY spawn generation; changes when the session is respawned. */
  generation: number;
  /** Byte offset just past this chunk in the PTY stream. */
  endOffset: number;
}

/** The scrollback snapshot travels as a raw binary frame: see `src/lib/ptyFrame.ts`. */
export type { PtyChunk } from "../lib/ptyFrame.ts";

export interface SessionUpdatedEvent {
  session: SessionRecord;
}

/** An agent closed one of its workers. */
export interface SessionClosedEvent {
  sessionId: string;
}

/** A tab's PTY could not be started in the background (create/wake return before it). */
export interface SessionSpawnFailedEvent {
  sessionId: string;
  message: string;
  /** True for a failed new tab (it was dropped); false for a failed wake (back to sleep). */
  removed: boolean;
}

export type McpGatewayMode =
  | "embedded"
  | "externalAttached"
  | "disabled"
  | "error";

export interface McpBackendStatus {
  name: string;
  running: boolean;
  pid: number | null;
  memoryMb: number;
  idleMs: number;
  remainingIdleMs: number | null;
  inFlight: number;
  cachedMethods: number;
  lastUsedAt: string | null;
}

export interface McpGatewaySnapshot {
  mode: McpGatewayMode;
  listenAddr: string;
  totalBackends: number;
  activeBackends: number;
  totalMemoryMb: number;
  backends: McpBackendStatus[];
  error: string | null;
}

/** `local`: every agent session starts its own copy; `shared`: one copy inside the gateway. */
export type McpShareState = "local" | "shared";

/** A stdio MCP server found in a Claude Code config (`mcpServers`, user scope). */
export interface DetectedMcpServer {
  name: string;
  configPath: string;
  /** Claude profile; null = the default `~/.claude.json`. */
  profile: string | null;
  command: string;
  args: string[];
  state: McpShareState;
  /** Gateway backend serving it, when shared. */
  backend: string | null;
  /** Estimated copies running now (a shared server runs at most once). */
  runningInstances: number;
  /** Estimated RAM of those copies (MB). */
  memoryMb: number;
}

export interface SystemTelemetry {
  appMemoryMb: number;
  sessionsMemoryMb: number;
  mcpMemoryMb: number;
  totalMemoryMb: number;
  activeSessions: number;
  sleepingSessions: number;
  sessionRam: Record<string, number>;
}

export interface WorkspaceConfig {
  id: string;
  name: string;
  path: string;
}

export interface VeloxConfig {
  scrollbackBytes: number;
  autoHibernateMinutes: number;
  lazyRestoreOnStartup: boolean;
  mcpGatewayEnabled: boolean;
  mcpGatewayPort: number;
  mcpBackendsPath: string;
  defaultCwd: string;
  fontFamily: string;
  fontSize: number;
  animatedBackgrounds: boolean;
  completionSound: boolean;
  /** Built-in completion sound id (or `"custom"` for the user's own audio file). */
  completionSoundId?: string;
  /** Completion sound volume (0..100, default 70). */
  completionSoundVolume?: number;
  /** Display filename of the user's uploaded custom audio (never a filesystem path). */
  customCompletionSoundName?: string | null;
  /** Native notification + taskbar flash when an agent needs input or finishes (default on). */
  notifications: boolean;
  recentDirs: string[];
  workspaces: WorkspaceConfig[];
  usage: UsageConfig;
  team: TeamConfig;
  // == Lane L ==
  mobile: MobileConfig;
  // == Lane I ==
  git?: GitConfig;
  orchestration?: OrchestrationConfig;
  /** Background pull request watcher (`[prWatch]` table in config.toml). */
  prWatch?: PrWatchConfig;
}

// == Lane L: mobile server. Mirrors MobileConfig in config.rs and mobile/service.rs. ==

export interface MobileConfig {
  enabled: boolean;
  port: number;
  /** "" = the PC's LAN IP. Never 0.0.0.0 / ::. */
  bindHost: string;
  /** "" = this PC's name. */
  machineName: string;
  /** Accept remote connections over iroh (default true). */
  remote: boolean;
  /** HTTPS URL of the published PWA. "" = the LAN URL served by this PC. */
  webAppUrl: string;
  /** Custom iroh relay URL. "" = the public n0 relays. */
  relayUrl: string;
}

export interface MobileDeviceInfo {
  id: string;
  name: string;
  createdAt: string;
  lastSeenAt: string;
}

export interface MobileRemoteStatus {
  state: "off" | "starting" | "online" | "error";
  endpointId: string | null;
  homeRelay: string | null;
  error: string | null;
}

export interface MobileStatus {
  enabled: boolean;
  running: boolean;
  url: string | null;
  listenAddr: string | null;
  lanIp: string | null;
  remote: MobileRemoteStatus;
  error: string | null;
  machineName: string;
  /** False when this build has no mobile app (dev build). */
  assetsAvailable: boolean;
  devices: MobileDeviceInfo[];
  connectedDeviceIds: string[];
  /** The pairing code was burned by too many wrong attempts: generate a new one. */
  pairingExpired: boolean;
}

export interface MobilePairingInfo {
  code: string;
  /** What the QR encodes: http://<ip>:<port>/mobile#pair=<code> */
  url: string;
  qrSvg: string;
  expiresAt: string;
}

// ---------------------------------------------------------------------------
// Usage meters. Mirrors src-tauri/src/usage/mod.rs and UsageConfig in config.rs.
// ---------------------------------------------------------------------------

/** "max" = the fullest window, "short" = 5 h window, "long" = weekly window. */
export type UsageDisplay = "max" | "short" | "long";

export interface CustomUsageSource {
  id: string;
  label: string;
  /** Agent icon: "claude" | "agy" | "codex" | "opencode" | "shell". */
  icon: AgentKind;
  /** PowerShell command whose stdout is JSON, e.g. {"percent": 42}. */
  command: string;
  enabled: boolean;
}

export interface UsageConfig {
  enabled: boolean;
  refreshMinutes: number;
  display: UsageDisplay;
  warnPercent: number;
  criticalPercent: number;
  showPercent: boolean;
  /** Account ids hidden from the title bar. */
  hidden: string[];
  /** Title bar order of account ids. */
  order: string[];
  /** Custom names per account id. */
  labels: Record<string, string>;
  sources: CustomUsageSource[];
}

export type UsageWindowScope = "short" | "long" | "other";

export interface UsageWindow {
  label: string;
  scope: UsageWindowScope;
  usedPercent: number;
  resetsAt: string | null;
}

export type UsageStatus = "ok" | "stale" | "unavailable" | "error";

export interface UsageAccount {
  id: string;
  provider: "claude" | "codex" | "agy" | "custom";
  icon: AgentKind;
  label: string;
  profile: string | null;
  account: string | null;
  /** 1-based position among accounts sharing this icon. */
  index: number;
  groupSize: number;
  /** Ids of other profiles signed in to this same account. */
  aliases?: string[];
  windows: UsageWindow[];
  status: UsageStatus;
  message: string | null;
  updatedAt: string | null;
}

export interface UsageSnapshot {
  accounts: UsageAccount[];
  refreshedAt: string;
}

export interface UsageCommandTest {
  windows: UsageWindow[];
  account: string | null;
}

export interface CreateSessionRequest {
  presetId: string;
  cwd?: string;
  title?: string;
  cols: number;
  rows: number;
}

// ---------------------------------------------------------------------------
// Velox Online (team). Mirrors src-tauri/src/domain/config.rs (TeamConfig),
// src-tauri/src/team/protocol.rs and src-tauri/src/team/api.rs. CONTRACT.
// ---------------------------------------------------------------------------

export interface PeerConfig {
  /** Label shown in the UI and used by MCP tools (e.g. "Benjamin"). */
  name: string;
  /** Teammate's iroh EndpointId (Ed25519 public key). Accepts raw ID or velox:// invite on save. */
  endpointId: string;
  /** Mutual "Control total" opt-in for this teammate (off by default). */
  fullControl: boolean;
}

export interface TeamConfig {
  enabled: boolean;
  displayName: string;
  autoApproveLocal: boolean;
  /** Optional custom iroh relay URL. Empty = n0 default public relays. */
  relayUrl: string;
  peers: PeerConfig[];
}

export interface RemoteSessionInfo {
  id: string;
  title: string;
  agentKind: AgentKind;
  activeAgent: AgentKind | null;
  status: SessionStatus;
  /** Basename of the session folder (never the full path). */
  folder: string;
  lastActiveAt: string;
  /** Latest agent action, e.g. "Edit src/team/hub.rs". */
  summary: string | null;
  /** PTY size of the source terminal; mirrors render at exactly this size. */
  cols: number;
  rows: number;
}

export interface LocalSessionInfo extends RemoteSessionInfo {
  shared: boolean;
  // == Lane I ==
  branch?: string | null;
}

export type PeerConnectionKind = "direct" | "relay";

export interface PeerStatus {
  name: string;
  endpointId: string;
  online: boolean;
  displayName: string | null;
  lastError: string | null;
  connectionKind: PeerConnectionKind | null;
  /** Smoothed/bucketed RTT in milliseconds (null while offline). */
  rttMs: number | null;
  sessions: RemoteSessionInfo[];
  /** Whether THIS Velox enabled "Control total" for this peer. */
  localFullControl: boolean;
  /** Whether THAT peer announced "Control total" enabled for us. */
  remoteFullControl: boolean;
  /** Active ONLY when both sides enabled "Control total" for each other while connected. */
  fullControlActive: boolean;
}

export interface TeamSnapshot {
  enabled: boolean;
  displayName: string;
  /** This machine's persistent iroh EndpointId (always shown so user can copy before enabling). */
  endpointId: string | null;
  /** Shareable invite URI (`velox://<endpointId>?name=<displayName>`). */
  inviteCode: string | null;
  /** True once the iroh endpoint is bound and ready to accept connections. */
  endpointReady: boolean;
  /** Active home relay URL (if connected to a relay for NAT traversal / fallback). */
  homeRelayUrl: string | null;
  serverError: string | null;
  peers: PeerStatus[];
  localSessions: LocalSessionInfo[];
  /** Teammates currently connected to this machine. */
  watchers: string[];
  /** Teammates with mutual "Control total" currently active. */
  fullControlPeers: string[];
}

export type TaskState =
  | "pending"
  | "accepted"
  | "delivered"
  | "rejected"
  | "failed"
  | "expired";

export type TaskDirection = "outgoing" | "incoming";

export interface TaskTicket {
  requestId: string;
  direction: TaskDirection;
  /** Outgoing: target peer (null = this machine). Incoming: requester (null = local agent). */
  peer: string | null;
  sessionId: string;
  sessionTitle: string | null;
  fromName: string;
  fromSession: string | null;
  text: string;
  state: TaskState;
  message: string | null;
  createdAt: string;
  updatedAt: string;
}

/** `team-pty-output`: live bytes of a remote session you subscribed to. */
export interface TeamPtyOutputEvent {
  peer: string;
  sessionId: string;
  generation: number;
  endOffset: number;
  dataB64: string;
}

/** `team-pty-snapshot`: first frame after `teamSubscribe` (reset the mirror, then write). */
export interface TeamPtySnapshotEvent {
  peer: string;
  sessionId: string;
  generation: number;
  endOffset: number;
  dataB64: string;
  cols: number;
  rows: number;
}

/** `team-pty-resize`: the source terminal changed size. */
export interface TeamPtyResizeEvent {
  peer: string;
  sessionId: string;
  cols: number;
  rows: number;
}

/** `team-session-gone`: the remote session was unshared, closed or slept. */
export interface TeamSessionGoneEvent {
  peer: string;
  sessionId: string;
}

export type LocalMessageStatus = "delivered" | "queued" | "failed";

/** `team-local-message`: direct agent-to-agent message traffic on this machine. */
export interface LocalMessageEvent {
  id: string;
  fromSessionId: string | null;
  fromTitle: string;
  toSessionId: string;
  toTitle: string;
  status: LocalMessageStatus;
  wokeUp: boolean;
  preview: string;
  timestamp: string;
  /** True when delivered automatically from a remote peer under mutual "Control total". */
  isRemote?: boolean;
}

/* ---- Session graph (leader / vassal hierarchy between local sessions) ------------------ */

/** How a session's leader was decided: set by a person/agent, or inferred from message traffic. */
export type LeaderSource = "explicit" | "inferred";

/** One local session's place in the hierarchy. */
export interface SessionGraphNode {
  sessionId: string;
  /** Effective leader (explicit wins over inferred); null = top level. */
  leaderId: string | null;
  /** null when `leaderId` is null. */
  leaderSource: LeaderSource | null;
  /** True when someone pinned "no leader" for this session (inference is off for it). */
  independent: boolean;
}

/** Aggregated direct-message traffic from one local session to another (directional). */
export interface SessionGraphLink {
  fromSessionId: string;
  toSessionId: string;
  delivered: number;
  failed: number;
  /** RFC 3339. */
  firstAt: string;
  /** RFC 3339. */
  lastAt: string;
  lastPreview: string;
}

/** One recorded message (terminal states only). */
export interface SessionGraphMessage {
  id: string;
  fromSessionId: string;
  toSessionId: string;
  status: "delivered" | "failed";
  preview: string;
  /** RFC 3339. */
  at: string;
}

/** `get_session_graph` result and `session-graph-updated` event payload. */
export interface SessionGraphSnapshot {
  /** Every local session the backend knows about (live, sleeping or exited). */
  nodes: SessionGraphNode[];
  /** Only links whose two ends are in `nodes`. */
  links: SessionGraphLink[];
  /** Newest first, at most 100. */
  recent: SessionGraphMessage[];
  /** RFC 3339. */
  updatedAt: string;
}

// == Lane I ==
// Git worktrees, Changes panel, review comments, merge & PR.

export interface GitConfig {
  /** Root folder for Velox-created worktrees. Empty = `%USERPROFILE%\.velox\worktrees`. */
  worktreeRoot: string;
}

export interface PrWatchConfig {
  /** Automatically send failed CI logs to the owning agent session (default: true). */
  enabled: boolean;
}

export interface OrchestrationConfig {
  /** Maximum live agent-spawned worker sessions allowed at once (default: 6). */
  maxSpawned: number;
  /** Allow agents to create worker sessions without asking the user first (off by default). */
  autoApproveSpawn: boolean;
  /** Master switch: sessions split work into workers and relay full contexts on their own. */
  autoOrchestrate: boolean;
  /** Live workers one leader may have at once while autoOrchestrate is on (default: 3). */
  maxWorkersPerTask: number;
  /** Context tokens at which a session hands over to a fresh one; 0 disables it. */
  relayTokens: number;
  /** Used % of an account at which its sessions move to another one; 0 disables it (default: 90). */
  relayUsagePercent: number;
  /** Preset IDs of the accounts that never receive a session from another account. */
  relayExcludedPresets: string[];
  /** Spread workers across agents and every account of each (default: true). */
  balanceAccounts: boolean;
}

/** A fresh session took over the work of one whose context or account was full. */
export interface SessionRelayedEvent {
  oldSessionId: string;
  newSessionId: string;
  /** Name of the account it moved to, when that changed. */
  account?: string | null;
}

/** A session is running out of usage and no account has room for it. */
export interface AccountRelayBlockedEvent {
  sessionId: string;
  /** When the first account gets room again (RFC 3339), if known. */
  resetsAt: string | null;
}

export type SpawnRequestState = "pending" | "approved" | "rejected" | "expired";

/** Why Velox put a worker on an account. */
export type AccountReason =
  | "requested"
  | "onlyAccount"
  | "othersExhausted"
  | "mostLeft"
  | "fewestWorkers"
  | "lowerWeekly"
  | "lowerShort"
  | "resetsSooner"
  | "tie"
  | "allExhausted";

export interface AccountChoice {
  /** Profile name, or "default". */
  name: string;
  reason: AccountReason;
  /** When the account is usable again (RFC 3339); only with "allExhausted", if known. */
  resetsAt?: string;
}

export interface SpawnRequestTicket {
  requestId: string;
  state: SpawnRequestState;
  fromSessionId: string;
  fromSessionTitle: string;
  /** Present when the requester is itself a worker spawned by another session. */
  requesterLeaderTitle?: string;
  presetId: string;
  presetLabel: string;
  account?: AccountChoice;
  repoRoot: string;
  branch: string;
  baseBranch: string;
  title: string;
  task: string;
  sessionId?: string;
  worktreePath?: string;
  message?: string;
  createdAt: string;
  updatedAt: string;
}

export interface GitRepoInfo {
  isRepo: boolean;
  repoRoot: string;
  currentBranch: string;
  branches: string[];
  dirtyFiles: number;
}

export type GitFileStatus = "A" | "M" | "D" | "R";

export interface GitFileChange {
  path: string;
  oldPath?: string;
  status: GitFileStatus;
  additions: number;
  deletions: number;
  untracked: boolean;
  isBinary: boolean;
}

export interface GitChangesSnapshot {
  isRepo: boolean;
  repoRoot: string;
  branch: string;
  files: GitFileChange[];
  totalAdditions: number;
  totalDeletions: number;
}

export type GitDiffLineKind = "context" | "add" | "delete" | "meta";

export interface GitDiffLine {
  kind: GitDiffLineKind;
  oldLine: number | null;
  newLine: number | null;
  content: string;
}

export interface GitDiffHunk {
  header: string;
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  lines: GitDiffLine[];
}

export interface GitFileDiff {
  path: string;
  oldPath?: string;
  isBinary: boolean;
  truncated: boolean;
  additions: number;
  deletions: number;
  hunks: GitDiffHunk[];
}

export interface GitCommitResult {
  commitHash: string;
  summary: string;
  stdout: string;
}

export type RemoveWorktreeMode = "keep" | "delete";

export interface WorktreeRemovalPreview {
  dirtyFiles: number;
  unmergedCommits: number;
  branch: string;
  baseBranch: string;
  worktreeExists: boolean;
}

export interface RemoveWorktreeResult {
  removedWorktree: boolean;
  deletedBranch: boolean;
  branchDeleteNote?: string;
}

export interface CreateWorktreeSessionRequest {
  presetId: string;
  repoPath: string;
  branchName: string;
  baseBranch: string;
  title?: string;
  cols: number;
  rows: number;
}

export interface GitMergeResult {
  merged: boolean;
  branch: string;
  baseBranch: string;
  stdout: string;
}

export interface GitPrInfo {
  hasGh: boolean;
  hasGithubRemote: boolean;
  remoteName?: string;
  remoteUrl?: string;
  currentBranch: string;
}

export interface GitPrResult {
  url: string;
  stdout: string;
}

// ---------------------------------------------------------------------------
// HUD show-off mode metrics. Mirrors src-tauri/src/hud/mod.rs.
// ---------------------------------------------------------------------------

export interface HudUsage {
  inputTokens: number;
  outputTokens: number;
  cacheReadInputTokens: number;
  cacheCreationInputTokens: number;
}

export interface HudToolCallMetric {
  name: string;
  /** Short sanitized target (file basename, command head, pattern); never full content. */
  target: string;
  /** Epoch ms. */
  at: number;
}

export interface HudSessionMetrics {
  sessionId: string;
  model: string | null;
  lastUsage: HudUsage | null;
  /** input + cache_read + cache_creation of the newest assistant entry. */
  contextTokens: number | null;
  tokensOutPerMin: number | null;
  lastTool: string | null;
  /** RFC 3339. */
  lastToolAt: string | null;
  /** API-equivalent USD for today's turns; null when no price is known for the model. */
  costTodayUsd: number | null;
  /** Share of the whole machine used by the session's process tree, 0..100. */
  cpuPct: number | null;
  /** Last 24 non-sidechain tool_use calls, oldest first. */
  recentTools: HudToolCallMetric[];
  /** cache_read / (input + cache_read + cache_creation) of the last assistant entry, 0..1. */
  cacheHitPct: number | null;
  /** Last 12 turn durations in ms, oldest first. */
  turnMs: number[];
  /** Recent unique files touched (basename), max 40. */
  filesTouched: string[];
  /** Latest gitBranch seen in the transcript tail, if any. */
  branch: string | null;
  /** Non-sidechain tool_use calls per minute over the 5-minute tail window. */
  toolCallsPerMin: number | null;
}

export interface HudMetrics {
  sessions: HudSessionMetrics[];
  /** Sum over the sessions' process trees, 0..100. */
  cpuPct: number | null;
}
