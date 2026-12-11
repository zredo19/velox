import { useCallback, useEffect, useRef, useState } from "react";
import { CaseSensitive, ChevronDown, ChevronUp, Regex, Search, X } from "lucide-react";
import type { Terminal } from "@xterm/xterm";
import { SearchAddon, type ISearchOptions } from "@xterm/addon-search";
import {
  buildSearchHighlightColors,
  cssColorToHex,
  getSearchCounterState,
  isValidSearchRegex,
  SEARCH_HIGHLIGHT_LIMIT,
  type SearchCounterState,
  type SearchHighlightColors,
} from "../lib/terminalSearch";
import { withoutSelectionCopy } from "../lib/terminalSelectionCopy";
import { isFindInTerminalShortcut } from "../lib/shortcuts";
import { useT } from "../i18n";
import type { ColorMode } from "../themes/types";

export interface TerminalSearchBarProps {
  term: Terminal;
  /** Colour mode of the pane's theme: light themes get softer highlights. */
  mode: ColorMode;
  /** Bumped each time the find shortcut is pressed again: refocus and select the field. */
  focusRequest: number;
  /** Hides the bar. `refocusTerminal` gives the keyboard back to the terminal. */
  onClose: (refocusTerminal: boolean) => void;
}

const addons = new WeakMap<Terminal, SearchAddon>();

/** One search addon per terminal, loaded the first time its search bar opens. */
function getSearchAddon(term: Terminal): SearchAddon {
  let addon = addons.get(term);
  if (addon) return addon;
  addon = new SearchAddon({ highlightLimit: SEARCH_HIGHLIGHT_LIMIT });
  // Every find selects its match through term.select(), including the addon's own re-search
  // after new output arrives. Selections are auto-copied in Velox, so keep these quiet.
  const findNext = addon.findNext.bind(addon);
  const findPrevious = addon.findPrevious.bind(addon);
  addon.findNext = (query, options) => withoutSelectionCopy(term, () => findNext(query, options));
  addon.findPrevious = (query, options) =>
    withoutSelectionCopy(term, () => findPrevious(query, options));
  term.loadAddon(addon);
  addons.set(term, addon);
  return addon;
}

/** Resolves a CSS colour expression (e.g. `var(--velox-accent)`) in the terminal's context. */
function resolveColor(host: HTMLElement, expression: string): string | null {
  const probe = document.createElement("span");
  probe.style.display = "none";
  probe.style.color = expression;
  host.appendChild(probe);
  const value = getComputedStyle(probe).color;
  probe.remove();
  return cssColorToHex(value);
}

function readHighlightColors(term: Terminal, mode: ColorMode): SearchHighlightColors {
  const host = term.element ?? document.body;
  const accent = resolveColor(host, "var(--velox-accent)") ?? "#4e8df5";
  const themeBg = term.options.theme?.background;
  // Scene themes draw the terminal transparent over the canvas colour.
  const transparentBg =
    !themeBg || themeBg === "transparent" || /^#[0-9a-f]{6}00$/i.test(themeBg);
  const background =
    (!transparentBg && cssColorToHex(themeBg)) ||
    resolveColor(host, "var(--velox-canvas)") ||
    (mode === "light" ? "#ffffff" : "#0b0d12");
  return buildSearchHighlightColors(accent, background, mode);
}

function counterLabel(state: SearchCounterState, t: ReturnType<typeof useT>): string {
  switch (state.kind) {
    case "empty":
      return "";
    case "none":
      return t("search.noResults");
    case "invalid":
      return t("search.invalidRegex");
    case "position":
      return `${state.current}/${state.total}`;
    case "count":
      return state.overLimit ? `${state.total}+` : `–/${state.total}`;
  }
}

const toggleClass = (on: boolean) =>
  `h-6 w-6 flex items-center justify-center rounded-md transition-colors cursor-pointer ${
    on
      ? "bg-[var(--velox-accent)]/20 text-[var(--velox-accent-soft)] ring-1 ring-[var(--velox-accent)]/45"
      : "text-[var(--velox-ink-muted)] hover:text-[var(--velox-ink)] hover:bg-[var(--velox-hover)]"
  }`;

const iconButtonClass =
  "h-6 w-6 flex items-center justify-center rounded-md text-[var(--velox-ink-soft)] hover:text-[var(--velox-ink)] hover:bg-[var(--velox-hover)] disabled:opacity-40 disabled:pointer-events-none transition-colors cursor-pointer";

export function TerminalSearchBar({ term, mode, focusRequest, onClose }: TerminalSearchBarProps) {
  const t = useT();
  const inputRef = useRef<HTMLInputElement | null>(null);
  // Like most editors: a short one-line selection becomes the initial search text.
  const [query, setQuery] = useState(() => {
    const selection = term.getSelection();
    return selection && selection.length <= 200 && !/[\r\n]/.test(selection) ? selection : "";
  });
  const [caseSensitive, setCaseSensitive] = useState(false);
  const [regex, setRegex] = useState(false);
  const [invalid, setInvalid] = useState(false);
  const [results, setResults] = useState<{ resultIndex: number; resultCount: number } | null>(
    null,
  );

  const addon = getSearchAddon(term);

  useEffect(() => {
    const sub = addon.onDidChangeResults((next) => setResults(next));
    return () => sub.dispose();
  }, [addon]);

  // Leaving the bar removes every highlight and the selected match.
  useEffect(
    () => () => {
      addon.clearDecorations();
      withoutSelectionCopy(term, () => term.clearSelection());
    },
    [addon, term],
  );

  useEffect(() => {
    const input = inputRef.current;
    if (!input) return;
    input.focus();
    input.select();
  }, [focusRequest]);

  const runSearch = useCallback(
    (direction: "next" | "previous", incremental: boolean) => {
      if (!query) {
        addon.clearDecorations();
        withoutSelectionCopy(term, () => term.clearSelection());
        setInvalid(false);
        setResults(null);
        return;
      }
      if (regex && !isValidSearchRegex(query)) {
        addon.clearDecorations();
        setInvalid(true);
        setResults(null);
        return;
      }
      setInvalid(false);
      const options: ISearchOptions = {
        caseSensitive,
        regex,
        incremental,
        decorations: readHighlightColors(term, mode),
      };
      if (direction === "next") addon.findNext(query, options);
      else addon.findPrevious(query, options);
    },
    [addon, term, mode, query, caseSensitive, regex],
  );

  // Search as you type; the incremental flag keeps the current match while it still fits.
  useEffect(() => {
    runSearch("next", true);
    // Only typing and the option toggles start a new search.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query, caseSensitive, regex]);

  const counter = getSearchCounterState(query, invalid, results);
  const label = counterLabel(counter, t);
  const canStep = counter.kind === "position" || counter.kind === "count";

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      onClose(true);
    } else if (e.key === "Enter" || e.key === "F3") {
      e.preventDefault();
      runSearch(e.shiftKey ? "previous" : "next", false);
    } else if (isFindInTerminalShortcut(e.nativeEvent)) {
      e.preventDefault();
      e.currentTarget.select();
    } else if (e.altKey && !e.ctrlKey && !e.shiftKey && e.key.toLowerCase() === "c") {
      e.preventDefault();
      setCaseSensitive((v) => !v);
    } else if (e.altKey && !e.ctrlKey && !e.shiftKey && e.key.toLowerCase() === "r") {
      e.preventDefault();
      setRegex((v) => !v);
    }
  };

  return (
    <div
      role="search"
      aria-label={t("search.aria")}
      className="absolute right-3 top-2.5 z-30 max-w-[calc(100%-24px)] h-8 pl-2.5 pr-1 flex items-center gap-1 rounded-lg bg-[var(--velox-elevated)]/95 border border-[var(--velox-border-strong)] shadow-[var(--velox-shadow-popover)] backdrop-blur-[6px] animate-velox-pop-in"
    >
      <Search className="w-3.5 h-3.5 shrink-0 text-[var(--velox-ink-muted)]" />
      <input
        ref={inputRef}
        type="text"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        onKeyDown={handleKeyDown}
        placeholder={t("search.placeholder")}
        aria-label={t("search.aria")}
        aria-invalid={invalid || undefined}
        spellCheck={false}
        autoComplete="off"
        className={`min-w-0 w-[168px] flex-1 bg-transparent text-[12.5px] font-mono outline-none placeholder:text-[var(--velox-ink-muted)] ${
          invalid ? "text-[var(--velox-danger-text)]" : "text-[var(--velox-ink)]"
        }`}
      />
      <span
        aria-live="polite"
        className={`shrink-0 min-w-[44px] text-right text-[11px] font-mono tabular-nums ${
          counter.kind === "none" || counter.kind === "invalid"
            ? "text-[var(--velox-danger-text)]"
            : "text-[var(--velox-ink-muted)]"
        }`}
      >
        {label}
      </span>
      <button
        type="button"
        onClick={() => setCaseSensitive((v) => !v)}
        aria-pressed={caseSensitive}
        aria-label={t("search.matchCase.aria")}
        title={t("search.matchCase.tooltip")}
        className={toggleClass(caseSensitive)}
      >
        <CaseSensitive className="w-3.5 h-3.5" />
      </button>
      <button
        type="button"
        onClick={() => setRegex((v) => !v)}
        aria-pressed={regex}
        aria-label={t("search.regex.aria")}
        title={t("search.regex.tooltip")}
        className={toggleClass(regex)}
      >
        <Regex className="w-3.5 h-3.5" />
      </button>
      <span aria-hidden="true" className="mx-0.5 h-4 w-px bg-[var(--velox-border-strong)]" />
      <button
        type="button"
        onClick={() => runSearch("previous", false)}
        disabled={!canStep}
        aria-label={t("search.prev.aria")}
        title={t("search.prev.tooltip")}
        className={iconButtonClass}
      >
        <ChevronUp className="w-3.5 h-3.5" />
      </button>
      <button
        type="button"
        onClick={() => runSearch("next", false)}
        disabled={!canStep}
        aria-label={t("search.next.aria")}
        title={t("search.next.tooltip")}
        className={iconButtonClass}
      >
        <ChevronDown className="w-3.5 h-3.5" />
      </button>
      <button
        type="button"
        onClick={() => onClose(true)}
        aria-label={t("search.close.aria")}
        title={t("search.close.tooltip")}
        className={iconButtonClass}
      >
        <X className="w-3.5 h-3.5" />
      </button>
    </div>
  );
}

export default TerminalSearchBar;
