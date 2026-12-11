import { useMemo, useState } from "react";
import {
  AlertTriangle,
  ArrowLeft,
  BookOpen,
  Check,
  ExternalLink,
  FolderOpen,
  Globe,
  Info,
  Loader2,
  RotateCcw,
} from "lucide-react";
import { getLocale, t, useT } from "../../i18n";
import { veloxApi } from "../../lib/tauri";
import { errorText, formatMemory } from "../../lib/sharedMcp";
import {
  defaultTargets,
  downloadsPackage,
  localized,
  missingRequired,
  previewCommand,
  typedValues,
} from "../../lib/connectors";
import type {
  ConnectorInfo,
  ConnectorTarget,
  ConnectorsOverview,
} from "../../lib/connectorsTypes";
import { ConnectorTile } from "./ConnectorTile";

type Busy = null | "test" | "connect" | "disconnect";
type Notice = { tone: "ok" | "error" | "info"; lines: string[] };

export function targetLabel(target: ConnectorTarget): string {
  switch (target.kind) {
    case "claude":
      return target.profile
        ? t("connectors.dialog.target.claudeProfile", { profile: target.profile })
        : t("connectors.dialog.target.claude");
    case "antigravity":
      return t("connectors.dialog.target.antigravity");
    case "codex":
      return t("connectors.dialog.target.codex");
    case "openCode":
      return t("connectors.dialog.target.opencode");
  }
}

function connectedMessage(agents: number, tools: number | null): string {
  if (tools === null) {
    return agents === 1
      ? t("connectors.result.connectedOne")
      : t("connectors.result.connectedMany", { count: agents });
  }
  return agents === 1
    ? t("connectors.result.connectedToolsOne", { tools })
    : t("connectors.result.connectedToolsMany", { tools, count: agents });
}

const inputClass =
  "w-full h-8 px-2.5 rounded-lg border border-[var(--velox-border)] bg-[var(--velox-canvas)] text-[12.5px] text-[var(--velox-ink)] placeholder:text-[var(--velox-ink-faint)] outline-none focus:border-[var(--velox-accent)]";
const secondaryButton =
  "h-8 px-3 rounded-lg border border-[var(--velox-border)] text-[12px] text-[var(--velox-ink-secondary)] hover:text-[var(--velox-ink)] hover:bg-[var(--velox-hover)] transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed inline-flex items-center gap-1.5";
const primaryButton =
  "h-8 px-3.5 rounded-lg bg-[var(--velox-accent)] text-white text-[12px] font-medium hover:brightness-110 transition cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed inline-flex items-center gap-1.5";

export function ConnectorDialog({
  connector,
  targets,
  onClose,
  onOverview,
}: {
  connector: ConnectorInfo;
  targets: ConnectorTarget[];
  onClose: () => void;
  onOverview: (next: ConnectorsOverview) => void;
}) {
  useT();
  const locale = getLocale();
  const [values, setValues] = useState<Record<string, string>>(() => ({
    ...connector.fieldValues,
  }));
  const [chosen, setChosen] = useState<string[]>(() => defaultTargets(connector, targets));
  const [busy, setBusy] = useState<Busy>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [removeSecrets, setRemoveSecrets] = useState(true);

  const connected = connector.state !== "off";
  const missing = missingRequired(connector, values);
  const command = useMemo(() => previewCommand(connector, values), [connector, values]);
  const labelOf = (key: string) =>
    localized(connector.fields.find((f) => f.key === key)?.label ?? { en: key, es: key }, locale);

  const setValue = (key: string, value: string) => setValues((v) => ({ ...v, [key]: value }));
  const toggleTarget = (id: string) =>
    setChosen((c) => (c.includes(id) ? c.filter((x) => x !== id) : [...c, id]));

  const run = async (kind: Busy, fn: () => Promise<void>) => {
    setBusy(kind);
    setNotice(null);
    try {
      await fn();
    } catch (err) {
      const message = errorText(err);
      setNotice({
        tone: "error",
        lines: [kind === "test" ? t("connectors.dialog.testFail", { error: message }) : message],
      });
    } finally {
      setBusy(null);
    }
  };

  const testNow = () =>
    run("test", async () => {
      const typed = typedValues(values);
      // A connected connector with nothing new typed is tested through the gateway.
      const viaGateway =
        connected &&
        connector.fields.every((f) =>
          f.kind === "secret"
            ? !typed[f.key]
            : (typed[f.key] ?? "") === (connector.fieldValues[f.key] ?? ""),
        );
      const result = await veloxApi.testConnector(connector.id, viaGateway ? null : typed);
      setNotice({ tone: "ok", lines: [t("connectors.dialog.testOk", { count: result.toolCount })] });
    });

  const connect = () =>
    run("connect", async () => {
      const result = await veloxApi.enableConnector(connector.id, typedValues(values), chosen);
      onOverview(result.overview);
      const failed = result.outcome.targets.filter((r) => !r.ok);
      const okCount = result.outcome.targets.length - failed.length;
      let tools: number | null = null;
      // OAuth servers would open the browser now: their first sign-in happens on first use.
      if (connector.auth !== "oauth") {
        try {
          tools = (await veloxApi.testConnector(connector.id, null)).toolCount;
        } catch (err) {
          failed.push({ target: connector.name, ok: false, error: errorText(err) });
        }
      }
      setValues((v) =>
        Object.fromEntries(
          Object.entries(v).filter(([k]) => connector.fields.find((f) => f.key === k)?.kind !== "secret"),
        ),
      );
      setNotice({
        tone: failed.length > 0 ? "error" : "ok",
        lines: [
          connectedMessage(okCount, tools),
          ...failed.map((f) =>
            t("connectors.result.targetFailed", {
              target: targets.find((x) => x.id === f.target)
                ? targetLabel(targets.find((x) => x.id === f.target)!)
                : f.target,
              error: f.error ?? "",
            }),
          ),
        ],
      });
    });

  const disconnect = () =>
    run("disconnect", async () => {
      const result = await veloxApi.disableConnector(connector.id, removeSecrets);
      onOverview(result.overview);
      setNotice({
        tone: result.outcome.skipped.length > 0 ? "error" : "info",
        lines: [
          t("connectors.result.disconnected"),
          ...(result.outcome.skipped.length > 0
            ? [t("connectors.result.skipped", { paths: result.outcome.skipped.join(", ") })]
            : []),
        ],
      });
    });

  const pickFolder = async (key: string) => {
    const picked = await veloxApi.pickDirectory(values[key] || undefined);
    if (picked) setValue(key, picked);
  };

  const canConnect = busy === null && missing.length === 0 && chosen.length > 0;

  return (
    <div className="absolute inset-0 z-10 bg-[var(--velox-modal-bg)] flex flex-col animate-velox-fade-in">
      <header className="px-5 py-3.5 border-b border-[var(--velox-border-subtle)] flex items-start gap-3">
        <button
          type="button"
          onClick={onClose}
          aria-label={t("connectors.close")}
          className="mt-1.5 h-7 w-7 shrink-0 flex items-center justify-center rounded-md text-[var(--velox-ink-soft)] hover:text-[var(--velox-ink)] hover:bg-[var(--velox-hover)] transition-colors cursor-pointer"
        >
          <ArrowLeft className="w-4 h-4" />
        </button>
        <ConnectorTile icon={connector.icon} size={40} />
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <h3 className="text-[15px] font-medium text-[var(--velox-ink)]">{connector.name}</h3>
            {connector.runtime.running && (
              <span className="text-[11px] text-[var(--velox-success-text)]">
                {t("connectors.dialog.running", { mb: formatMemory(connector.runtime.memoryMb) })}
              </span>
            )}
          </div>
          <p className="mt-0.5 text-[12px] text-[var(--velox-ink-muted)]">
            {localized(connector.description, locale)}
          </p>
        </div>
        {connector.docsUrl && (
          <button
            type="button"
            onClick={() => void veloxApi.openConnectorLink(connector.id, "docs")}
            className={secondaryButton}
            title={connector.docsUrl}
          >
            <BookOpen className="w-3.5 h-3.5" />
            {t("connectors.dialog.docs")}
          </button>
        )}
      </header>

      <div className="flex-1 overflow-y-auto px-5 py-4 flex flex-col gap-4 max-w-[680px] w-full mx-auto">
        {connector.state === "error" && connector.error && (
          <p className="flex gap-2 text-[12px] rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-[var(--velox-danger-text)]">
            <AlertTriangle className="w-4 h-4 shrink-0 mt-px" />
            {connector.error}
          </p>
        )}

        {connector.auth === "oauth" && (
          <p className="flex gap-2 text-[12px] rounded-lg border border-sky-500/28 bg-sky-500/10 px-3 py-2 text-[var(--velox-ink-secondary)]">
            <Globe className="w-4 h-4 shrink-0 mt-px text-[var(--velox-info-text)]" />
            {t("connectors.dialog.oauthNote", { name: connector.name })}
          </p>
        )}

        {connector.fields.map((field) => {
          const stored = field.kind === "secret" && connector.storedSecrets.includes(field.key);
          return (
            <div key={field.key} className="flex flex-col gap-1.5">
              <div className="flex items-center justify-between gap-2">
                <label
                  htmlFor={`connector-field-${field.key}`}
                  className="text-[12px] font-medium text-[var(--velox-ink-secondary)]"
                >
                  {localized(field.label, locale)}
                </label>
                {field.helpUrl && (
                  <button
                    type="button"
                    onClick={() => void veloxApi.openConnectorLink(connector.id, field.key)}
                    className="text-[11.5px] text-[var(--velox-accent-soft)] hover:underline inline-flex items-center gap-1 cursor-pointer"
                    title={field.helpUrl}
                  >
                    {t("connectors.dialog.whereToGet")}
                    <ExternalLink className="w-3 h-3" />
                  </button>
                )}
              </div>
              <div className="flex gap-2">
                <input
                  id={`connector-field-${field.key}`}
                  type={field.kind === "secret" ? "password" : "text"}
                  autoComplete="off"
                  spellCheck={false}
                  value={values[field.key] ?? ""}
                  onChange={(e) => setValue(field.key, e.target.value)}
                  placeholder={stored ? "••••••••" : field.placeholder}
                  className={inputClass}
                />
                {field.kind === "folder" && (
                  <button type="button" onClick={() => void pickFolder(field.key)} className={secondaryButton}>
                    <FolderOpen className="w-3.5 h-3.5" />
                    {t("connectors.dialog.chooseFolder")}
                  </button>
                )}
              </div>
              {field.kind === "secret" && (
                <p className="text-[11px] text-[var(--velox-ink-faint)]">
                  {stored ? t("connectors.dialog.secretStored") : t("connectors.dialog.secretHint")}
                </p>
              )}
            </div>
          );
        })}

        <fieldset className="flex flex-col gap-1.5">
          <legend className="mb-1.5 text-[12px] font-medium text-[var(--velox-ink-secondary)]">
            {t("connectors.dialog.targets")}
          </legend>
          {targets.length === 0 && (
            <p className="text-[12px] text-[var(--velox-ink-muted)]">{t("connectors.noAgents")}</p>
          )}
          <div className="flex flex-wrap gap-2">
            {targets.map((target) => {
              const on = chosen.includes(target.id);
              return (
                <label
                  key={target.id}
                  title={target.paths.join("\n")}
                  className={`h-8 px-2.5 rounded-lg border text-[12px] inline-flex items-center gap-2 cursor-pointer transition-colors ${
                    on
                      ? "border-[var(--velox-accent)] bg-[var(--velox-tint)] text-[var(--velox-ink)]"
                      : "border-[var(--velox-border)] text-[var(--velox-ink-muted)] hover:bg-[var(--velox-hover)]"
                  }`}
                >
                  <input
                    type="checkbox"
                    checked={on}
                    onChange={() => toggleTarget(target.id)}
                    className="accent-[var(--velox-accent)]"
                  />
                  {targetLabel(target)}
                </label>
              );
            })}
          </div>
        </fieldset>

        <div className="flex flex-col gap-1.5">
          <span className="text-[12px] font-medium text-[var(--velox-ink-secondary)]">
            {t("connectors.dialog.command")}
          </span>
          <code className="block px-3 py-2 rounded-lg bg-[var(--velox-canvas)] border border-[var(--velox-border-subtle)] text-[11.5px] font-mono text-[var(--velox-ink)] break-all select-text">
            {command}
          </code>
          {downloadsPackage(connector) && (
            <p className="text-[11px] text-[var(--velox-ink-faint)]">
              {t("connectors.dialog.commandDownloads")}
            </p>
          )}
          <p className="text-[11px] text-[var(--velox-ink-faint)]">
            {t("connectors.dialog.gatewayUrl")}: <span className="font-mono">{connector.url}</span>
          </p>
        </div>

        <p className="flex gap-2 text-[11.5px] text-[var(--velox-ink-muted)]">
          <RotateCcw className="w-3.5 h-3.5 shrink-0 mt-px" />
          {t("connectors.dialog.restartNote")}
        </p>

        {notice && (
          <div
            role="status"
            className={`flex gap-2 text-[12px] rounded-lg border px-3 py-2 ${
              notice.tone === "ok"
                ? "border-emerald-500/30 bg-emerald-500/10 text-[var(--velox-success-text)]"
                : notice.tone === "error"
                  ? "border-rose-500/30 bg-rose-500/10 text-[var(--velox-danger-text)]"
                  : "border-[var(--velox-border)] bg-[var(--velox-elevated)] text-[var(--velox-ink-secondary)]"
            }`}
          >
            {notice.tone === "ok" ? (
              <Check className="w-4 h-4 shrink-0 mt-px" />
            ) : notice.tone === "error" ? (
              <AlertTriangle className="w-4 h-4 shrink-0 mt-px" />
            ) : (
              <Info className="w-4 h-4 shrink-0 mt-px" />
            )}
            <div className="flex flex-col gap-0.5 min-w-0 break-words">
              {notice.lines.map((line, i) => (
                <span key={i}>{line}</span>
              ))}
            </div>
          </div>
        )}
      </div>

      <footer className="px-5 py-3 border-t border-[var(--velox-border-subtle)] flex items-center gap-2 flex-wrap">
        {connected && (
          <>
            <button
              type="button"
              onClick={() => void disconnect()}
              disabled={busy !== null}
              className={`${secondaryButton} hover:text-[var(--velox-danger-text)]`}
            >
              {busy === "disconnect" && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
              {busy === "disconnect" ? t("connectors.dialog.disconnecting") : t("connectors.dialog.disconnect")}
            </button>
            {connector.storedSecrets.length > 0 && (
              <label className="text-[11.5px] text-[var(--velox-ink-muted)] inline-flex items-center gap-1.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={removeSecrets}
                  onChange={(e) => setRemoveSecrets(e.target.checked)}
                  className="accent-[var(--velox-accent)]"
                />
                {t("connectors.dialog.removeSecrets")}
              </label>
            )}
          </>
        )}
        <div className="flex-1" />
        {missing.length > 0 && (
          <span className="text-[11.5px] text-[var(--velox-ink-faint)]">
            {t("connectors.dialog.missing", { fields: missing.map(labelOf).join(", ") })}
          </span>
        )}
        {missing.length === 0 && chosen.length === 0 && (
          <span className="text-[11.5px] text-[var(--velox-ink-faint)]">{t("connectors.dialog.noTargets")}</span>
        )}
        <button
          type="button"
          onClick={() => void testNow()}
          disabled={busy !== null || missing.length > 0}
          className={secondaryButton}
        >
          {busy === "test" && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
          {busy === "test" ? t("connectors.dialog.testing") : t("connectors.dialog.test")}
        </button>
        <button type="button" onClick={() => void connect()} disabled={!canConnect} className={primaryButton}>
          {busy === "connect" && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
          {busy === "connect"
            ? t("connectors.dialog.connecting")
            : connected
              ? t("connectors.dialog.update")
              : t("connectors.dialog.connect")}
        </button>
      </footer>
    </div>
  );
}
