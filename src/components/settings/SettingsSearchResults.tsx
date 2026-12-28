// == Lane S == Search results panel rendered in SettingsModal while a query is active.
import { ArrowRight, Search } from "lucide-react";
import { useT } from "../../i18n";
import type { SettingSearchMatch } from "../../lib/settingsSearch";
import { Badge } from "../ui";

export interface SettingsSearchResultsProps {
  query: string;
  matches: readonly SettingSearchMatch[];
  selectedIndex: number;
  onHoverIndex: (index: number) => void;
  onSelect: (match: SettingSearchMatch) => void;
  onClear: () => void;
}

export function SettingsSearchResults({
  query,
  matches,
  selectedIndex,
  onHoverIndex,
  onSelect,
  onClear,
}: SettingsSearchResultsProps) {
  const t = useT();

  if (matches.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center text-center py-14 px-6">
        <span className="h-10 w-10 rounded-[var(--velox-radius-md)] border border-[var(--velox-border)] bg-[var(--velox-canvas)] flex items-center justify-center text-[var(--velox-ink-muted)] mb-3">
          <Search className="w-4 h-4" />
        </span>
        <p className="text-[length:var(--velox-text-md)] font-medium text-[var(--velox-ink)]">
          {t("settings.search.emptyTitle", { query })}
        </p>
        <p className="mt-1 text-[length:var(--velox-text-xs)] text-[var(--velox-ink-soft)] max-w-[340px]">
          {t("settings.search.emptyHint")}
        </p>
        <button
          type="button"
          onClick={onClear}
          className="mt-4 h-8 px-3 rounded-[var(--velox-radius-md)] velox-settings-btn border text-[length:var(--velox-text-xs)] font-medium text-[var(--velox-ink)] transition-colors duration-[var(--velox-dur-fast)] cursor-pointer"
        >
          {t("settings.search.clear")}
        </button>
      </div>
    );
  }

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-2 pb-2.5 border-b border-[var(--velox-border-subtle)]">
        <div className="flex items-center gap-2 min-w-0">
          <h3 className="text-[length:var(--velox-text-md)] font-semibold text-[var(--velox-ink)] truncate">
            {t("settings.search.resultsHeading", { count: matches.length, query })}
          </h3>
        </div>
        <span className="shrink-0 text-[length:var(--velox-text-xs)] text-[var(--velox-ink-muted)]">
          {t("settings.search.kbdHint")}
        </span>
      </div>

      <ul role="listbox" aria-label={t("settings.search.aria")} className="space-y-1.5">
        {matches.map((m, idx) => {
          const active = idx === selectedIndex;
          return (
            <li key={m.entry.id} role="option" aria-selected={active}>
              <button
                type="button"
                onMouseEnter={() => onHoverIndex(idx)}
                onClick={() => onSelect(m)}
                className={`w-full text-left px-3.5 py-2.5 rounded-[var(--velox-radius-md)] border flex items-center justify-between gap-3 transition-colors duration-[var(--velox-dur-fast)] cursor-pointer ${
                  active
                    ? "bg-[var(--velox-active)] border-[var(--velox-accent)]/45"
                    : "bg-[var(--velox-canvas)]/75 border-[var(--velox-border-subtle)] hover:bg-[var(--velox-hover)]"
                }`}
              >
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <span className="text-[length:var(--velox-text-md)] font-medium text-[var(--velox-ink)] truncate">
                      {m.title}
                    </span>
                    <Badge tone={active ? "accent" : "neutral"}>{m.sectionLabel}</Badge>
                  </div>
                  {m.description && (
                    <p className="mt-0.5 text-[length:var(--velox-text-xs)] text-[var(--velox-ink-soft)] truncate">
                      {m.description}
                    </p>
                  )}
                </div>
                <ArrowRight
                  className={`w-3.5 h-3.5 shrink-0 transition-transform ${
                    active
                      ? "text-[var(--velox-accent-soft)] translate-x-0.5"
                      : "text-[var(--velox-ink-muted)]"
                  }`}
                />
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
