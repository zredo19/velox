import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { Terminal, type ITheme } from "@xterm/xterm";
import { SearchAddon } from "@xterm/addon-search";
import { Unicode11Addon } from "@xterm/addon-unicode11";
import { WebLinksAddon } from "@xterm/addon-web-links";
import {
  ArrowDown,
  ArrowLeft,
  ChevronDown,
  ChevronUp,
  Copy,
  Maximize2,
  Moon,
  Search,
  Send,
  Sun,
  X,
} from "lucide-react";
import { AgentIcon } from "../../components/icons/AgentIcons.tsx";
import { takeUnwritten, type StreamCursor } from "../../lib/ptyFrame.ts";
import type { ConnectionSnapshot, MobileConnection } from "../connection.ts";
import {
  checkPromptSize,
  clampZoom,
  computeFitScale,
  getOrderedQuickKeys,
} from "../helpers.ts";
import { useMobileT } from "../i18n.ts";
import {
  concatBytes,
  decodeBase64ToBytes,
  type MobileSession,
  type OutputMessage,
} from "../protocol.ts";
import { SessionStatusBadge } from "./StatusPill.tsx";

export interface SessionViewProps {
  session: MobileSession;
  conn: MobileConnection;
  connSnap: ConnectionSnapshot;
  onBack: () => void;
}

interface XtermRenderDimensions {
  _core?: {
    _renderService?: {
      dimensions?: {
        css?: {
          canvas?: { width: number; height: number };
          cell?: { width: number; height: number };
        };
      };
    };
  };
}

const TERM_FONT_FAMILY = '"Cascadia Mono", "JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
const TERM_FONT_SIZE = 14;
const TERM_PAD_X = 20;
const TERM_PAD_Y = 16;

const MOBILE_XTERM_THEME: ITheme = {
  background: "#0B0D12",
  foreground: "#E6EAF2",
  cursor: "#9CC2FF",
  cursorAccent: "#0B0D12",
  selectionBackground: "rgba(78, 141, 245, 0.32)",
  black: "#181C26",
  red: "#F43F5E",
  green: "#10B981",
  yellow: "#F59E0B",
  blue: "#4E8DF5",
  magenta: "#C084FC",
  cyan: "#22D3EE",
  white: "#D6DCE8",
  brightBlack: "#5A657D",
  brightRed: "#FB7185",
  brightGreen: "#34D399",
  brightYellow: "#FBBF24",
  brightBlue: "#7CB4FF",
  brightMagenta: "#D8B4FE",
  brightCyan: "#67E8F9",
  brightWhite: "#F8FAFC",
};

function measureTerminalPixels(
  term: Terminal,
  cols: number,
  rows: number,
): { w: number; h: number; screenW: number; screenH: number } {
  const css = (term as unknown as XtermRenderDimensions)._core?._renderService?.dimensions?.css;
  const rawCanvasW = css?.canvas?.width ?? 0;
  const rawCanvasH = css?.canvas?.height ?? 0;
  const cellW = css?.cell?.width ?? 0;
  const cellH = css?.cell?.height ?? 0;

  const screenW =
    rawCanvasW > 0
      ? Math.ceil(rawCanvasW)
      : cellW > 0
        ? Math.ceil(cellW * cols)
        : Math.ceil(cols * TERM_FONT_SIZE * 0.62);
  const screenH =
    rawCanvasH > 0
      ? Math.ceil(rawCanvasH)
      : cellH > 0
        ? Math.ceil(cellH * rows)
        : Math.ceil(rows * TERM_FONT_SIZE * 1.24);

  return {
    screenW: Math.max(1, screenW),
    screenH: Math.max(1, screenH),
    w: Math.max(1, screenW + TERM_PAD_X),
    h: Math.max(1, screenH + TERM_PAD_Y),
  };
}

function touchDistance(t1: React.Touch, t2: React.Touch): number {
  const dx = t1.clientX - t2.clientX;
  const dy = t1.clientY - t2.clientY;
  return Math.hypot(dx, dy);
}

function extractTerminalText(term: Terminal): { text: string; lines: number } {
  const selection = term.getSelection();
  if (selection && selection.trim()) {
    return { text: selection, lines: selection.split(/\r?\n/).length };
  }
  const buf = term.buffer.active;
  const start = Math.max(0, buf.viewportY);
  const end = Math.min(buf.length - 1, start + term.rows - 1);
  const out: string[] = [];
  for (let y = start; y <= end; y++) {
    const line = buf.getLine(y)?.translateToString(true) ?? "";
    out.push(line);
  }
  while (out.length > 0 && out[out.length - 1] === "") {
    out.pop();
  }
  return { text: out.join("\n"), lines: out.length };
}

async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fallback below
  }
  try {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.focus();
    ta.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}

export const SessionView = memo(function SessionView({
  session,
  conn,
  connSnap,
  onBack,
}: SessionViewProps) {
  const t = useMobileT();
  const scrollWrapRef = useRef<HTMLDivElement | null>(null);
  const hostRef = useRef<HTMLDivElement | null>(null);
  const termRef = useRef<Terminal | null>(null);
  const searchAddonRef = useRef<SearchAddon | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  const [syncing, setSyncing] = useState(session.status !== "sleeping");
  const [sessionGone, setSessionGone] = useState(false);
  const [gridSize, setGridSize] = useState({ cols: session.cols || 100, rows: session.rows || 32 });
  const [availWidth, setAvailWidth] = useState(390);
  const [termPixels, setTermPixels] = useState(() => ({
    screenW: Math.ceil((session.cols || 100) * TERM_FONT_SIZE * 0.62),
    screenH: Math.ceil((session.rows || 32) * TERM_FONT_SIZE * 1.24),
    w: Math.ceil((session.cols || 100) * TERM_FONT_SIZE * 0.62) + TERM_PAD_X,
    h: Math.ceil((session.rows || 32) * TERM_FONT_SIZE * 1.24) + TERM_PAD_Y,
  }));

  // Zoom state: scale = fitScale * zoomFactor; zoomFactor === 1 means fit-to-width.
  const [zoomFactor, setZoomFactor] = useState(1);
  const pinchStartRef = useRef<{ dist: number; zoom: number } | null>(null);
  const lastTapRef = useRef<number>(0);

  // Reply box & actions state
  const [promptText, setPromptText] = useState("");
  const [sending, setSending] = useState(false);
  const [powerBusy, setPowerBusy] = useState(false);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const [showScrollBottom, setShowScrollBottom] = useState(false);

  // Phase 2: Search bar state
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [searchResults, setSearchResults] = useState<{ index: number; count: number } | null>(null);

  const isSleeping = session.status === "sleeping";
  const isBlocked = session.status === "blocked";
  const isInteractive = !isSleeping && !sessionGone && connSnap.state === "connected";
  const effectiveKind = session.activeAgent ?? session.agentKind;

  const quickKeys = useMemo(() => getOrderedQuickKeys(isBlocked), [isBlocked]);

  const showToast = useCallback((message: string) => {
    if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current);
    setToast(message);
    toastTimerRef.current = window.setTimeout(() => {
      setToast(null);
      toastTimerRef.current = null;
    }, 1800);
  }, []);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current);
    };
  }, []);

  const updateTermPixels = useCallback((term: Terminal, cols: number, rows: number) => {
    const next = measureTerminalPixels(term, cols, rows);
    setTermPixels((prev) =>
      prev.w === next.w &&
      prev.h === next.h &&
      prev.screenW === next.screenW &&
      prev.screenH === next.screenH
        ? prev
        : next,
    );
  }, []);

  // Measure available viewport width for fit-to-width scaling.
  useEffect(() => {
    const el = scrollWrapRef.current;
    if (!el) return;
    const measure = () => {
      const w = el.clientWidth;
      if (w > 0) setAvailWidth((prev) => (prev === w ? prev : w));
    };
    measure();
    const obs = new ResizeObserver(measure);
    obs.observe(el);
    return () => obs.disconnect();
  }, []);

  // Keep pixel bounds aligned when desktop cols/rows resize.
  useLayoutEffect(() => {
    const term = termRef.current;
    if (!term) return;
    updateTermPixels(term, gridSize.cols, gridSize.rows);
    const raf = window.requestAnimationFrame(() => {
      if (termRef.current === term) {
        updateTermPixels(term, gridSize.cols, gridSize.rows);
      }
    });
    return () => window.cancelAnimationFrame(raf);
  }, [gridSize.cols, gridSize.rows, updateTermPixels]);

  // Mount xterm mirror at fixed desktop cols x rows and subscribe via MobileConnection.
  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;

    let disposed = false;
    const initCols = Math.max(20, session.cols || 100);
    const initRows = Math.max(8, session.rows || 32);

    setGridSize({ cols: initCols, rows: initRows });
    setSessionGone(false);
    setSyncing(session.status !== "sleeping");
    setZoomFactor(1);

    const term = new Terminal({
      disableStdin: true,
      theme: MOBILE_XTERM_THEME,
      allowTransparency: false,
      cursorBlink: false,
      cursorStyle: "bar",
      scrollback: 2500,
      allowProposedApi: true,
      fontFamily: TERM_FONT_FAMILY,
      fontSize: TERM_FONT_SIZE,
      fontWeight: "400",
      fontWeightBold: "700",
      lineHeight: 1.24,
      letterSpacing: 0,
      tabStopWidth: 4,
      cols: initCols,
      rows: initRows,
    });

    const searchAddon = new SearchAddon();
    const unicode11 = new Unicode11Addon();
    term.loadAddon(new WebLinksAddon());
    term.loadAddon(unicode11);
    term.loadAddon(searchAddon);
    term.unicode.activeVersion = "11";

    const searchResultsDisp = searchAddon.onDidChangeResults((ev) => {
      if (disposed) return;
      if (!ev) {
        setSearchResults(null);
      } else {
        setSearchResults({ index: ev.resultIndex, count: ev.resultCount });
      }
    });

    term.open(host);
    termRef.current = term;
    searchAddonRef.current = searchAddon;
    updateTermPixels(term, initCols, initRows);

    const cursor: StreamCursor = { generation: -1, writtenEnd: 0 };
    let hasSnapshot = false;
    const pending: OutputMessage[] = [];
    const writeQueue: Uint8Array[] = [];
    let flushRaf: number | null = null;
    let lastImmediateWrite = 0;

    const clearWriteQueue = () => {
      writeQueue.length = 0;
      if (flushRaf !== null) {
        window.cancelAnimationFrame(flushRaf);
        flushRaf = null;
      }
    };

    const flushWriteQueue = () => {
      flushRaf = null;
      if (disposed || writeQueue.length === 0) {
        writeQueue.length = 0;
        return;
      }
      term.write(concatBytes(writeQueue.splice(0)), () => {
        if (!disposed) term.scrollToBottom();
      });
    };

    const enqueueWrite = (bytes: Uint8Array) => {
      if (bytes.length === 0) return;
      const now = performance.now();
      if (flushRaf === null && writeQueue.length === 0 && now - lastImmediateWrite > 14) {
        lastImmediateWrite = now;
        term.write(bytes, () => {
          if (!disposed) term.scrollToBottom();
        });
        return;
      }
      writeQueue.push(bytes);
      if (flushRaf === null) {
        flushRaf = window.requestAnimationFrame(flushWriteQueue);
      }
    };

    const applyOutput = (ev: OutputMessage) => {
      const unwritten = takeUnwritten(cursor, {
        generation: ev.generation,
        endOffset: ev.endOffset,
        data: decodeBase64ToBytes(ev.dataB64),
      });
      if (unwritten) enqueueWrite(unwritten);
    };

    const offMessage = conn.onMessage((msg) => {
      if (disposed) return;

      if (msg.type === "snapshot" && msg.sessionId === session.id) {
        clearWriteQueue();
        const isResync = hasSnapshot;
        hasSnapshot = true;
        cursor.generation = msg.generation;
        cursor.writtenEnd = msg.endOffset;
        setSessionGone(false);

        if (isResync) {
          term.reset();
        }
        if (msg.cols > 0 && msg.rows > 0 && (term.cols !== msg.cols || term.rows !== msg.rows)) {
          term.resize(msg.cols, msg.rows);
          setGridSize({ cols: msg.cols, rows: msg.rows });
          updateTermPixels(term, msg.cols, msg.rows);
        }
        const finish = () => {
          if (!disposed) {
            setSyncing(false);
            term.scrollToBottom();
          }
        };
        if (msg.dataB64) {
          term.write(decodeBase64ToBytes(msg.dataB64), finish);
        } else {
          finish();
        }
        for (const q of pending.splice(0)) {
          applyOutput(q);
        }
        return;
      }

      if (msg.type === "output" && msg.sessionId === session.id) {
        if (!hasSnapshot) {
          pending.push(msg);
          return;
        }
        applyOutput(msg);
        return;
      }

      if (msg.type === "resize" && msg.sessionId === session.id) {
        if (msg.cols > 0 && msg.rows > 0 && (term.cols !== msg.cols || term.rows !== msg.rows)) {
          term.resize(msg.cols, msg.rows);
          setGridSize({ cols: msg.cols, rows: msg.rows });
          updateTermPixels(term, msg.cols, msg.rows);
        }
        return;
      }

      if (msg.type === "sessionGone" && msg.sessionId === session.id) {
        setSessionGone(true);
        setSyncing(false);
      }
    });

    conn.subscribe(session.id);

    return () => {
      disposed = true;
      clearWriteQueue();
      offMessage();
      conn.unsubscribe(session.id);
      searchResultsDisp.dispose();
      searchAddon.dispose();
      searchAddonRef.current = null;
      term.dispose();
      termRef.current = null;
    };
    // Lifecycle is strictly tied to session.id and connection instance.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session.id, conn]);

  // Fit scale and effective zoom scale
  const fitScale = computeFitScale(availWidth, termPixels.w);
  const effectiveScale = clampZoom(fitScale * zoomFactor, fitScale, Math.max(1.8, fitScale * 3));
  const isZoomed = zoomFactor > 1.03;

  // Pinch-to-zoom & double-tap to fit handlers on the terminal viewport
  const handleTouchStart = useCallback(
    (e: React.TouchEvent<HTMLDivElement>) => {
      if (e.touches.length === 2) {
        pinchStartRef.current = {
          dist: touchDistance(e.touches[0], e.touches[1]),
          zoom: zoomFactor,
        };
      } else if (e.touches.length === 1) {
        pinchStartRef.current = null;
        const now = Date.now();
        if (now - lastTapRef.current < 280) {
          lastTapRef.current = 0;
          setZoomFactor((prev) => (prev > 1.05 ? 1 : 1.55));
        } else {
          lastTapRef.current = now;
        }
      }
    },
    [zoomFactor],
  );

  const handleTouchMove = useCallback((e: React.TouchEvent<HTMLDivElement>) => {
    if (e.touches.length === 2 && pinchStartRef.current) {
      const dist = touchDistance(e.touches[0], e.touches[1]);
      if (pinchStartRef.current.dist > 10) {
        const ratio = dist / pinchStartRef.current.dist;
        const nextZoom = clampZoom(pinchStartRef.current.zoom * ratio, 1, 2.8);
        setZoomFactor(nextZoom);
      }
    }
  }, []);

  const handleTouchEnd = useCallback(() => {
    pinchStartRef.current = null;
  }, []);

  const handleScrollWrap = useCallback(() => {
    const el = scrollWrapRef.current;
    if (!el) return;
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    setShowScrollBottom(distanceFromBottom > 120);
  }, []);

  const scrollToBottom = useCallback(() => {
    const el = scrollWrapRef.current;
    if (el) el.scrollTop = el.scrollHeight;
    termRef.current?.scrollToBottom();
    setShowScrollBottom(false);
  }, []);

  // Quick keys input
  const handleQuickKey = useCallback(
    (seq: string) => {
      if (!isInteractive) return;
      conn.sendInput(session.id, seq);
      if (typeof navigator !== "undefined" && typeof navigator.vibrate === "function") {
        navigator.vibrate(10);
      }
    },
    [conn, isInteractive, session.id],
  );

  // Prompt auto-growing textarea + sendPrompt
  const adjustTextareaHeight = useCallback((el: HTMLTextAreaElement) => {
    el.style.height = "auto";
    el.style.height = `${Math.min(124, Math.max(44, el.scrollHeight))}px`;
  }, []);

  const handleSendPrompt = useCallback(async () => {
    const trimmed = promptText.trim();
    if (!trimmed || sending || !isInteractive) return;
    const size = checkPromptSize(trimmed);
    if (!size.ok) {
      setErrorBanner(t("session.promptTooLong"));
      return;
    }
    setSending(true);
    setErrorBanner(null);
    try {
      const res = await conn.sendPrompt(session.id, trimmed);
      if (res.ok) {
        setPromptText("");
        if (textareaRef.current) {
          textareaRef.current.style.height = "44px";
        }
        scrollToBottom();
      } else {
        setErrorBanner(res.error || t("session.errSend"));
      }
    } catch {
      setErrorBanner(t("session.errSend"));
    } finally {
      setSending(false);
    }
  }, [conn, isInteractive, promptText, scrollToBottom, sending, session.id, t]);

  const handleWake = useCallback(async () => {
    if (powerBusy) return;
    setPowerBusy(true);
    setErrorBanner(null);
    try {
      const res = await conn.wake(session.id);
      if (res.ok) {
        setSessionGone(false);
        setSyncing(true);
        conn.subscribe(session.id);
      } else {
        setErrorBanner(res.error || t("session.errAction"));
      }
    } catch {
      setErrorBanner(t("session.errAction"));
    } finally {
      setPowerBusy(false);
    }
  }, [conn, powerBusy, session.id, t]);

  const handleSleep = useCallback(async () => {
    if (powerBusy) return;
    setPowerBusy(true);
    setErrorBanner(null);
    try {
      const res = await conn.sleep(session.id);
      if (!res.ok) {
        setErrorBanner(res.error || t("session.errAction"));
      }
    } catch {
      setErrorBanner(t("session.errAction"));
    } finally {
      setPowerBusy(false);
    }
  }, [conn, powerBusy, session.id, t]);

  // Phase 2: Copy visible terminal lines or selection
  const handleCopy = useCallback(async () => {
    const term = termRef.current;
    if (!term) return;
    const { text, lines } = extractTerminalText(term);
    if (!text) {
      showToast(t("session.copyEmpty"));
      return;
    }
    const ok = await copyText(text);
    if (ok) {
      showToast(t("session.copied", { count: lines }));
    }
  }, [showToast, t]);

  // Phase 2: Search terminal output
  const toggleSearch = useCallback(() => {
    setSearchOpen((prev) => {
      const next = !prev;
      if (!next) {
        searchAddonRef.current?.clearDecorations();
        setSearchQuery("");
        setSearchResults(null);
      } else {
        window.setTimeout(() => searchInputRef.current?.focus(), 40);
      }
      return next;
    });
  }, []);

  const runSearch = useCallback((query: string, direction: "next" | "prev") => {
    const addon = searchAddonRef.current;
    if (!addon) return;
    if (!query) {
      addon.clearDecorations();
      setSearchResults(null);
      return;
    }
    const opts = {
      caseSensitive: false,
      decorations: {
        matchBackground: "#3B5998",
        matchOverviewRuler: "#4E8DF5",
        activeMatchBackground: "#D97757",
        activeMatchColorOverviewRuler: "#F08F69",
      },
    };
    if (direction === "next") addon.findNext(query, opts);
    else addon.findPrevious(query, opts);
  }, []);

  const handleSearchChange = useCallback(
    (value: string) => {
      setSearchQuery(value);
      runSearch(value, "next");
    },
    [runSearch],
  );

  const scaledW = Math.ceil(termPixels.w * effectiveScale);
  const scaledH = Math.ceil(termPixels.h * effectiveScale);

  return (
    <div className="h-full w-full flex flex-col bg-[var(--velox-canvas)] text-[var(--velox-ink)]">
      {/* Top session bar */}
      <header className="velox-safe-top shrink-0 bg-[var(--velox-surface)] border-b border-[var(--velox-border)] px-2 pt-2 pb-2">
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={onBack}
            aria-label={t("session.back")}
            className="velox-tap w-[44px] h-[44px] rounded-xl flex items-center justify-center text-[var(--velox-ink)] shrink-0 cursor-pointer"
          >
            <ArrowLeft className="w-6 h-6" />
          </button>

          <div className="flex items-center gap-2.5 min-w-0 flex-1">
            <AgentIcon
              kind={effectiveKind}
              className="w-6 h-6 shrink-0"
              active={!isSleeping}
              blocked={isBlocked}
            />
            <div className="min-w-0 flex-1">
              <div className="text-[16px] font-semibold text-[var(--velox-ink)] truncate leading-tight">
                {session.title}
              </div>
              <div className="mt-1 flex items-center gap-2">
                <SessionStatusBadge status={session.status} compact />
                <span className="text-[13px] text-[var(--velox-ink-muted)] truncate">
                  {session.folder}
                </span>
              </div>
            </div>
          </div>

          <div className="flex items-center gap-1 shrink-0">
            <button
              type="button"
              onClick={toggleSearch}
              aria-label={t("session.searchAria")}
              aria-pressed={searchOpen}
              className={`velox-tap w-[44px] h-[44px] rounded-xl border flex items-center justify-center cursor-pointer ${
                searchOpen
                  ? "bg-[var(--velox-active)] border-[var(--velox-accent)]/50 text-[var(--velox-accent-soft)]"
                  : "bg-[var(--velox-elevated)] border-[var(--velox-border)] text-[var(--velox-ink-secondary)]"
              }`}
            >
              <Search className="w-5 h-5" />
            </button>

            <button
              type="button"
              onClick={() => void handleCopy()}
              aria-label={t("session.copyAria")}
              className="velox-tap w-[44px] h-[44px] rounded-xl bg-[var(--velox-elevated)] border border-[var(--velox-border)] text-[var(--velox-ink-secondary)] flex items-center justify-center cursor-pointer"
            >
              <Copy className="w-5 h-5" />
            </button>

            {isSleeping ? (
              <button
                type="button"
                disabled={powerBusy || connSnap.state !== "connected"}
                onClick={() => void handleWake()}
                className="velox-tap h-[44px] px-3 rounded-xl bg-[var(--velox-accent)] text-[var(--velox-accent-fg)] font-semibold text-[15px] flex items-center gap-1.5 disabled:opacity-50 cursor-pointer"
              >
                <Sun className="w-4 h-4" />
                <span>{powerBusy ? t("session.waking") : t("session.wake")}</span>
              </button>
            ) : (
              <button
                type="button"
                disabled={powerBusy || connSnap.state !== "connected"}
                onClick={() => void handleSleep()}
                aria-label={t("session.sleep")}
                className="velox-tap w-[44px] h-[44px] rounded-xl bg-[var(--velox-elevated)] border border-[var(--velox-border)] text-[var(--velox-ink-secondary)] flex items-center justify-center disabled:opacity-50 cursor-pointer"
              >
                <Moon className="w-5 h-5" />
              </button>
            )}
          </div>
        </div>

        {/* Phase 2: Inline terminal search bar */}
        {searchOpen && (
          <div className="mt-2 pt-2 border-t border-[var(--velox-border-subtle)] flex items-center gap-1.5 px-1">
            <input
              ref={searchInputRef}
              type="search"
              value={searchQuery}
              onChange={(e) => handleSearchChange(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  runSearch(searchQuery, e.shiftKey ? "prev" : "next");
                }
              }}
              placeholder={t("search.placeholder")}
              className="flex-1 min-w-0 h-[44px] px-3 rounded-xl bg-[var(--velox-canvas)] border border-[var(--velox-border-strong)] text-[16px] text-[var(--velox-ink)] placeholder:text-[var(--velox-ink-muted)] outline-none focus:border-[var(--velox-accent)]"
            />
            {searchQuery && (
              <span className="text-[13px] font-mono tabular-nums text-[var(--velox-ink-muted)] px-1 shrink-0">
                {searchResults && searchResults.count > 0
                  ? `${searchResults.index + 1}/${searchResults.count}`
                  : t("search.noMatches")}
              </span>
            )}
            <button
              type="button"
              onClick={() => runSearch(searchQuery, "prev")}
              aria-label={t("search.prevAria")}
              className="velox-tap w-[44px] h-[44px] rounded-xl bg-[var(--velox-elevated)] border border-[var(--velox-border)] text-[var(--velox-ink)] flex items-center justify-center shrink-0 cursor-pointer"
            >
              <ChevronUp className="w-5 h-5" />
            </button>
            <button
              type="button"
              onClick={() => runSearch(searchQuery, "next")}
              aria-label={t("search.nextAria")}
              className="velox-tap w-[44px] h-[44px] rounded-xl bg-[var(--velox-elevated)] border border-[var(--velox-border)] text-[var(--velox-ink)] flex items-center justify-center shrink-0 cursor-pointer"
            >
              <ChevronDown className="w-5 h-5" />
            </button>
            <button
              type="button"
              onClick={toggleSearch}
              aria-label={t("search.closeAria")}
              className="velox-tap w-[44px] h-[44px] rounded-xl bg-[var(--velox-elevated)] border border-[var(--velox-border)] text-[var(--velox-ink-secondary)] flex items-center justify-center shrink-0 cursor-pointer"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        )}
      </header>

      {/* Scaled terminal mirror viewport */}
      <div className="relative flex-1 min-h-0 bg-[var(--velox-canvas)]">
        <div
          ref={scrollWrapRef}
          onTouchStart={handleTouchStart}
          onTouchMove={handleTouchMove}
          onTouchEnd={handleTouchEnd}
          onScroll={handleScrollWrap}
          className="h-full w-full overflow-auto velox-mobile-scroll"
          style={{ touchAction: isZoomed ? "pan-x pan-y" : "pan-y" }}
        >
          <div
            style={{
              width: Math.max(availWidth, scaledW),
              height: scaledH,
              position: "relative",
            }}
          >
            <div
              className="velox-mobile-xterm"
              style={
                {
                  width: termPixels.w,
                  height: termPixels.h,
                  transform: `scale(${effectiveScale})`,
                  transformOrigin: "top left",
                  "--velox-mobile-screen-w": `${termPixels.screenW}px`,
                  "--velox-mobile-screen-h": `${termPixels.screenH}px`,
                } as React.CSSProperties
              }
            >
              <div ref={hostRef} />
            </div>
          </div>
        </div>

        {/* Zoom fit pill when zoomed in */}
        {isZoomed && (
          <button
            type="button"
            onClick={() => setZoomFactor(1)}
            className="velox-tap absolute top-3 right-3 h-[44px] px-3.5 rounded-full bg-[var(--velox-surface)]/95 border border-[var(--velox-border-strong)] text-[14px] font-medium text-[var(--velox-ink)] flex items-center gap-1.5 shadow-lg cursor-pointer"
          >
            <Maximize2 className="w-4 h-4 text-[var(--velox-accent-soft)]" />
            <span>
              {Math.round(zoomFactor * 100)}% · {t("session.zoomFit")}
            </span>
          </button>
        )}

        {/* Jump to bottom button */}
        {showScrollBottom && !isSleeping && !sessionGone && (
          <button
            type="button"
            onClick={scrollToBottom}
            aria-label={t("session.scrollBottom")}
            className="velox-tap absolute bottom-3 right-3 w-[44px] h-[44px] rounded-full bg-[var(--velox-elevated)] border border-[var(--velox-border-strong)] text-[var(--velox-ink)] flex items-center justify-center shadow-lg cursor-pointer"
          >
            <ArrowDown className="w-5 h-5" />
          </button>
        )}

        {/* Copy / feedback toast */}
        {toast && (
          <div className="absolute top-3 left-1/2 -translate-x-1/2 px-4 py-2 rounded-full bg-[var(--velox-elevated)] border border-[var(--velox-border-strong)] text-[14px] font-medium text-[var(--velox-ink)] shadow-lg pointer-events-none">
            {toast}
          </div>
        )}

        {/* Initial syncing overlay */}
        {syncing && !isSleeping && !sessionGone && (
          <div className="absolute inset-0 bg-[var(--velox-canvas)]/80 flex items-center justify-center p-6">
            <div className="px-4 py-3 rounded-2xl bg-[var(--velox-surface)] border border-[var(--velox-border)] text-[15px] text-[var(--velox-ink-secondary)]">
              {t("session.connecting")}
            </div>
          </div>
        )}

        {/* Sleeping / Session gone overlay */}
        {(isSleeping || sessionGone) && (
          <div className="absolute inset-0 bg-[var(--velox-canvas)]/92 flex items-center justify-center p-6">
            <div className="w-full max-w-sm rounded-2xl bg-[var(--velox-surface)] border border-[var(--velox-border)] p-6 text-center">
              <div className="w-12 h-12 mx-auto rounded-2xl bg-[var(--velox-elevated)] border border-[var(--velox-border)] flex items-center justify-center">
                <Moon className="w-6 h-6 text-[var(--velox-ink-muted)]" />
              </div>
              <h2 className="mt-4 text-[18px] font-semibold text-[var(--velox-ink)]">
                {isSleeping ? t("session.sleepingTitle") : t("session.goneTitle")}
              </h2>
              <p className="mt-2 text-[15px] text-[var(--velox-ink-secondary)]">
                {isSleeping ? t("session.sleepingBody") : t("session.goneBody")}
              </p>
              <div className="mt-5 flex flex-col gap-2.5">
                {isSleeping && (
                  <button
                    type="button"
                    disabled={powerBusy || connSnap.state !== "connected"}
                    onClick={() => void handleWake()}
                    className="velox-tap w-full min-h-[48px] rounded-xl bg-[var(--velox-accent)] text-[var(--velox-accent-fg)] font-semibold text-[16px] flex items-center justify-center gap-2 disabled:opacity-50 cursor-pointer"
                  >
                    <Sun className="w-5 h-5" />
                    <span>{powerBusy ? t("session.waking") : t("session.wake")}</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={onBack}
                  className="velox-tap w-full min-h-[48px] rounded-xl bg-[var(--velox-elevated)] border border-[var(--velox-border)] text-[16px] font-medium text-[var(--velox-ink)] cursor-pointer"
                >
                  {t("session.back")}
                </button>
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Fixed thumb-friendly reply & quick-keys dock */}
      <footer className="velox-safe-bottom shrink-0 bg-[var(--velox-surface)] border-t border-[var(--velox-border)] px-3 pt-2.5 pb-2.5 space-y-2.5">
        {errorBanner && (
          <div className="px-3 py-2 rounded-xl bg-rose-500/15 border border-rose-500/35 text-[14px] text-[var(--velox-danger-text)] flex items-center justify-between gap-2">
            <span>{errorBanner}</span>
            <button
              type="button"
              onClick={() => setErrorBanner(null)}
              className="p-1 text-[var(--velox-danger-text)] cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        )}

        {/* Quick keys row (all buttons >= 44x44 px) */}
        <div className="flex items-center gap-2 overflow-x-auto velox-no-scrollbar pb-0.5">
          {quickKeys.map((key) => {
            const toneCls =
              key.tone === "accent"
                ? "bg-[var(--velox-accent)]/20 border-[var(--velox-accent)]/45 text-[var(--velox-accent-soft)]"
                : key.tone === "danger"
                  ? "bg-rose-500/15 border-rose-500/35 text-[var(--velox-danger-text)]"
                  : key.tone === "choice" && isBlocked
                    ? "bg-amber-500/15 border-amber-500/40 text-[var(--velox-warning-text)]"
                    : "bg-[var(--velox-elevated)] border-[var(--velox-border-strong)] text-[var(--velox-ink)]";

            return (
              <button
                key={key.id}
                type="button"
                disabled={!isInteractive}
                onClick={() => handleQuickKey(key.seq)}
                aria-label={key.ariaKey ? t(key.ariaKey) : key.label}
                className={`velox-tap shrink-0 min-w-[46px] h-[44px] px-3 rounded-xl border font-mono text-[15px] font-semibold flex items-center justify-center disabled:opacity-40 cursor-pointer ${toneCls}`}
              >
                {key.label}
              </button>
            );
          })}
        </div>

        {/* Dictation-friendly growing prompt textarea + send button */}
        <div className="flex items-end gap-2">
          <textarea
            ref={textareaRef}
            rows={1}
            value={promptText}
            disabled={!isInteractive}
            enterKeyHint="send"
            autoCapitalize="sentences"
            autoCorrect="on"
            spellCheck
            onChange={(e) => {
              setPromptText(e.target.value);
              adjustTextareaHeight(e.target);
              if (errorBanner) setErrorBanner(null);
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                void handleSendPrompt();
              }
            }}
            placeholder={t("session.promptPlaceholder", { title: session.title })}
            style={{ height: "44px" }}
            className="flex-1 min-w-0 max-h-[124px] px-3.5 py-2.5 rounded-2xl bg-[var(--velox-canvas)] border border-[var(--velox-border-strong)] text-[16px] leading-[1.35] text-[var(--velox-ink)] placeholder:text-[var(--velox-ink-muted)] resize-none outline-none focus:border-[var(--velox-accent)] disabled:opacity-45"
          />

          <button
            type="button"
            disabled={!isInteractive || sending || !promptText.trim()}
            onClick={() => void handleSendPrompt()}
            aria-label={t("session.sendAria")}
            className="velox-tap shrink-0 w-[48px] h-[48px] rounded-2xl bg-[var(--velox-accent)] text-[var(--velox-accent-fg)] flex items-center justify-center disabled:opacity-35 cursor-pointer"
          >
            <Send className="w-5 h-5" />
          </button>
        </div>
      </footer>
    </div>
  );
});

export default SessionView;
