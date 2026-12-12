import type { SessionRecord, WorkspaceConfig } from "../types/ipc";

/**
 * Normalizes a filesystem path for case-insensitive comparison across Windows/POSIX separators.
 * Preserves drive roots (e.g. `c:` or `/`) while stripping trailing separators from nested paths.
 */
export function normalizeWorkspacePath(rawPath: string): string {
  const trimmed = rawPath.trim().replace(/\\/g, "/").replace(/\/+/g, "/");
  if (!trimmed) return "";
  // Keep POSIX root "/" or Windows drive root "d:" normalized consistently.
  const withoutTrailing =
    trimmed.length > 1 ? trimmed.replace(/\/+$/, "") : trimmed;
  return withoutTrailing.toLowerCase();
}

export function getFolderBasename(rawPath: string): string {
  const parts = rawPath.trim().split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] ?? rawPath;
}

/**
 * Returns true if `sessionCwd` is equal to `workspacePath` or located inside it.
 */
export function isPathInsideWorkspace(sessionCwd: string, workspacePath: string): boolean {
  const cwd = normalizeWorkspacePath(sessionCwd);
  const ws = normalizeWorkspacePath(workspacePath);
  if (!cwd || !ws) return false;
  if (cwd === ws) return true;
  const prefix = ws === "/" ? "/" : `${ws}/`;
  return cwd.startsWith(prefix);
}

/**
 * Finds the most specific (longest-path) workspace that contains `sessionCwd`.
 * E.g. if both `D:\Workspace` and `D:\Workspace\ficha0qa` are configured, a session in
 * `D:\Workspace\ficha0qa` belongs to `ficha0qa`.
 */
export function findMatchingWorkspace(
  sessionCwd: string,
  workspaces: WorkspaceConfig[],
): WorkspaceConfig | null {
  const cwd = normalizeWorkspacePath(sessionCwd);
  if (!cwd) return null;
  return findMatchingNormalizedWorkspace(cwd, prepareWorkspaces(workspaces));
}

interface NormalizedWorkspace {
  workspace: WorkspaceConfig;
  normPath: string;
  prefix: string;
  len: number;
}

function prepareWorkspaces(workspaces: WorkspaceConfig[]): NormalizedWorkspace[] {
  const prepared: NormalizedWorkspace[] = [];
  for (const workspace of workspaces) {
    const normPath = normalizeWorkspacePath(workspace.path);
    if (!normPath) continue;
    prepared.push({
      workspace,
      normPath,
      prefix: normPath === "/" ? "/" : `${normPath}/`,
      len: normPath.length,
    });
  }
  return prepared;
}

function findMatchingNormalizedWorkspace(
  normCwd: string,
  prepared: NormalizedWorkspace[],
): WorkspaceConfig | null {
  if (!normCwd) return null;
  let best: WorkspaceConfig | null = null;
  let bestLen = -1;
  for (const ws of prepared) {
    if (normCwd !== ws.normPath && !normCwd.startsWith(ws.prefix)) continue;
    if (ws.len > bestLen) {
      best = ws.workspace;
      bestLen = ws.len;
    }
  }
  return best;
}

function partitionSessions(list: SessionRecord[]): {
  sessions: SessionRecord[];
  awake: SessionRecord[];
  sleeping: SessionRecord[];
  exited: SessionRecord[];
} {
  const awake: SessionRecord[] = [];
  const sleeping: SessionRecord[] = [];
  const exited: SessionRecord[] = [];
  for (const s of list) {
    if (s.status === "sleeping") sleeping.push(s);
    else if (s.status === "exited") exited.push(s);
    else awake.push(s);
  }
  return {
    sessions: [...awake, ...sleeping, ...exited],
    awake,
    sleeping,
    exited,
  };
}

/**
 * Returns the relative subpath inside a workspace, or null when the session sits directly
 * at the workspace root.
 */
export function getWorkspaceRelativeSubpath(
  sessionCwd: string,
  workspacePath: string,
): string | null {
  const cleanCwd = sessionCwd.trim().replace(/\\/g, "/").replace(/\/+$/, "");
  const cleanWs = workspacePath.trim().replace(/\\/g, "/").replace(/\/+$/, "");
  if (!cleanCwd || !cleanWs) return null;
  const lowerCwd = cleanCwd.toLowerCase();
  const lowerWs = cleanWs.toLowerCase();
  if (lowerCwd === lowerWs) return null;
  if (lowerCwd.startsWith(`${lowerWs}/`)) {
    return cleanCwd.slice(cleanWs.length + 1);
  }
  return null;
}

export interface WorkspaceSessionGroup {
  workspace: WorkspaceConfig;
  sessions: SessionRecord[];
  awake: SessionRecord[];
  sleeping: SessionRecord[];
  exited: SessionRecord[];
}

export function groupSessionsByWorkspace(
  sessions: SessionRecord[],
  workspaces: WorkspaceConfig[],
): {
  workspaceGroups: WorkspaceSessionGroup[];
  ungrouped: SessionRecord[];
} {
  const prepared = prepareWorkspaces(workspaces);
  const byWsId = new Map<string, SessionRecord[]>();
  for (const ws of workspaces) {
    byWsId.set(ws.id, []);
  }
  const ungrouped: SessionRecord[] = [];

  for (const session of sessions) {
    const match = findMatchingNormalizedWorkspace(
      normalizeWorkspacePath(session.worktree?.repoRoot ?? session.cwd),
      prepared,
    );
    if (match) {
      byWsId.get(match.id)?.push(session);
    } else {
      ungrouped.push(session);
    }
  }

  const workspaceGroups: WorkspaceSessionGroup[] = workspaces.map((workspace) => ({
    workspace,
    ...partitionSessions(byWsId.get(workspace.id) ?? []),
  }));

  return { workspaceGroups, ungrouped };
}

/**
 * Returns sessions in their top-to-bottom visual order in the sidebar so Ctrl+1..9 shortcuts
 * match what the user sees whether or not workspaces are configured.
 */
export function getOrderedVisibleSessions(
  sessions: SessionRecord[],
  workspaces: WorkspaceConfig[],
): SessionRecord[] {
  if (workspaces.length === 0) {
    return partitionSessions(sessions).sessions;
  }

  const { workspaceGroups, ungrouped } = groupSessionsByWorkspace(sessions, workspaces);
  const ordered: SessionRecord[] = [];
  for (const group of workspaceGroups) {
    ordered.push(...group.sessions);
  }
  ordered.push(...partitionSessions(ungrouped).sessions);
  return ordered;
}

