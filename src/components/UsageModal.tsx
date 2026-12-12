import { useEffect, useMemo, useState } from "react";
import {
  ArrowDown,
  ArrowUp,
  BarChart3,
  Eye,
  EyeOff,
  FlaskConical,
  Gauge,
  Plus,
  RefreshCw,
  Trash2,
  X,
} from "lucide-react";
import { openDailyStats } from "../lib/dailyStatsRecorder";
import { getErrorMessage } from "../lib/errors";
import { DEFAULT_USAGE_CONFIG, veloxApi } from "../lib/tauri";
import { useBackdropClose } from "../lib/useBackdropClose";
import {
  accountName,
  formatAgo,
  formatPercent,
  formatReset,
  LEVEL_COLORS,
  sortAccounts,
  usageLevel,
} from "../lib/usage";
import type {
  AgentKind,
  CustomUsageSource,
  UsageAccount,
  UsageCommandTest,
  UsageConfig,
  UsageDisplay,
  UsageSnapshot,
  UsageWindow,
} from "../types/ipc";
import { AgentIcon } from "./icons/AgentIcons";
import { NumberedAgentIcon } from "./UsageMeters";
import { useT, type MessageKey } from "../i18n";

export interface UsageModalProps {
  open: boolean;
  onClose: () => void;
  config: UsageConfig | null;
  snapshot: UsageSnapshot | null;
  loading: boolean;
  error: string | null;
  onRefresh: () => void;
  onSave: (next: UsageConfig) => Promise<void>;
}

const DISPLAY_OPTIONS: { value: UsageDisplay; label: MessageKey }[] = [
  { value: "max", label: "usage.display.max" },
  { value: "short", label: "usage.display.short" },
  { value: "long", label: "usage.display.long" },
];

const REFRESH_OPTIONS = [1, 2, 5, 10, 15, 30];

const ICON_OPTIONS: { value: AgentKind; label: string }[] = [
  { value: "claude", label: "Claude" },
  { value: "agy", label: "Antigravity" },
  { value: "codex", label: "Codex" },
  { value: "opencode", label: "OpenCode" },
  { value: "shell", label: "" }, // translated at render time (usage.icon.shell)
];

const inputClass =
  "h-7 px-2 rounded-md bg-[var(--velox-canvas)] border border-[var(--velox-border)] text-[12px] text-[var(--velox-ink)] focus:outline-none focus:border-[var(--velox-accent)]/60";

function Toggle({ checked, onChange, label }: { checked: boolean; onChange: (v: boolean) => void; label: string }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      onClick={() => onChange(!checked)}
      className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full border transition-colors cursor-pointer ${
        checked
          ? "bg-[var(--velox-accent)] border-[var(--velox-accent)]"
          : "bg-[var(--velox-elevated)] border-[var(--velox-border-strong)]"
      }`}
    >
      <span
        className={`inline-block h-3.5 w-3.5 rounded-full bg-white shadow-sm transition-transform ${
          checked ? "translate-x-[18px]" : "translate-x-[2px]"
        }`}
      />
    </button>
  );
}

function WindowBar({ w, cfg }: { w: UsageWindow; cfg: UsageConfig }) {
  const t = useT();
  const color = LEVEL_COLORS[usageLevel(w.usedPercent, cfg)];
  const reset = formatReset(w.resetsAt);
  return (
    <div className="flex items-center gap-2 text-[11px]">
      <span className="w-16 shrink-0 text-[var(--velox-ink-muted)] truncate">{w.label}</span>
      <div className="flex-1 h-1.5 rounded-full bg-[var(--velox-border)] overflow-hidden">
        <div
          className="h-full rounded-full"
          style={{ width: `${Math.min(100, Math.max(0, w.usedPercent))}%`, backgroundColor: color }}
        />
      </div>
      <span className="w-10 text-right font-mono tabular-nums" style={{ color }}>
        {formatPercent(w.usedPercent)}
      </span>
      <span className="w-28 shrink-0 text-[var(--velox-ink-faint)] truncate">
        {reset ? t("usage.resets", { when: reset }) : ""}
      </span>
    </div>
  );
}

function newSourceId(existing: CustomUsageSource[]): string {
  let n = existing.length + 1;
  while (existing.some((s) => s.id === `fuente-${n}`)) n += 1;
  return `fuente-${n}`;
}

export function UsageModal({
  open,
  onClose,
  config,
  snapshot,
  loading,
  error,
  onRefresh,
  onSave,
}: UsageModalProps) {
  const t = useT();
  const backdropClose = useBackdropClose(onClose);
  const [draft, setDraft] = useState<UsageConfig>(() => ({
    ...DEFAULT_USAGE_CONFIG,
    ...config,
  }));
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [tests, setTests] = useState<Record<string, { result?: UsageCommandTest; error?: string; running?: boolean }>>({});

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [open, onClose]);

  const accounts = useMemo(
    () => (snapshot ? sortAccounts(snapshot.accounts, draft) : []),
    [snapshot, draft],
  );

  if (!open) return null;

  const patch = (p: Partial<UsageConfig>) => setDraft((d) => ({ ...d, ...p }));

  const toggleHidden = (id: string) =>
    patch({
      hidden: draft.hidden.includes(id)
        ? draft.hidden.filter((h) => h !== id)
        : [...draft.hidden, id],
    });

  const move = (id: string, delta: number) => {
    const ids = accounts.map((a) => a.id);
    const i = ids.indexOf(id);
    const j = i + delta;
    if (i < 0 || j < 0 || j >= ids.length) return;
    [ids[i], ids[j]] = [ids[j], ids[i]];
    patch({ order: ids });
  };

  const setLabel = (id: string, value: string) => {
    const labels = { ...draft.labels };
    if (value.trim()) labels[id] = value;
    else delete labels[id];
    patch({ labels });
  };

  const updateSource = (id: string, p: Partial<CustomUsageSource>) =>
    patch({ sources: draft.sources.map((s) => (s.id === id ? { ...s, ...p } : s)) });

  const addSource = () =>
    patch({
      sources: [
        ...draft.sources,
        {
          id: newSourceId(draft.sources),
          label: t("usage.newSource"),
          icon: "shell",
          command: "Write-Output '{\"percent\": 42}'",
          enabled: true,
        },
      ],
    });

  const removeSource = (id: string) =>
    patch({ sources: draft.sources.filter((s) => s.id !== id) });

  const testSource = async (source: CustomUsageSource) => {
    setTests((prev) => ({ ...prev, [source.id]: { running: true } }));
    try {
      const result = await veloxApi.testUsageCommand(source.command);
      setTests((prev) => ({ ...prev, [source.id]: { result } }));
    } catch (err) {
      const error = getErrorMessage(err, t("usage.testFailed"));
      setTests((prev) => ({ ...prev, [source.id]: { error } }));
    }
  };

  const warnValid =
    Number.isFinite(draft.warnPercent) &&
    Number.isFinite(draft.criticalPercent) &&
    draft.warnPercent >= 1 &&
    draft.criticalPercent <= 100 &&
    draft.warnPercent < draft.criticalPercent;
  const sourcesValid = draft.sources.every((s) => s.label.trim() && s.command.trim());
  const canSave = warnValid && sourcesValid && !saving;

  const handleSave = async () => {
    if (!canSave) return;
    setSaving(true);
    setSaveError(null);
    try {
      await onSave({
        ...draft,
        sources: draft.sources.map((s) => ({ ...s, label: s.label.trim(), command: s.command.trim() })),
      });
      onClose();
    } catch (err) {
      setSaveError(getErrorMessage(err, t("usage.saveFailed")));
    } finally {
      setSaving(false);
    }
  };

  const renderAccount = (account: UsageAccount, i: number) => {
    const hidden = draft.hidden.includes(account.id);
    const noData = account.windows.length === 0;
    return (
      <div
        key={account.id}
        className="px-3 py-2.5 rounded-lg bg-[var(--velox-canvas)]/70 border border-[var(--velox-border-subtle)] space-y-2"
      >
        <div className="flex items-center gap-2">
          <NumberedAgentIcon account={account} className="w-4 h-4" dimmed={noData || hidden} />
          <input
            value={draft.labels[account.id] ?? ""}
            onChange={(e) => setLabel(account.id, e.target.value)}
            placeholder={accountName(account, { ...draft, labels: {} })}
            aria-label={t("usage.account.nameFor", { id: account.id })}
            className={`${inputClass} flex-1 min-w-0 ml-1`}
          />
          {account.account && (
            <span className="text-[10.5px] px-1.5 py-0.5 rounded bg-[var(--velox-tint)] text-[var(--velox-ink-muted)] max-w-[140px] truncate">
              {account.account}
            </span>
          )}
          <button
            type="button"
            onClick={() => move(account.id, -1)}
            disabled={i === 0}
            title={t("usage.moveUp")}
            className="h-6 w-6 flex items-center justify-center rounded text-[var(--velox-ink-soft)] hover:bg-[var(--velox-hover)] disabled:opacity-30 cursor-pointer disabled:cursor-default"
          >
            <ArrowUp className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => move(account.id, 1)}
            disabled={i === accounts.length - 1}
            title={t("usage.moveDown")}
            className="h-6 w-6 flex items-center justify-center rounded text-[var(--velox-ink-soft)] hover:bg-[var(--velox-hover)] disabled:opacity-30 cursor-pointer disabled:cursor-default"
          >
            <ArrowDown className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => toggleHidden(account.id)}
            title={hidden ? t("usage.showInBar") : t("usage.hideFromBar")}
            className="h-6 w-6 flex items-center justify-center rounded text-[var(--velox-ink-soft)] hover:bg-[var(--velox-hover)] cursor-pointer"
          >
            {hidden ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
          </button>
        </div>
        {account.windows.map((w) => (
          <WindowBar key={w.label} w={w} cfg={draft} />
        ))}
        {(account.message || account.updatedAt) && (
          <p
            className={`text-[11px] ${
              account.status === "error" || account.status === "stale"
                ? "text-[var(--velox-warning-text)]"
                : "text-[var(--velox-ink-faint)]"
            }`}
          >
            {account.message}
            {account.updatedAt
              ? `${account.message ? " · " : ""}${t("usage.measured", { ago: formatAgo(account.updatedAt) })}`
              : ""}
          </p>
        )}
      </div>
    );
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--velox-backdrop)] backdrop-blur-[5px] p-4 animate-velox-fade-in"
      {...backdropClose}
      role="dialog"
      aria-modal="true"
      aria-labelledby="velox-usage-title"
    >
      <div className="w-full max-w-[620px] bg-[var(--velox-modal-bg)] border border-[var(--velox-border-strong)] rounded-xl shadow-[var(--velox-shadow-modal)] overflow-hidden animate-velox-pop-in flex flex-col max-h-[88vh]">
        <div className="px-5 py-3.5 border-b border-[var(--velox-border-subtle)] flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Gauge className="w-4 h-4 text-[var(--velox-accent-soft)]" />
            <h2 id="velox-usage-title" className="text-[14.5px] font-medium text-[var(--velox-ink)]">
              {t("usage.title")}
            </h2>
            {snapshot && (
              <span className="text-[11px] text-[var(--velox-ink-faint)]">
                {t("usage.updated", { ago: formatAgo(snapshot.refreshedAt) })}
              </span>
            )}
          </div>
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => {
                onClose();
                openDailyStats();
              }}
              title={t("dailyStats.openButton.tooltip")}
              className="h-7 px-2 flex items-center gap-1.5 rounded-md text-[11.5px] text-[var(--velox-accent-soft)] bg-[var(--velox-accent)]/14 hover:bg-[var(--velox-accent)]/24 border border-[var(--velox-accent)]/28 cursor-pointer mr-1"
            >
              <BarChart3 className="w-3.5 h-3.5" />
              {t("dailyStats.openButton")}
            </button>
            <button
              type="button"
              onClick={onRefresh}
              disabled={loading}
              title={t("usage.refresh.tooltip")}
              aria-label={t("usage.refresh.aria")}
              className="h-7 w-7 flex items-center justify-center rounded-md text-[var(--velox-ink-soft)] hover:text-[var(--velox-ink)] hover:bg-[var(--velox-hover)] cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} />
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label={t("common.close")}
              className="h-7 w-7 flex items-center justify-center rounded-md text-[var(--velox-ink-soft)] hover:text-[var(--velox-ink)] hover:bg-[var(--velox-hover)] cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        <div className="p-5 space-y-5 overflow-y-auto">
          {/* General */}
          <section className="space-y-2.5">
            <h3 className="text-[11px] font-medium uppercase tracking-wider text-[var(--velox-ink-muted)]">
              {t("usage.section.titlebar")}
            </h3>
            <div className="flex items-center justify-between text-[12.5px] text-[var(--velox-ink-secondary)]">
              <span>{t("usage.showMeters")}</span>
              <Toggle checked={draft.enabled} onChange={(v) => patch({ enabled: v })} label={t("usage.showMeters.aria")} />
            </div>
            <div className="flex items-center justify-between text-[12.5px] text-[var(--velox-ink-secondary)]">
              <span>{t("usage.showPercent")}</span>
              <Toggle checked={draft.showPercent} onChange={(v) => patch({ showPercent: v })} label={t("usage.showPercent.aria")} />
            </div>
            <div className="flex items-center justify-between gap-3 text-[12.5px] text-[var(--velox-ink-secondary)]">
              <span>{t("usage.window")}</span>
              <select
                value={draft.display}
                onChange={(e) => patch({ display: e.target.value as UsageDisplay })}
                className={inputClass}
              >
                {DISPLAY_OPTIONS.map((o) => (
                  <option key={o.value} value={o.value}>
                    {t(o.label)}
                  </option>
                ))}
              </select>
            </div>
            <div className="flex items-center justify-between gap-3 text-[12.5px] text-[var(--velox-ink-secondary)]">
              <span>{t("usage.refreshEvery")}</span>
              <select
                value={draft.refreshMinutes}
                onChange={(e) => patch({ refreshMinutes: Number(e.target.value) })}
                className={inputClass}
              >
                {REFRESH_OPTIONS.map((m) => (
                  <option key={m} value={m}>
                    {t("usage.minutes", { n: m })}
                  </option>
                ))}
              </select>
            </div>
            <div className="flex items-center justify-between gap-3 text-[12.5px] text-[var(--velox-ink-secondary)]">
              <span>{t("usage.colors")}</span>
              <div className="flex items-center gap-2 text-[11.5px]">
                <span style={{ color: LEVEL_COLORS.warn }}>{t("usage.amber")}</span>
                <input
                  type="number"
                  min={1}
                  max={99}
                  value={draft.warnPercent}
                  onChange={(e) => patch({ warnPercent: Number(e.target.value) })}
                  className={`${inputClass} w-14`}
                />
                <span style={{ color: LEVEL_COLORS.critical }}>{t("usage.red")}</span>
                <input
                  type="number"
                  min={2}
                  max={100}
                  value={draft.criticalPercent}
                  onChange={(e) => patch({ criticalPercent: Number(e.target.value) })}
                  className={`${inputClass} w-14`}
                />
              </div>
            </div>
            {!warnValid && (
              <p className="text-[11px] text-[var(--velox-danger-text)]">
                {t("usage.thresholdError")}
              </p>
            )}
          </section>

          {/* Accounts */}
          <section className="space-y-2">
            <h3 className="text-[11px] font-medium uppercase tracking-wider text-[var(--velox-ink-muted)]">
              {t("usage.section.accounts")}
            </h3>
            {error && <p className="text-[11.5px] text-[var(--velox-danger-text)]">{error}</p>}
            {accounts.length === 0 ? (
              <p className="text-[12px] text-[var(--velox-ink-muted)]">
                {loading ? t("usage.measuring") : t("usage.noAccounts")}
              </p>
            ) : (
              accounts.map(renderAccount)
            )}
            <p className="text-[11px] text-[var(--velox-ink-faint)]">
              {t("usage.accountsHint.prefix")} (<code>~/.claude-&lt;{t("usage.accountsHint.name")}&gt;</code>,{" "}
              <code>~/.codex-&lt;{t("usage.accountsHint.name")}&gt;</code>) {t("usage.accountsHint.suffix")}
            </p>
          </section>

          {/* Custom sources */}
          <section className="space-y-2">
            <div className="flex items-center justify-between">
              <h3 className="text-[11px] font-medium uppercase tracking-wider text-[var(--velox-ink-muted)]">
                {t("usage.section.custom")}
              </h3>
              <button
                type="button"
                onClick={addSource}
                className="h-6 px-2 flex items-center gap-1 rounded-md text-[11.5px] text-[var(--velox-accent-soft)] bg-[var(--velox-accent)]/14 hover:bg-[var(--velox-accent)]/24 border border-[var(--velox-accent)]/28 cursor-pointer"
              >
                <Plus className="w-3 h-3" />
                {t("common.add")}
              </button>
            </div>
            <p className="text-[11px] text-[var(--velox-ink-faint)] leading-relaxed">
              {t("usage.customHint.prefix")} <code>{"{\"percent\": 42}"}</code>,{" "}
              <code>{"{\"used\": 30, \"limit\": 120}"}</code> {t("usage.customHint.or")}{" "}
              <code>{"{\"windows\": [{\"label\": \"5h\", \"percent\": 12}]}"}</code>.{" "}
              {t("usage.customHint.suffix")}
            </p>
            {draft.sources.map((source) => {
              const test = tests[source.id];
              return (
                <div
                  key={source.id}
                  className="px-3 py-2.5 rounded-lg bg-[var(--velox-canvas)]/70 border border-[var(--velox-border-subtle)] space-y-2"
                >
                  <div className="flex items-center gap-2">
                    <AgentIcon kind={source.icon} className="w-4 h-4 shrink-0" active={source.enabled} />
                    <input
                      value={source.label}
                      onChange={(e) => updateSource(source.id, { label: e.target.value })}
                      placeholder={t("common.name")}
                      aria-label={t("usage.source.name.aria")}
                      className={`${inputClass} flex-1 min-w-0`}
                    />
                    <select
                      value={source.icon}
                      onChange={(e) => updateSource(source.id, { icon: e.target.value as AgentKind })}
                      aria-label={t("usage.source.icon")}
                      className={inputClass}
                    >
                      {ICON_OPTIONS.map((o) => (
                        <option key={o.value} value={o.value}>
                          {o.label || t("usage.icon.shell")}
                        </option>
                      ))}
                    </select>
                    <Toggle
                      checked={source.enabled}
                      onChange={(v) => updateSource(source.id, { enabled: v })}
                      label={t("usage.source.enabled")}
                    />
                    <button
                      type="button"
                      onClick={() => removeSource(source.id)}
                      title={t("common.remove")}
                      className="h-6 w-6 flex items-center justify-center rounded text-[var(--velox-ink-soft)] hover:text-rose-500 hover:bg-[var(--velox-hover)] cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                  <div className="flex items-start gap-2">
                    <textarea
                      value={source.command}
                      onChange={(e) => updateSource(source.id, { command: e.target.value })}
                      rows={2}
                      spellCheck={false}
                      aria-label={t("usage.source.command")}
                      className={`${inputClass} h-auto py-1.5 flex-1 font-mono text-[11.5px] resize-y`}
                    />
                    <button
                      type="button"
                      onClick={() => void testSource(source)}
                      disabled={test?.running || !source.command.trim()}
                      className="h-7 px-2 flex items-center gap-1 rounded-md text-[11.5px] text-[var(--velox-ink-secondary)] border border-[var(--velox-border)] hover:bg-[var(--velox-hover)] disabled:opacity-50 cursor-pointer"
                    >
                      <FlaskConical className="w-3 h-3" />
                      {test?.running ? "…" : t("usage.source.test")}
                    </button>
                  </div>
                  {test?.error && (
                    <p className="text-[11px] text-[var(--velox-danger-text)]">{test.error}</p>
                  )}
                  {test?.result?.windows.map((w) => <WindowBar key={w.label} w={w} cfg={draft} />)}
                </div>
              );
            })}
          </section>
        </div>

        <div className="px-5 py-3 border-t border-[var(--velox-border-subtle)] flex items-center justify-between gap-3">
          <span className="text-[11.5px] text-[var(--velox-danger-text)] truncate">{saveError}</span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="h-8 px-3 rounded-lg text-[12px] text-[var(--velox-ink-secondary)] hover:bg-[var(--velox-hover)] cursor-pointer"
            >
              {t("common.cancel")}
            </button>
            <button
              type="button"
              onClick={() => void handleSave()}
              disabled={!canSave}
              className="h-8 px-4 rounded-lg bg-[var(--velox-accent)] hover:brightness-110 text-[var(--velox-accent-fg)] text-[12px] font-semibold disabled:opacity-50 cursor-pointer disabled:cursor-default"
            >
              {saving ? t("common.saving") : t("common.save")}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
