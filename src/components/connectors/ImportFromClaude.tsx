import { useEffect, useState } from "react";
import { ArrowLeft, Check, Download, Loader2 } from "lucide-react";
import { t, useT } from "../../i18n";
import { veloxApi } from "../../lib/tauri";
import { errorText } from "../../lib/sharedMcp";
import type { ImportCandidate } from "../../lib/connectorsTypes";
import { secondaryButton } from "./styles";

/** Lists the MCP servers in Claude Code configs and imports one as a custom connector. */
export function ImportFromClaude({
  onClose,
  onImported,
}: {
  onClose: () => void;
  onImported: (id: string) => void;
}) {
  useT();
  const [candidates, setCandidates] = useState<ImportCandidate[] | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    veloxApi
      .listImportCandidates()
      .then(setCandidates)
      .catch((err) => setError(errorText(err)));
  }, []);

  const importOne = async (c: ImportCandidate) => {
    const key = `${c.configPath}::${c.name}`;
    setBusyKey(key);
    setError(null);
    try {
      onImported(await veloxApi.importClaudeMcp(c.configPath, c.name));
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusyKey(null);
    }
  };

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
          <h3 className="text-[15px] font-medium text-[var(--velox-ink)]">{t("connectors.import.title")}</h3>
          <p className="mt-0.5 text-[12px] text-[var(--velox-ink-muted)]">{t("connectors.import.intro")}</p>
        </div>
      </header>

      <div className="flex-1 overflow-y-auto px-5 py-4 max-w-[720px] w-full mx-auto flex flex-col gap-2">
        {error && <p className="text-[12px] text-[var(--velox-danger-text)]">{error}</p>}
        {!candidates && !error && (
          <p className="text-[12px] text-[var(--velox-ink-muted)]">{t("connectors.import.loading")}</p>
        )}
        {candidates?.length === 0 && (
          <p className="text-[12px] text-[var(--velox-ink-muted)]">{t("connectors.import.none")}</p>
        )}
        {candidates?.map((c) => {
          const key = `${c.configPath}::${c.name}`;
          return (
            <div
              key={key}
              className="rounded-xl border border-[var(--velox-border-subtle)] bg-[var(--velox-elevated)] px-3 py-2.5 flex items-center gap-3"
            >
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2">
                  <span className="text-[13px] font-medium text-[var(--velox-ink)]">{c.name}</span>
                  <span className="text-[10.5px] text-[var(--velox-ink-faint)]">
                    {c.profile
                      ? t("connectors.import.profile", { profile: c.profile })
                      : t("connectors.import.profileDefault")}
                  </span>
                </div>
                <code className="block mt-0.5 text-[11px] font-mono text-[var(--velox-ink-muted)] truncate" title={c.summary}>
                  {c.summary}
                </code>
                {c.envNames.length > 0 && (
                  <span className="text-[10.5px] text-[var(--velox-ink-faint)]">
                    {c.envNames.length === 1
                      ? t("connectors.import.envOne", { names: c.envNames.join(", ") })
                      : t("connectors.import.envMany", { count: c.envNames.length, names: c.envNames.join(", ") })}
                  </span>
                )}
              </div>
              {c.alreadyImported ? (
                <span className="text-[11.5px] text-[var(--velox-success-text)] inline-flex items-center gap-1">
                  <Check className="w-3.5 h-3.5" />
                  {t("connectors.import.imported")}
                </span>
              ) : (
                <button
                  type="button"
                  onClick={() => void importOne(c)}
                  disabled={busyKey !== null}
                  className={secondaryButton}
                >
                  {busyKey === key ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Download className="w-3.5 h-3.5" />}
                  {busyKey === key ? t("connectors.import.importing") : t("connectors.import.action")}
                </button>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
