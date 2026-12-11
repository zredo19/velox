import { useEffect, useMemo, useRef, useState } from "react";
import { Folder, FolderOpen, X } from "lucide-react";
import { getErrorMessage } from "../lib/errors";
import { veloxApi } from "../lib/tauri";
import { useBackdropClose } from "../lib/useBackdropClose";
import { normalizeWorkspacePath } from "../lib/workspaces";
import type { AgentKind, AgentPreset, WorkspaceConfig } from "../types/ipc";
import { AgentIcon } from "./icons/AgentIcons";
import { useT } from "../i18n";
// == Lane I ==
import {
  WorktreeLauncherSection,
  type WorktreeLaunchConfig,
} from "./changes/WorktreeLauncherSection";

export interface AgentLauncherModalProps {
  open: boolean;
  onClose: () => void;
  presets: AgentPreset[];
  recentDirs: string[];
  workspaces?: WorkspaceConfig[];
  defaultCwd: string;
  workspaceName?: string | null;
  initialKind?: AgentKind | null;
  onLaunch: (
    presetId: string,
    cwd: string,
    title?: string,
    worktree?: { repoRoot: string; branchName: string; baseBranch: string },
  ) => void;
}

const AGENT_ORDER: AgentKind[] = [
  "claude",
  "agy",
  "codex",
  "opencode",
  "shell",
];

function getShortPath(path: string): string {
  const parts = path.split(/[\\/]/).filter(Boolean);
  if (parts.length <= 2) return path;
  return `…/${parts.slice(-2).join("/")}`;
}

export function AgentLauncherModal({
  open,
  onClose,
  presets,
  recentDirs,
  workspaces = [],
  defaultCwd,
  workspaceName = null,
  initialKind = null,
  onLaunch,
}: AgentLauncherModalProps) {
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [cwd, setCwd] = useState(defaultCwd);
  const [title, setTitle] = useState("");
  const [browsing, setBrowsing] = useState(false);
  const [browseError, setBrowseError] = useState<string | null>(null);
  // == Lane I ==
  const [worktreeConfig, setWorktreeConfig] = useState<WorktreeLaunchConfig | null>(null);
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const cwdInputRef = useRef<HTMLInputElement | null>(null);
  const t = useT();
  const backdropClose = useBackdropClose(onClose);

  const sortedPresets = useMemo(() => {
    return [...presets].sort((a, b) => {
      const aIdx = AGENT_ORDER.indexOf(a.kind);
      const bIdx = AGENT_ORDER.indexOf(b.kind);
      return (aIdx === -1 ? 99 : aIdx) - (bIdx === -1 ? 99 : bIdx);
    });
  }, [presets]);

  useEffect(() => {
    if (open) {
      const initialIdx = initialKind
        ? sortedPresets.findIndex((p) => p.kind === initialKind)
        : 0;
      setSelectedIndex(initialIdx >= 0 ? initialIdx : 0);
      setCwd(defaultCwd);
      setTitle("");
      setBrowseError(null);
      setWorktreeConfig(null);
      // Move focus off xterm's hidden helper textarea so keys never leak into the terminal behind.
      requestAnimationFrame(() => dialogRef.current?.focus());
    }
  }, [open, defaultCwd, initialKind, sortedPresets]);

  useEffect(() => {
    if (!open) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onClose();
        return;
      }

      const isXtermHelper =
        e.target instanceof HTMLElement &&
        e.target.classList.contains("xterm-helper-textarea");
      const inTextInput =
        !isXtermHelper &&
        (e.target instanceof HTMLInputElement ||
          e.target instanceof HTMLTextAreaElement ||
          e.target instanceof HTMLSelectElement);

      const triggerLaunch = (presetId: string) => {
        if (worktreeConfig?.enabled) {
          if (!worktreeConfig.valid) return;
          onLaunch(presetId, cwd.trim() || defaultCwd, title.trim() || undefined, {
            repoRoot: worktreeConfig.repoRoot,
            branchName: worktreeConfig.branchName,
            baseBranch: worktreeConfig.baseBranch,
          });
        } else {
          onLaunch(presetId, cwd.trim() || defaultCwd, title.trim() || undefined);
        }
      };

      if (e.key === "Enter" && !e.shiftKey) {
        if (e.target instanceof HTMLButtonElement || e.target instanceof HTMLSelectElement) return;
        const chosen = sortedPresets[selectedIndex];
        if (chosen) {
          e.preventDefault();
          e.stopPropagation();
          triggerLaunch(chosen.id);
        }
        return;
      }

      if (inTextInput) return;

      if (e.key === "ArrowDown" || e.key === "ArrowRight") {
        e.preventDefault();
        e.stopPropagation();
        setSelectedIndex((i) => Math.min(i + 1, sortedPresets.length - 1));
      } else if (e.key === "ArrowUp" || e.key === "ArrowLeft") {
        e.preventDefault();
        e.stopPropagation();
        setSelectedIndex((i) => Math.max(i - 1, 0));
      } else if (!e.ctrlKey && !e.altKey && !e.metaKey && e.key >= "1" && e.key <= "9") {
        const idx = parseInt(e.key, 10) - 1;
        const chosen = sortedPresets[idx];
        if (chosen) {
          e.preventDefault();
          e.stopPropagation();
          triggerLaunch(chosen.id);
        }
      }
    };

    window.addEventListener("keydown", handleKeyDown, true);
    return () => window.removeEventListener("keydown", handleKeyDown, true);
  }, [open, sortedPresets, selectedIndex, cwd, defaultCwd, title, worktreeConfig, onClose, onLaunch]);

  const handleBrowse = async () => {
    setBrowsing(true);
    setBrowseError(null);
    try {
      const selected = await veloxApi.pickDirectory(cwd || defaultCwd);
      if (selected) setCwd(selected);
    } catch (err) {
      setBrowseError(getErrorMessage(err, t("launcher.browseFailed")));
    } finally {
      setBrowsing(false);
      cwdInputRef.current?.focus();
    }
  };

  if (!open) return null;

  const activePreset = sortedPresets[selectedIndex];
  const worktreeInvalid = Boolean(worktreeConfig?.enabled && !worktreeConfig.valid);
  const submitLaunch = (presetId: string) => {
    if (worktreeConfig?.enabled) {
      if (!worktreeConfig.valid) return;
      onLaunch(presetId, cwd.trim() || defaultCwd, title.trim() || undefined, {
        repoRoot: worktreeConfig.repoRoot,
        branchName: worktreeConfig.branchName,
        baseBranch: worktreeConfig.baseBranch,
      });
    } else {
      onLaunch(presetId, cwd.trim() || defaultCwd, title.trim() || undefined);
    }
  };

  return (
    <div
      ref={dialogRef}
      tabIndex={-1}
      className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--velox-backdrop)] backdrop-blur-[5px] p-4 outline-none animate-velox-fade-in"
      {...backdropClose}
      role="dialog"
      aria-modal="true"
      aria-labelledby="velox-launcher-title"
    >
      <div className="w-full max-w-[556px] bg-[var(--velox-modal-bg)] border border-[var(--velox-border-strong)] rounded-xl shadow-[var(--velox-shadow-modal)] overflow-hidden animate-velox-pop-in">
        {/* Header */}
        <div className="flex items-center justify-between px-5 py-3.5 border-b border-[var(--velox-border-subtle)]">
          <div className="min-w-0">
            <div className="flex items-center gap-2 min-w-0">
              <h2
                id="velox-launcher-title"
                className="text-[14.5px] font-medium text-[var(--velox-ink)]"
              >
                {t("launcher.title")}
              </h2>
              {workspaceName && (
                <span
                  title={defaultCwd}
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-[var(--velox-accent)]/15 border border-[var(--velox-accent)]/30 text-[11px] font-medium text-[var(--velox-accent-soft)] truncate max-w-[220px]"
                >
                  <Folder className="w-3 h-3 shrink-0" />
                  <span className="truncate">{workspaceName}</span>
                </span>
              )}
            </div>
            <p className="text-[12px] text-[var(--velox-ink-soft)] mt-0.5">
              {t("launcher.subtitle", { max: sortedPresets.length })}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={t("launcher.close")}
            className="h-7 w-7 flex items-center justify-center rounded-md text-[var(--velox-ink-soft)] hover:text-[var(--velox-ink)] hover:bg-[var(--velox-hover)] transition-colors cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-4">
          {/* Agent grid */}
          <div className="grid grid-cols-2 gap-2">
            {sortedPresets.map((preset, index) => {
              const selected = index === selectedIndex;
              return (
                <button
                  key={preset.id}
                  type="button"
                  onMouseEnter={() => setSelectedIndex(index)}
                  onClick={() => submitLaunch(preset.id)}
                  style={{
                    borderColor: selected
                      ? preset.accentColor
                      : "var(--velox-border)",
                    boxShadow: selected
                      ? `0 0 0 1px color-mix(in srgb, ${preset.accentColor} 35%, transparent), 0 8px 20px -12px ${preset.accentColor}`
                      : undefined,
                  }}
                  className={`text-left px-3 py-2.5 rounded-xl border transition-all duration-150 active:scale-[0.985] flex items-start gap-2.5 cursor-pointer ${
                    selected
                      ? "bg-[var(--velox-active)]"
                      : "bg-[var(--velox-canvas)]/80 hover:bg-[var(--velox-elevated)]"
                  }`}
                >
                  <div className="mt-0.5 w-7 h-7 rounded-lg bg-[var(--velox-canvas)] border border-[var(--velox-border-subtle)] flex items-center justify-center shrink-0">
                    <AgentIcon kind={preset.kind} className="w-4 h-4" active />
                  </div>

                  <div className="min-w-0 flex-1">
                    <div className="flex items-center justify-between gap-1.5">
                      <div className="flex items-center gap-1.5 min-w-0">
                        <span className="text-[13px] font-medium text-[var(--velox-ink)] truncate">
                          {preset.label}
                        </span>
                        {preset.profile && (
                          <span
                            className="text-[10.5px] px-1.5 py-0.2 rounded font-medium shrink-0"
                            style={{
                              backgroundColor:
                                preset.profile === "trabajo"
                                  ? "var(--velox-profile-work-bg)"
                                  : "var(--velox-profile-other-bg)",
                              color:
                                preset.profile === "trabajo"
                                  ? "var(--velox-profile-work)"
                                  : "var(--velox-profile-other)",
                            }}
                          >
                            {preset.profile}
                          </span>
                        )}
                      </div>
                      <span className="velox-kbd shrink-0">{index + 1}</span>
                    </div>

                    <div className="flex items-center gap-1.5 mt-0.5">
                      <p className="text-[11.5px] text-[var(--velox-ink-soft)] truncate">
                        {preset.description}
                      </p>
                      {!preset.installed && (
                        <span className="shrink-0 text-[10px] px-1 py-0.2 rounded bg-rose-500/15 text-[var(--velox-danger-text)]">
                          {t("launcher.missing")}
                        </span>
                      )}
                    </div>
                  </div>
                </button>
              );
            })}
          </div>

          {/* Folder picker + recent dirs */}
          <div>
            <label className="block text-[12px] font-medium text-[var(--velox-ink-secondary)] mb-1.5">
              {t("launcher.folder")}
            </label>
            <div className="flex gap-2">
              <input
                ref={cwdInputRef}
                type="text"
                value={cwd}
                onChange={(e) => {
                  setCwd(e.target.value);
                  if (browseError) setBrowseError(null);
                }}
                placeholder="C:\Users\..."
                className="flex-1 h-9 px-3 rounded-lg bg-[var(--velox-canvas)] border border-[var(--velox-border)] focus:border-[var(--velox-accent)]/60 text-[12.5px] font-mono text-[var(--velox-ink)] placeholder:text-[var(--velox-ink-faint)] outline-none transition-colors"
              />
              <button
                type="button"
                disabled={browsing}
                onClick={() => void handleBrowse()}
                className="h-9 px-3 rounded-lg bg-[var(--velox-elevated)] hover:bg-[var(--velox-hover)] active:scale-[0.97] border border-[var(--velox-border)] text-[12.5px] text-[var(--velox-ink)] inline-flex items-center gap-1.5 transition-all cursor-pointer disabled:opacity-50"
              >
                <FolderOpen className="w-3.5 h-3.5 text-[var(--velox-ink-secondary)]" />
                <span>{browsing ? "…" : t("launcher.browse")}</span>
              </button>
            </div>

            {browseError && (
              <p role="alert" className="mt-1.5 text-[11.5px] text-[var(--velox-danger-text)]">
                {browseError}
              </p>
            )}

            {(workspaces.length > 0 || recentDirs.length > 0) && (
              <div className="mt-2 flex flex-wrap gap-1.5">
                {workspaces.map((ws) => {
                  const selected =
                    normalizeWorkspacePath(cwd) === normalizeWorkspacePath(ws.path);
                  return (
                    <button
                      key={ws.id}
                      type="button"
                      onClick={() => setCwd(ws.path)}
                      title={ws.path}
                      className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-medium border transition-colors cursor-pointer ${
                        selected
                          ? "bg-[var(--velox-active)] border-[var(--velox-accent)]/55 text-[var(--velox-accent-soft)]"
                          : "bg-[var(--velox-elevated)]/80 border-[var(--velox-border)] text-[var(--velox-ink-secondary)] hover:text-[var(--velox-ink)] hover:border-[var(--velox-border-strong)]"
                      }`}
                    >
                      <Folder className="w-2.5 h-2.5 shrink-0 opacity-80" />
                      <span>{ws.name}</span>
                    </button>
                  );
                })}
                {recentDirs
                  .filter(
                    (dir) =>
                      !workspaces.some(
                        (ws) =>
                          normalizeWorkspacePath(ws.path) === normalizeWorkspacePath(dir),
                      ),
                  )
                  .slice(0, 5)
                  .map((dir) => (
                    <button
                      key={dir}
                      type="button"
                      onClick={() => setCwd(dir)}
                      title={dir}
                      className={`px-2 py-0.5 rounded-md text-[11px] font-mono border transition-colors cursor-pointer ${
                        normalizeWorkspacePath(cwd) === normalizeWorkspacePath(dir)
                          ? "bg-[var(--velox-active)] border-[var(--velox-accent)]/45 text-[var(--velox-accent-soft)]"
                          : "bg-[var(--velox-canvas)]/70 border-[var(--velox-border-subtle)] text-[var(--velox-ink-soft)] hover:text-[var(--velox-ink)] hover:border-[var(--velox-border-strong)]"
                      }`}
                    >
                      {getShortPath(dir)}
                    </button>
                  ))}
              </div>
            )}
          </div>

          {/* Optional custom title */}
          <div>
            <label className="block text-[12px] font-medium text-[var(--velox-ink-secondary)] mb-1.5">
              {t("launcher.label")}
            </label>
            <input
              type="text"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder={t("launcher.label.placeholder")}
              className="w-full h-9 px-3 rounded-lg bg-[var(--velox-canvas)] border border-[var(--velox-border)] focus:border-[var(--velox-accent)]/60 text-[12.5px] text-[var(--velox-ink)] placeholder:text-[var(--velox-ink-faint)] outline-none transition-colors"
            />
          </div>

          {/* == Lane I == Optional isolated git worktree */}
          <WorktreeLauncherSection
            cwd={cwd.trim() || defaultCwd}
            title={title}
            onChange={setWorktreeConfig}
          />
        </div>

        {/* Footer */}
        <div className="px-5 py-3 bg-[var(--velox-canvas)]/60 border-t border-[var(--velox-border-subtle)] flex items-center justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="h-8 px-3.5 rounded-lg text-[12.5px] text-[var(--velox-ink-secondary)] hover:text-[var(--velox-ink)] hover:bg-[var(--velox-hover)] transition-colors cursor-pointer"
          >
            {t("common.cancel")}
          </button>
          <button
            type="button"
            disabled={!activePreset || worktreeInvalid}
            onClick={() => {
              if (activePreset) {
                submitLaunch(activePreset.id);
              }
            }}
            style={
              activePreset
                ? { backgroundColor: activePreset.accentColor }
                : undefined
            }
            className="h-8 px-4 rounded-lg bg-[var(--velox-accent)] hover:brightness-110 active:scale-[0.98] text-[#080B12] text-[12.5px] font-semibold transition-all cursor-pointer disabled:opacity-40"
          >
            {activePreset
              ? t("launcher.launch", { agent: activePreset.label })
              : t("launcher.launchAgent")}
          </button>
        </div>
      </div>
    </div>
  );
}
