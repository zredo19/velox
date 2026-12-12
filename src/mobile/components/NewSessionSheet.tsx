import { memo, useCallback, useEffect, useState } from "react";
import { AlertCircle, Check, Folder, Plus, X } from "lucide-react";
import { AgentIcon } from "../../components/icons/AgentIcons.tsx";
import { useMobileT } from "../i18n.ts";
import type { MobilePreset, MobileWorkspace } from "../protocol.ts";

export interface NewSessionSheetProps {
  open: boolean;
  presets: readonly MobilePreset[];
  workspaces: readonly MobileWorkspace[];
  onClose: () => void;
  onCreate: (presetId: string, workspacePath: string, title: string | null) => Promise<string | null>;
}

export const NewSessionSheet = memo(function NewSessionSheet({
  open,
  presets,
  workspaces,
  onClose,
  onCreate,
}: NewSessionSheetProps) {
  const t = useMobileT();
  const [presetId, setPresetId] = useState<string>("");
  const [workspacePath, setWorkspacePath] = useState<string>("");
  const [title, setTitle] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setError(null);
    setTitle("");
    setPresetId((prev) =>
      presets.some((p) => p.id === prev) ? prev : (presets[0]?.id ?? ""),
    );
    setWorkspacePath((prev) =>
      workspaces.some((w) => w.path === prev) ? prev : (workspaces[0]?.path ?? ""),
    );
  }, [open, presets, workspaces]);

  const handleSubmit = useCallback(
    async (e: React.FormEvent) => {
      e.preventDefault();
      if (submitting || !presetId || !workspacePath) return;
      setSubmitting(true);
      setError(null);
      try {
        const errMsg = await onCreate(presetId, workspacePath, title.trim() || null);
        if (errMsg) {
          setError(errMsg);
        } else {
          onClose();
        }
      } catch {
        setError(t("newSession.errCreate"));
      } finally {
        setSubmitting(false);
      }
    },
    [onClose, onCreate, presetId, submitting, t, title, workspacePath],
  );

  if (!open) return null;

  const hasOptions = presets.length > 0 && workspaces.length > 0;

  return (
    <div
      className="fixed inset-0 z-40 flex flex-col justify-end bg-[var(--velox-backdrop)]"
      onClick={(e) => {
        if (e.target === e.currentTarget && !submitting) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={t("newSession.title")}
        className="w-full max-h-[88dvh] flex flex-col rounded-t-3xl bg-[var(--velox-surface)] border-t border-[var(--velox-border-strong)] velox-safe-bottom"
      >
        {/* Sheet header */}
        <div className="shrink-0 flex items-center justify-between px-5 pt-4 pb-3 border-b border-[var(--velox-border-subtle)]">
          <h2 className="text-[19px] font-semibold text-[var(--velox-ink)]">
            {t("newSession.title")}
          </h2>
          <button
            type="button"
            disabled={submitting}
            onClick={onClose}
            aria-label={t("newSession.closeAria")}
            className="velox-tap w-[44px] h-[44px] rounded-xl bg-[var(--velox-elevated)] border border-[var(--velox-border)] text-[var(--velox-ink-secondary)] flex items-center justify-center cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Form body */}
        <form
          onSubmit={(e) => void handleSubmit(e)}
          className="flex-1 velox-mobile-scroll px-5 py-4 space-y-5"
        >
          {presets.length === 0 ? (
            <p className="text-[15px] text-[var(--velox-ink-secondary)] py-6 text-center">
              {t("newSession.noOptions")}
            </p>
          ) : workspaces.length === 0 ? (
            <p className="text-[15px] text-[var(--velox-ink-secondary)] py-6 text-center">
              {t("newSession.noWorkspaces")}
            </p>
          ) : (
            <>
              {/* Agent presets */}
              <div>
                <div className="text-[15px] font-medium text-[var(--velox-ink-secondary)] mb-2">
                  {t("newSession.agentLabel")}
                </div>
                <div className="grid grid-cols-2 gap-2.5">
                  {presets.map((preset) => {
                    const selected = preset.id === presetId;
                    return (
                      <button
                        key={preset.id}
                        type="button"
                        onClick={() => setPresetId(preset.id)}
                        className={`velox-tap min-h-[54px] px-3.5 py-2.5 rounded-2xl border flex items-center gap-2.5 text-left cursor-pointer ${
                          selected
                            ? "bg-[var(--velox-active)] border-[var(--velox-accent)] text-[var(--velox-ink)]"
                            : "bg-[var(--velox-elevated)] border-[var(--velox-border)] text-[var(--velox-ink-secondary)]"
                        }`}
                      >
                        <AgentIcon kind={preset.agentKind} className="w-6 h-6 shrink-0" active />
                        <span className="text-[15px] font-medium truncate flex-1">
                          {preset.label}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Project workspaces */}
              <div>
                <div className="text-[15px] font-medium text-[var(--velox-ink-secondary)] mb-2">
                  {t("newSession.workspaceLabel")}
                </div>
                <div className="space-y-2">
                  {workspaces.map((ws) => {
                    const selected = ws.path === workspacePath;
                    return (
                      <button
                        key={ws.path}
                        type="button"
                        onClick={() => setWorkspacePath(ws.path)}
                        className={`velox-tap w-full min-h-[50px] px-4 py-2.5 rounded-2xl border flex items-center justify-between gap-3 text-left cursor-pointer ${
                          selected
                            ? "bg-[var(--velox-active)] border-[var(--velox-accent)] text-[var(--velox-ink)]"
                            : "bg-[var(--velox-elevated)] border-[var(--velox-border)] text-[var(--velox-ink-secondary)]"
                        }`}
                      >
                        <span className="flex items-center gap-2.5 min-w-0">
                          <Folder className="w-5 h-5 shrink-0 text-[var(--velox-accent-soft)]" />
                          <span className="text-[16px] font-medium truncate">{ws.name}</span>
                        </span>
                        {selected && (
                          <Check className="w-5 h-5 shrink-0 text-[var(--velox-accent-soft)]" />
                        )}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Optional title */}
              <div>
                <label
                  htmlFor="velox-new-title"
                  className="block text-[15px] font-medium text-[var(--velox-ink-secondary)] mb-1.5"
                >
                  {t("newSession.titleLabel")}
                </label>
                <input
                  id="velox-new-title"
                  type="text"
                  maxLength={64}
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder={t("newSession.titlePlaceholder")}
                  className="w-full h-[48px] px-3.5 rounded-2xl bg-[var(--velox-canvas)] border border-[var(--velox-border-strong)] text-[16px] text-[var(--velox-ink)] placeholder:text-[var(--velox-ink-faint)] outline-none focus:border-[var(--velox-accent)]"
                />
              </div>
            </>
          )}

          {error && (
            <div
              role="alert"
              className="rounded-xl bg-rose-500/15 border border-rose-500/35 px-3.5 py-2.5 text-[15px] text-[var(--velox-danger-text)] flex items-start gap-2"
            >
              <AlertCircle className="w-5 h-5 shrink-0 mt-0.5" />
              <span>{error}</span>
            </div>
          )}

          {hasOptions && (
            <button
              type="submit"
              disabled={submitting || !presetId || !workspacePath}
              className="velox-tap w-full min-h-[52px] rounded-2xl bg-[var(--velox-accent)] text-[var(--velox-accent-fg)] font-semibold text-[16px] flex items-center justify-center gap-2 disabled:opacity-40 cursor-pointer"
            >
              <Plus className="w-5 h-5 stroke-[2.4]" />
              <span>{submitting ? t("newSession.submitting") : t("newSession.submit")}</span>
            </button>
          )}
        </form>
      </div>
    </div>
  );
});
