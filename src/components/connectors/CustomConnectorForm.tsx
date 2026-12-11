import { useState } from "react";
import { ArrowLeft, Loader2, Plus, Trash2 } from "lucide-react";
import { t, useT } from "../../i18n";
import { veloxApi } from "../../lib/tauri";
import { errorText } from "../../lib/sharedMcp";
import { splitArgs } from "../../lib/connectors";
import type { CustomEnvVar } from "../../lib/connectorsTypes";
import { inputClass, primaryButton, secondaryButton } from "./styles";

/** "New custom connector": a command Velox runs, or a remote URL. Calls `onCreated(id)`. */
export function CustomConnectorForm({
  onClose,
  onCreated,
}: {
  onClose: () => void;
  onCreated: (id: string) => void;
}) {
  useT();
  const [mode, setMode] = useState<"command" | "url">("command");
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [command, setCommand] = useState("");
  const [args, setArgs] = useState("");
  const [url, setUrl] = useState("");
  const [env, setEnv] = useState<CustomEnvVar[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const ready = name.trim() !== "" && (mode === "url" ? url.trim() !== "" : command.trim() !== "");

  const create = async () => {
    setBusy(true);
    setError(null);
    try {
      const id = await veloxApi.addCustomConnector({
        name: name.trim(),
        description: description.trim(),
        url: mode === "url" ? url.trim() : null,
        command: mode === "command" ? command.trim() : null,
        args: mode === "command" ? splitArgs(args) : [],
        env: env.filter((v) => v.name.trim() !== "").map((v) => ({ ...v, name: v.name.trim() })),
      });
      onCreated(id);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  const label = "text-[12px] font-medium text-[var(--velox-ink-secondary)]";
  const hint = "text-[11px] text-[var(--velox-ink-faint)]";

  return (
    <div className="absolute inset-0 z-10 bg-[var(--velox-modal-bg)] flex flex-col animate-velox-fade-in">
      <header className="px-5 py-3.5 border-b border-[var(--velox-border-subtle)] flex items-start gap-3">
        <button
          type="button"
          onClick={onClose}
          aria-label={t("connectors.back")}
          className="mt-0.5 h-7 w-7 shrink-0 flex items-center justify-center rounded-md text-[var(--velox-ink-soft)] hover:text-[var(--velox-ink)] hover:bg-[var(--velox-hover)] transition-colors cursor-pointer"
        >
          <ArrowLeft className="w-4 h-4" />
        </button>
        <div className="min-w-0">
          <h3 className="text-[15px] font-medium text-[var(--velox-ink)]">{t("connectors.custom.title")}</h3>
          <p className="mt-0.5 text-[12px] text-[var(--velox-ink-muted)]">{t("connectors.custom.intro")}</p>
        </div>
      </header>

      <div className="flex-1 overflow-y-auto px-5 py-4 flex flex-col gap-4 max-w-[680px] w-full mx-auto">
        <div role="tablist" className="flex gap-1.5">
          {(["command", "url"] as const).map((m) => (
            <button
              key={m}
              type="button"
              role="tab"
              aria-selected={mode === m}
              onClick={() => setMode(m)}
              className={`h-7 px-3 rounded-full border text-[12px] cursor-pointer transition-colors ${
                mode === m
                  ? "border-[var(--velox-accent)] bg-[var(--velox-tint)] text-[var(--velox-ink)]"
                  : "border-[var(--velox-border-subtle)] text-[var(--velox-ink-muted)] hover:bg-[var(--velox-hover)]"
              }`}
            >
              {m === "command" ? t("connectors.custom.mode.command") : t("connectors.custom.mode.url")}
            </button>
          ))}
        </div>

        <div className="flex flex-col gap-1.5">
          <label htmlFor="custom-name" className={label}>{t("connectors.custom.name")}</label>
          <input id="custom-name" value={name} onChange={(e) => setName(e.target.value)} className={inputClass} maxLength={60} />
        </div>
        <div className="flex flex-col gap-1.5">
          <label htmlFor="custom-desc" className={label}>{t("connectors.custom.description")}</label>
          <input id="custom-desc" value={description} onChange={(e) => setDescription(e.target.value)} className={inputClass} />
        </div>

        {mode === "command" ? (
          <>
            <div className="flex flex-col gap-1.5">
              <label htmlFor="custom-cmd" className={label}>{t("connectors.custom.command")}</label>
              <input
                id="custom-cmd"
                value={command}
                onChange={(e) => setCommand(e.target.value)}
                placeholder="npx"
                spellCheck={false}
                className={`${inputClass} font-mono`}
              />
            </div>
            <div className="flex flex-col gap-1.5">
              <label htmlFor="custom-args" className={label}>{t("connectors.custom.args")}</label>
              <input
                id="custom-args"
                value={args}
                onChange={(e) => setArgs(e.target.value)}
                placeholder="-y @scope/mcp-server"
                spellCheck={false}
                className={`${inputClass} font-mono`}
              />
              <p className={hint}>{t("connectors.custom.argsHint")}</p>
            </div>
          </>
        ) : (
          <div className="flex flex-col gap-1.5">
            <label htmlFor="custom-url" className={label}>{t("connectors.custom.url")}</label>
            <input
              id="custom-url"
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              placeholder="https://mcp.example.com/mcp"
              spellCheck={false}
              className={`${inputClass} font-mono`}
            />
            <p className={hint}>{t("connectors.custom.urlHint")}</p>
          </div>
        )}

        <div className="flex flex-col gap-1.5">
          <span className={label}>{t("connectors.custom.env")}</span>
          <p className={hint}>{t("connectors.custom.envHint")}</p>
          {env.map((v, i) => (
            <div key={i} className="flex items-center gap-2">
              <input
                value={v.name}
                onChange={(e) =>
                  setEnv((list) => list.map((x, j) => (j === i ? { ...x, name: e.target.value.toUpperCase() } : x)))
                }
                placeholder={t("connectors.custom.envName")}
                spellCheck={false}
                className={`${inputClass} font-mono`}
              />
              <label className="text-[12px] text-[var(--velox-ink-muted)] inline-flex items-center gap-1.5 cursor-pointer shrink-0">
                <input
                  type="checkbox"
                  checked={v.secret}
                  onChange={(e) =>
                    setEnv((list) => list.map((x, j) => (j === i ? { ...x, secret: e.target.checked } : x)))
                  }
                  className="accent-[var(--velox-accent)]"
                />
                {t("connectors.custom.envSecret")}
              </label>
              <button
                type="button"
                onClick={() => setEnv((list) => list.filter((_, j) => j !== i))}
                aria-label={t("connectors.custom.envRemove")}
                title={t("connectors.custom.envRemove")}
                className="h-8 w-8 shrink-0 flex items-center justify-center rounded-md text-[var(--velox-ink-soft)] hover:text-[var(--velox-danger-text)] hover:bg-[var(--velox-hover)] cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" />
              </button>
            </div>
          ))}
          <div>
            <button type="button" onClick={() => setEnv((l) => [...l, { name: "", secret: true }])} className={secondaryButton}>
              <Plus className="w-3.5 h-3.5" />
              {t("connectors.custom.envAdd")}
            </button>
          </div>
        </div>

        {error && <p className="text-[12px] text-[var(--velox-danger-text)]">{error}</p>}
      </div>

      <footer className="px-5 py-3 border-t border-[var(--velox-border-subtle)] flex items-center justify-end gap-2">
        <button type="button" onClick={onClose} className={secondaryButton}>
          {t("connectors.custom.cancel")}
        </button>
        <button type="button" onClick={() => void create()} disabled={!ready || busy} className={primaryButton}>
          {busy && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
          {busy ? t("connectors.custom.creating") : t("connectors.custom.create")}
        </button>
      </footer>
    </div>
  );
}
