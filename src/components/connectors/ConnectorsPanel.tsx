import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Download, Plug, Plus, Search, X } from "lucide-react";
import { getLocale, t, useT, type MessageKey } from "../../i18n";
import { veloxApi } from "../../lib/tauri";
import { errorText, formatMemory } from "../../lib/sharedMcp";
import { useBackdropClose } from "../../lib/useBackdropClose";
import {
  categoryChips,
  connectedCount,
  filterConnectors,
  inCategory,
  localized,
} from "../../lib/connectors";
import type { ConnectorInfo, ConnectorsOverview } from "../../lib/connectorsTypes";
import { ConnectorTile } from "./ConnectorTile";
import { ConnectorDialog } from "./ConnectorDialog";
import { CustomConnectorForm } from "./CustomConnectorForm";
import { ImportFromClaude } from "./ImportFromClaude";
import { secondaryButton } from "./styles";

export function categoryLabel(category: string): string {
  const key = `connectors.category.${category}` as MessageKey;
  const label = t(key);
  return label === key ? category : label;
}

function StateBadge({ connector }: { connector: ConnectorInfo }) {
  const style =
    connector.state === "on"
      ? "bg-emerald-500/15 text-[var(--velox-success-text)] border-emerald-500/28"
      : connector.state === "error"
        ? "bg-rose-500/15 text-[var(--velox-danger-text)] border-rose-500/28"
        : "bg-transparent text-[var(--velox-ink-faint)] border-[var(--velox-border-subtle)]";
  return (
    <span className={`text-[10.5px] px-1.5 py-[1px] rounded-full border whitespace-nowrap ${style}`}>
      {t(`connectors.state.${connector.state}` as MessageKey)}
    </span>
  );
}

function ConnectorCard({
  connector,
  onOpen,
}: {
  connector: ConnectorInfo;
  onOpen: (id: string) => void;
}) {
  const locale = getLocale();
  const agents = connector.installedIn.length;
  const footer =
    connector.state === "off"
      ? t(`connectors.auth.${connector.auth}` as MessageKey)
      : [
          agents === 1
            ? t("connectors.card.agentsOne")
            : t("connectors.card.agentsMany", { count: agents }),
          connector.runtime.running
            ? t("connectors.card.running", { mb: formatMemory(connector.runtime.memoryMb) })
            : t("connectors.card.asleep"),
        ].join(" · ");
  return (
    <button
      type="button"
      onClick={() => onOpen(connector.id)}
      className="group text-left rounded-xl border border-[var(--velox-border-subtle)] bg-[var(--velox-elevated)] hover:border-[var(--velox-border-strong)] hover:bg-[var(--velox-hover)] transition-colors p-3 flex flex-col gap-2 cursor-pointer outline-none focus-visible:ring-2 focus-visible:ring-[var(--velox-accent)]"
    >
      <div className="flex items-start gap-2.5">
        <ConnectorTile connector={connector} />
        <div className="min-w-0 flex-1">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[13px] font-medium text-[var(--velox-ink)] truncate">
              {connector.name}
            </span>
            <StateBadge connector={connector} />
          </div>
          <p className="mt-0.5 text-[11.5px] leading-snug text-[var(--velox-ink-muted)] line-clamp-2">
            {localized(connector.description, locale)}
          </p>
        </div>
      </div>
      <div className="flex items-center gap-1.5 text-[10.5px] text-[var(--velox-ink-faint)] min-w-0">
        <span className="uppercase tracking-wide shrink-0">{categoryLabel(connector.category)}</span>
        <span aria-hidden="true">·</span>
        <span className="truncate">{footer}</span>
      </div>
    </button>
  );
}

export function ConnectorsPanel({ onClose }: { onClose: () => void }) {
  useT();
  const [overview, setOverview] = useState<ConnectorsOverview | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [chip, setChip] = useState("all");
  const [view, setView] = useState<"grid" | "custom" | "import">("grid");
  const searchRef = useRef<HTMLInputElement | null>(null);
  const backdropClose = useBackdropClose(onClose);

  const refresh = useCallback(async () => {
    try {
      setOverview(await veloxApi.listConnectors());
      setLoadError(null);
    } catch (err) {
      setLoadError(errorText(err));
    }
  }, []);

  useEffect(() => {
    void refresh();
    requestAnimationFrame(() => searchRef.current?.focus());
  }, [refresh]);

  // Escape closes the dialog first, then the panel.
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      if (selectedId) setSelectedId(null);
      else if (view !== "grid") setView("grid");
      else onClose();
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [selectedId, view, onClose]);

  // A new custom/imported connector opens straight in its connect dialog.
  const openNew = useCallback(
    async (id: string) => {
      await refresh();
      setView("grid");
      setChip("all");
      setSelectedId(id);
    },
    [refresh],
  );

  const chips = useMemo(() => (overview ? categoryChips(overview.connectors) : []), [overview]);
  const shown = useMemo(() => {
    if (!overview) return [];
    return inCategory(filterConnectors(overview.connectors, query, categoryLabel), chip);
  }, [overview, query, chip]);

  const selected = overview?.connectors.find((c) => c.id === selectedId) ?? null;
  const connected = overview ? connectedCount(overview.connectors) : 0;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-[var(--velox-backdrop-soft)] backdrop-blur-[4px] animate-velox-fade-in"
      {...backdropClose}
    >
      <section
        role="dialog"
        aria-modal="true"
        aria-label={t("connectors.title")}
        className="relative w-[880px] max-w-[96vw] h-[82vh] max-h-[760px] rounded-2xl bg-[var(--velox-modal-bg)] border border-[var(--velox-border-strong)] shadow-[var(--velox-shadow-modal)] flex flex-col overflow-hidden"
      >
        <header className="px-5 pt-4 pb-3 border-b border-[var(--velox-border-subtle)] flex flex-col gap-3">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <Plug className="w-4 h-4 text-[var(--velox-accent-soft)]" />
                <h2 className="text-[15px] font-medium text-[var(--velox-ink)]">
                  {t("connectors.title")}
                </h2>
                {connected > 0 && (
                  <span className="text-[11px] text-[var(--velox-ink-faint)]">
                    · {t("connectors.connectedCount", { count: connected })}
                  </span>
                )}
              </div>
              <p className="mt-1 text-[12px] text-[var(--velox-ink-muted)]">
                {t("connectors.subtitle")}
              </p>
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              <button type="button" onClick={() => setView("import")} className={secondaryButton}>
                <Download className="w-3.5 h-3.5" />
                {t("connectors.import.button")}
              </button>
              <button type="button" onClick={() => setView("custom")} className={secondaryButton}>
                <Plus className="w-3.5 h-3.5" />
                {t("connectors.custom.add")}
              </button>
            <button
              type="button"
              onClick={onClose}
              aria-label={t("connectors.close")}
              title={t("connectors.close")}
              className="h-7 w-7 flex items-center justify-center rounded-md text-[var(--velox-ink-soft)] hover:text-[var(--velox-ink)] hover:bg-[var(--velox-hover)] transition-colors cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
            </div>
          </div>
          <label className="flex items-center gap-2 h-8 px-2.5 rounded-lg border border-[var(--velox-border)] bg-[var(--velox-canvas)] focus-within:border-[var(--velox-accent)]">
            <Search className="w-3.5 h-3.5 text-[var(--velox-ink-faint)]" />
            <input
              ref={searchRef}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={t("connectors.search")}
              className="flex-1 bg-transparent outline-none text-[12.5px] text-[var(--velox-ink)] placeholder:text-[var(--velox-ink-faint)]"
            />
          </label>
          {chips.length > 2 && (
            <div role="tablist" className="flex flex-wrap gap-1.5">
              {chips.map((c) => {
                const active = c === chip;
                return (
                  <button
                    key={c}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    onClick={() => setChip(c)}
                    className={`h-6 px-2.5 rounded-full border text-[11.5px] transition-colors cursor-pointer ${
                      active
                        ? "border-[var(--velox-accent)] bg-[var(--velox-tint)] text-[var(--velox-ink)]"
                        : "border-[var(--velox-border-subtle)] text-[var(--velox-ink-muted)] hover:text-[var(--velox-ink)] hover:bg-[var(--velox-hover)]"
                    }`}
                  >
                    {c === "all" ? t("connectors.category.all") : categoryLabel(c)}
                  </button>
                );
              })}
            </div>
          )}
        </header>

        <div className="flex-1 overflow-y-auto px-5 py-4">
          {loadError && (
            <p className="text-[12px] text-[var(--velox-danger-text)]">
              {t("connectors.loadError", { error: loadError })}
            </p>
          )}
          {!overview && !loadError && (
            <p className="text-[12px] text-[var(--velox-ink-muted)]">{t("connectors.loading")}</p>
          )}
          {overview && overview.targets.length === 0 && (
            <p className="mb-4 text-[12px] rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-[var(--velox-ink-secondary)]">
              {t("connectors.noAgents")}
            </p>
          )}
          {overview && shown.length === 0 && (
            <p className="text-[12px] text-[var(--velox-ink-muted)]">
              {t("connectors.empty", { query })}
            </p>
          )}
          <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-2.5">
            {shown.map((c) => (
              <ConnectorCard key={c.id} connector={c} onOpen={setSelectedId} />
            ))}
          </div>
        </div>

        {view === "custom" && !selected && (
          <CustomConnectorForm onClose={() => setView("grid")} onCreated={(id) => void openNew(id)} />
        )}
        {view === "import" && !selected && (
          <ImportFromClaude onClose={() => setView("grid")} onImported={(id) => void openNew(id)} />
        )}
        {selected && overview && (
          <ConnectorDialog
            connector={selected}
            targets={overview.targets}
            onClose={() => setSelectedId(null)}
            onOverview={setOverview}
            onRemoved={() => setSelectedId(null)}
          />
        )}
      </section>
    </div>
  );
}
