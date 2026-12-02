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
  let best: WorkspaceConfig | null = null;
  let bestLen = -1;
  for (const ws of workspaces) {
    if (!isPathInsideWorkspace(sessionCwd, ws.path)) continue;
    const len = normalizeWorkspacePath(ws.path).length;
    if (len > bestLen) {
      best = ws;
      bestLen = len;
    }
  }
  return best;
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
  const byWsId = new Map<string, SessionRecord[]>();
  for (const ws of workspaces) {
    byWsId.set(ws.id, []);
  }
  const ungrouped: SessionRecord[] = [];

  for (const session of sessions) {
    const match = findMatchingWorkspace(session.cwd, workspaces);
    if (match) {
      byWsId.get(match.id)?.push(session);
    } else {
      ungrouped.push(session);
    }
  }

  const workspaceGroups: WorkspaceSessionGroup[] = workspaces.map((workspace) => {
    const list = byWsId.get(workspace.id) ?? [];
    const awake: SessionRecord[] = [];
    const sleeping: SessionRecord[] = [];
    const exited: SessionRecord[] = [];
    for (const s of list) {
      if (s.status === "sleeping") sleeping.push(s);
      else if (s.status === "exited") exited.push(s);
      else awake.push(s);
    }
    return {
      workspace,
      sessions: [...awake, ...sleeping, ...exited],
      awake,
      sleeping,
      exited,
    };
  });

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
  const partition = (list: SessionRecord[]) => {
    const awake: SessionRecord[] = [];
    const sleeping: SessionRecord[] = [];
    const exited: SessionRecord[] = [];
    for (const s of list) {
      if (s.status === "sleeping") sleeping.push(s);
      else if (s.status === "exited") exited.push(s);
      else awake.push(s);
    }
    return [...awake, ...sleeping, ...exited];
  };

  if (workspaces.length === 0) {
    return partition(sessions);
  }

  const { workspaceGroups, ungrouped } = groupSessionsByWorkspace(sessions, workspaces);
  const ordered: SessionRecord[] = [];
  for (const group of workspaceGroups) {
    ordered.push(...group.sessions);
  }
  ordered.push(...partition(ungrouped));
  return ordered;
}

