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
  BookOpen,
  ChevronDown,
  ChevronUp,
  Copy,
  Maximize2,
  Moon,
  MoreHorizontal,
  Search,
  Send,
  Sun,
  Terminal as TerminalIcon,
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
import {
  defaultSessionViewMode,
  formatReaderLines,
  type RawBufferLine,
  type SessionViewMode,
} from "../readerMode.ts";
import { SessionStatusInline } from "./StatusPill.tsx";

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

const TERM_FONT_FAMILY =
  '"Cascadia Mono", "JetBrains Mono", ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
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
  return Math.hypot(t1.clientX - t2.clientX, t1.clientY - t2.clientY);
}

function readBufferForReader(term: Terminal): string[] {
  const buf = term.buffer.active;
  const total = buf.length;
  const start = Math.max(0, total - 320);
  const raw: RawBufferLine[] = [];
  for (let y = start; y < total; y++) {
    const line = buf.getLine(y);
    if (!line) continue;
    raw.push({
      text: line.translateToString(true),
      isWrapped: line.isWrapped,
    });
  }
  return formatReaderLines(raw, 160);
}

function extractTerminalText(
  term: Terminal,
  viewMode: SessionViewMode,
  readerLines: readonly string[],
): { text: string; lines: number } {
  if (viewMode === "reader") {
    const nativeSel = window.getSelection?.()?.toString();
    if (nativeSel && nativeSel.trim()) {
      return { text: nativeSel, lines: nativeSel.split(/\r?\n/).length };
    }
    return { text: readerLines.join("\n"), lines: readerLines.length };
  }
  const selection = term.getSelection();
  if (selection && selection.trim()) {
    return { text: selection, lines: selection.split(/\r?\n/).length };
  }
  const buf = term.buffer.active;
  const start = Math.max(0, buf.viewportY);
  const end = Math.min(buf.length - 1, start + term.rows - 1);
  const out: string[] = [];
  for (let y = start; y <= end; y++) {
    out.push(buf.getLine(y)?.translateToString(true) ?? "");
  }
  while (out.length > 0 && out[out.length - 1] === "") out.pop();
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
  const readerScrollRef = useRef<HTMLDivElement | null>(null);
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

  // Reader Mode vs Terminal Mirror (defaults to Reader Mode when agent is waiting for input).
  const [viewMode, setViewMode] = useState<SessionViewMode>(() =>
    defaultSessionViewMode(session.status),
  );
  const userPickedModeRef = useRef(false);
  const [readerLines, setReaderLines] = useState<string[]>([]);
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);

  // Zoom state for Terminal mode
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

  // Phase 2: Search bar state (works in both Terminal and Reader mode)
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [searchResults, setSearchResults] = useState<{ index: number; count: number } | null>(null);
  const [readerMatchCursor, setReaderMatchCursor] = useState(0);

  const isSleeping = session.status === "sleeping";
  const isBlocked = session.status === "blocked";
  const isInteractive = !isSleeping && !sessionGone && connSnap.state === "connected";
  const effectiveKind = session.activeAgent ?? session.agentKind;

  const quickKeys = useMemo(() => getOrderedQuickKeys(isBlocked), [isBlocked]);

  // If the session transitions into `blocked` and the user hasn't manually overridden mode, switch to Reader.
  useEffect(() => {
    if (!userPickedModeRef.current && session.status === "blocked") {
      setViewMode("reader");
    }
  }, [session.status]);

  const handleSelectViewMode = useCallback((mode: SessionViewMode) => {
    userPickedModeRef.current = true;
    setViewMode(mode);
    setShowScrollBottom(false);
  }, []);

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

  // Re-measure xterm when switching back to Terminal mode or when desktop cols/rows change.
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
  }, [gridSize.cols, gridSize.rows, viewMode, updateTermPixels]);

  // Auto-scroll Reader Mode to the newest lines unless user scrolled up.
  useEffect(() => {
    if (viewMode !== "reader" || showScrollBottom) return;
    const el = readerScrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [readerLines, viewMode, showScrollBottom]);

  // Mount xterm mirror at fixed desktop cols x rows and subscribe via MobileConnection.
  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;

    let disposed = false;
    const initCols = Math.max(20, session.cols || 100);
    const initRows = Math.max(8, session.rows || 32);

    userPickedModeRef.current = false;
    setViewMode(defaultSessionViewMode(session.status));
    setGridSize({ cols: initCols, rows: initRows });
    setSessionGone(false);
    setSyncing(session.status !== "sleeping");
    setZoomFactor(1);
    setReaderLines([]);
    setMoreMenuOpen(false);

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
      if (!ev) setSearchResults(null);
      else setSearchResults({ index: ev.resultIndex, count: ev.resultCount });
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

    const refreshReader = () => {
      if (!disposed) {
        setReaderLines(readBufferForReader(term));
      }
    };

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
        if (!disposed) {
          term.scrollToBottom();
          refreshReader();
        }
      });
    };

    const enqueueWrite = (bytes: Uint8Array) => {
      if (bytes.length === 0) return;
      const now = performance.now();
      if (flushRaf === null && writeQueue.length === 0 && now - lastImmediateWrite > 14) {
        lastImmediateWrite = now;
        term.write(bytes, () => {
          if (!disposed) {
            term.scrollToBottom();
            refreshReader();
          }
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

        if (isResync) term.reset();
        if (msg.cols > 0 && msg.rows > 0 && (term.cols !== msg.cols || term.rows !== msg.rows)) {
          term.resize(msg.cols, msg.rows);
          setGridSize({ cols: msg.cols, rows: msg.rows });
          updateTermPixels(term, msg.cols, msg.rows);
        }
        const finish = () => {
          if (!disposed) {
            setSyncing(false);
            term.scrollToBottom();
            refreshReader();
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

  const fitScale = computeFitScale(availWidth, termPixels.w);
  const effectiveScale = clampZoom(fitScale * zoomFactor, fitScale, Math.max(1.8, fitScale * 3));
  const isZoomed = zoomFactor > 1.03;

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
          setZoomFactor((prev) => (prev > 1.05 ? 1 : 1.65));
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
        setZoomFactor(clampZoom(pinchStartRef.current.zoom * ratio, 1, 2.8));
      }
    }
  }, []);

  const handleTouchEnd = useCallback(() => {
    pinchStartRef.current = null;
  }, []);

  const handleViewportScroll = useCallback((el: HTMLDivElement | null) => {
    if (!el) return;
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    setShowScrollBottom(distanceFromBottom > 120);
  }, []);

  const scrollToBottom = useCallback(() => {
    if (viewMode === "reader") {
      const el = readerScrollRef.current;
      if (el) el.scrollTop = el.scrollHeight;
    } else {
      const el = scrollWrapRef.current;
      if (el) el.scrollTop = el.scrollHeight;
      termRef.current?.scrollToBottom();
    }
    setShowScrollBottom(false);
  }, [viewMode]);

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
        if (textareaRef.current) textareaRef.current.style.height = "44px";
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
      if (!res.ok) setErrorBanner(res.error || t("session.errAction"));
    } catch {
      setErrorBanner(t("session.errAction"));
    } finally {
      setPowerBusy(false);
    }
  }, [conn, powerBusy, session.id, t]);

  const handleCopy = useCallback(async () => {
    setMoreMenuOpen(false);
    const term = termRef.current;
    if (!term) return;
    const { text, lines } = extractTerminalText(term, viewMode, readerLines);
    if (!text) {
      showToast(t("session.copyEmpty"));
      return;
    }
    const ok = await copyText(text);
    if (ok) showToast(t("session.copied", { count: lines }));
  }, [readerLines, showToast, t, viewMode]);

  // Reader-mode search matches
  const readerMatchingIndices = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return [];
    const out: number[] = [];
    for (let i = 0; i < readerLines.length; i++) {
      if (readerLines[i].toLowerCase().includes(q)) out.push(i);
    }
    return out;
  }, [readerLines, searchQuery]);

  const toggleSearch = useCallback(() => {
    setMoreMenuOpen(false);
    setSearchOpen((prev) => {
      const next = !prev;
      if (!next) {
        searchAddonRef.current?.clearDecorations();
        setSearchQuery("");
        setSearchResults(null);
        setReaderMatchCursor(0);
      } else {
        window.setTimeout(() => searchInputRef.current?.focus(), 40);
      }
      return next;
    });
  }, []);

  const runSearch = useCallback(
    (query: string, direction: "next" | "prev") => {
      if (viewMode === "reader") {
        if (!query.trim()) {
          setReaderMatchCursor(0);
          return;
        }
        const total = readerMatchingIndices.length;
        if (total === 0) return;
        setReaderMatchCursor((prev) =>
          direction === "next" ? (prev + 1) % total : (prev - 1 + total) % total,
        );
        return;
      }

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
    },
    [readerMatchingIndices.length, viewMode],
  );

  const handleSearchChange = useCallback(
    (value: string) => {
      setSearchQuery(value);
      setReaderMatchCursor(0);
      if (viewMode === "terminal") {
        runSearch(value, "next");
      }
    },
    [runSearch, viewMode],
  );

  const scaledW = Math.ceil(termPixels.w * effectiveScale);
  const scaledH = Math.ceil(termPixels.h * effectiveScale);

  const searchCounterLabel = (() => {
    if (!searchQuery.trim()) return null;
    if (viewMode === "reader") {
      return readerMatchingIndices.length > 0
        ? `${Math.min(readerMatchCursor + 1, readerMatchingIndices.length)}/${readerMatchingIndices.length}`
        : t("search.noMatches");
    }
    return searchResults && searchResults.count > 0
      ? `${searchResults.index + 1}/${searchResults.count}`
      : t("search.noMatches");
  })();

  const activeReaderMatchLine =
    viewMode === "reader" && readerMatchingIndices.length > 0
      ? readerMatchingIndices[readerMatchCursor % readerMatchingIndices.length]
      : -1;

  return (
    <div className="h-full w-full flex flex-col bg-[var(--velox-canvas)] text-[var(--velox-ink)]">
      {/* Uncluttered top session bar: Back + Title + Sleep/Wake + More (...) */}
      <header className="velox-safe-top relative shrink-0 bg-[var(--velox-surface)] border-b border-[var(--velox-border)] px-2 pt-2 pb-2">
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={onBack}
            aria-label={t("session.back")}
            className="velox-tap w-[44px] h-[44px] rounded-xl flex items-center justify-center text-[var(--velox-ink)] shrink-0 cursor-pointer"
          >
            <ArrowLeft className="w-6 h-6" />
          </button>

          <div className="flex items-center gap-2 min-w-0 flex-1 pr-1">
            <AgentIcon
              kind={effectiveKind}
              className="w-5 h-5 shrink-0"
              active={!isSleeping}
              blocked={isBlocked}
            />
            <div className="min-w-0 flex-1">
              <div className="text-[16px] font-semibold text-[var(--velox-ink)] truncate leading-tight">
                {session.title}
              </div>
              <div className="mt-0.5 flex items-center gap-1.5 min-w-0">
                <SessionStatusInline status={session.status} />
                <span className="text-[12.5px] text-[var(--velox-ink-faint)]">·</span>
                <span className="text-[13px] text-[var(--velox-ink-muted)] truncate">
                  {session.folder}
                </span>
              </div>
            </div>
          </div>

          {/* Only Sleep/Wake and "..." menu stay visible so the title has room */}
          <div className="flex items-center gap-1 shrink-0">
            {isSleeping ? (
              <button
                type="button"
                disabled={powerBusy || connSnap.state !== "connected"}
                onClick={() => void handleWake()}
                className="velox-tap h-[44px] px-3 rounded-xl bg-[var(--velox-accent)] text-[var(--velox-accent-fg)] font-semibold text-[14.5px] flex items-center gap-1.5 disabled:opacity-50 cursor-pointer"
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

            <button
              type="button"
              onClick={() => setMoreMenuOpen((v) => !v)}
              aria-label={t("session.moreAria")}
              aria-expanded={moreMenuOpen}
              className={`velox-tap w-[44px] h-[44px] rounded-xl border flex items-center justify-center cursor-pointer ${
                moreMenuOpen
                  ? "bg-[var(--velox-active)] border-[var(--velox-accent)]/50 text-[var(--velox-accent-soft)]"
                  : "bg-[var(--velox-elevated)] border-[var(--velox-border)] text-[var(--velox-ink-secondary)]"
              }`}
            >
              <MoreHorizontal className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* Slim view mode toggle bar: Reader Mode (15px wrapped) vs Terminal Mirror */}
        <div className="mt-2 px-1 flex items-center justify-between gap-2">
          <div
            role="tablist"
            className="inline-flex w-full rounded-xl bg-[var(--velox-canvas)] border border-[var(--velox-border)] p-0.5"
          >
            <button
              type="button"
              role="tab"
              aria-selected={viewMode === "reader"}
              onClick={() => handleSelectViewMode("reader")}
              className={`velox-tap flex-1 min-h-[38px] px-3 rounded-[10px] text-[14.5px] font-medium flex items-center justify-center gap-1.5 cursor-pointer ${
                viewMode === "reader"
                  ? "bg-[var(--velox-elevated)] text-[var(--velox-ink)] border border-[var(--velox-border-strong)]"
                  : "text-[var(--velox-ink-muted)] border border-transparent"
              }`}
            >
              <BookOpen className="w-4 h-4" />
              <span>{t("session.modeReader")}</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={viewMode === "terminal"}
              onClick={() => handleSelectViewMode("terminal")}
              className={`velox-tap flex-1 min-h-[38px] px-3 rounded-[10px] text-[14.5px] font-medium flex items-center justify-center gap-1.5 cursor-pointer ${
                viewMode === "terminal"
                  ? "bg-[var(--velox-elevated)] text-[var(--velox-ink)] border border-[var(--velox-border-strong)]"
                  : "text-[var(--velox-ink-muted)] border border-transparent"
              }`}
            >
              <TerminalIcon className="w-4 h-4" />
              <span>{t("session.modeTerminal")}</span>
            </button>
          </div>
        </div>

        {/* Overflow menu (...) for Search & Copy */}
        {moreMenuOpen && (
          <>
            <div
              className="fixed inset-0 z-30"
              onClick={() => setMoreMenuOpen(false)}
            />
            <div
              role="menu"
              className="absolute right-2.5 top-[58px] z-40 w-56 rounded-2xl bg-[var(--velox-elevated)] border border-[var(--velox-border-strong)] p-1.5 shadow-2xl space-y-1"
            >
              <button
                type="button"
                role="menuitem"
                onClick={toggleSearch}
                className="velox-tap w-full min-h-[46px] px-3 rounded-xl text-left text-[15px] font-medium text-[var(--velox-ink)] flex items-center gap-3 cursor-pointer"
              >
                <Search className="w-5 h-5 text-[var(--velox-ink-secondary)] shrink-0" />
                <span>{t("session.searchAria")}</span>
              </button>
              <button
                type="button"
                role="menuitem"
                onClick={() => void handleCopy()}
                className="velox-tap w-full min-h-[46px] px-3 rounded-xl text-left text-[15px] font-medium text-[var(--velox-ink)] flex items-center gap-3 cursor-pointer"
              >
                <Copy className="w-5 h-5 text-[var(--velox-ink-secondary)] shrink-0" />
                <span>{t("session.copyAria")}</span>
              </button>
            </div>
          </>
        )}

        {/* Inline search bar */}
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
            {searchCounterLabel && (
              <span className="text-[13px] font-mono tabular-nums text-[var(--velox-ink-muted)] px-1 shrink-0">
                {searchCounterLabel}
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

      {/* Content viewport: Reader Mode (legible 15px wrapped) + Terminal Mirror (always kept synced) */}
      <div className="relative flex-1 min-h-0 bg-[var(--velox-canvas)]">
        {/* Reader Mode layer */}
        {viewMode === "reader" && (
          <div
            ref={readerScrollRef}
            onScroll={() => handleViewportScroll(readerScrollRef.current)}
            className="h-full w-full velox-mobile-scroll px-4 py-3.5 select-text"
          >
            {readerLines.length === 0 ? (
              <div className="text-[15px] text-[var(--velox-ink-muted)] py-6 text-center">
                {t("session.readerEmpty")}
              </div>
            ) : (
              <div className="font-mono text-[15px] leading-[1.55] text-[var(--velox-ink)] space-y-1">
                {readerLines.map((line, idx) => {
                  const isBlank = line.length === 0;
                  const isOption = /^\s*\[?[1-3]\]?[.)]?\s/.test(line);
                  const isActiveMatch = idx === activeReaderMatchLine;
                  const isAnyMatch =
                    searchQuery.trim().length > 0 &&
                    line.toLowerCase().includes(searchQuery.trim().toLowerCase());

                  if (isBlank) {
                    return <div key={idx} className="h-2.5" />;
                  }

                  return (
                    <div
                      key={idx}
                      className={`whitespace-pre-wrap break-words rounded-md px-1 -mx-1 ${
                        isActiveMatch
                          ? "bg-amber-500/25 text-[var(--velox-ink)]"
                          : isAnyMatch
                            ? "bg-[var(--velox-accent)]/20 text-[var(--velox-ink)]"
                            : isOption
                              ? "text-[var(--velox-accent-soft)] font-medium"
                              : ""
                      }`}
                    >
                      {line}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {/* Terminal Mirror layer (stays mounted so xterm keeps full buffer & live stream) */}
        <div
          ref={scrollWrapRef}
          onTouchStart={handleTouchStart}
          onTouchMove={handleTouchMove}
          onTouchEnd={handleTouchEnd}
          onScroll={() => handleViewportScroll(scrollWrapRef.current)}
          className={
            viewMode === "terminal"
              ? "h-full w-full overflow-auto velox-mobile-scroll"
              : "absolute inset-0 opacity-0 pointer-events-none overflow-hidden"
          }
          style={{ touchAction: isZoomed ? "pan-x pan-y" : "pan-y" }}
          aria-hidden={viewMode !== "terminal"}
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

        {/* Zoom fit pill when zoomed in Terminal mode */}
        {viewMode === "terminal" && isZoomed && (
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
      <footer className="velox-safe-bottom shrink-0 bg-[var(--velox-surface)] border-t border-[var(--velox-border)] px-3 pt-2.5 pb-2.5 space-y-2">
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
        <div className="flex items-center gap-1.5 overflow-x-auto velox-no-scrollbar pb-0.5">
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
            placeholder={t("session.promptPlaceholder")}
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
