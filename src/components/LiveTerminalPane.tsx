import {
  lazy,
  memo,
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { Terminal, type IMarker } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { WebLinksAddon } from "@xterm/addon-web-links";
import { Unicode11Addon } from "@xterm/addon-unicode11";
import type { WebglAddon } from "@xterm/addon-webgl";
import { concatBytes, veloxApi } from "../lib/tauri";
import { takeUnwritten, type PtyChunk, type StreamCursor } from "../lib/ptyFrame";
import type { SessionRecord } from "../types/ipc";
import type { AgentTheme } from "../themes/types";
import { useAgentActivity, type ReportActivity } from "../lib/useAgentActivity";
import { useTerminalPaste } from "../lib/useTerminalPaste";
import {
  attachTerminalSelectionCopy,
  copyTextToClipboard,
  formatCopiedNotice,
} from "../lib/terminalSelectionCopy";
import {
  movePromptCursorToClick,
  tryDeletePromptSelection,
} from "../lib/terminalPromptEdit";
import { fixTransparentCellBackgrounds } from "../lib/xtermTransparencyFix";
import { isVeloxGlobalShortcut } from "../lib/shortcuts";
import { feedSessionOutput } from "../lib/sessionProgressStore";
import { setSessionWindowTitle } from "../hooks/useSessionTaskTitle";
import {
  cancelPendingLinkClick,
  isLinkClickPending,
  openLinkFromClick,
} from "../lib/terminalLinks";
import { t } from "../i18n";
import { onTerminalSearchRequest } from "../lib/terminalSearch";
import { attachInsertedTextGuard, openVoiceTyping } from "../lib/voice";
import { hasInlineProgress, InlineSessionProgress } from "./SessionProgressStrip";
import { VoiceButton } from "./VoiceButton";

const TerminalSearchBar = lazy(() => import("./TerminalSearchBar"));

export interface LiveTerminalPaneProps {
  session: SessionRecord;
  /** On screen: renders, keeps WebGL, fits and writes output at frame rate. */
  isVisible: boolean;
  /** Has the focus: keyboard, paste, file drops and the find bar. Implies visible. */
  isActive: boolean;
  fontFamily: string;
  fontSize: number;
  theme: AgentTheme;
  clearTrigger?: number;
  onActivity: ReportActivity;
}

/** A hidden pane keeps its WebGL context this long, so quick tab switching stays instant. */
const WEBGL_RELEASE_DELAY_MS = 15_000;
/** Hidden tabs coalesce PTY output into 250ms batches instead of 60Hz writes. */
const HIDDEN_FLUSH_MS = 250;
/** Cap queued bytes for a hidden tab so large bursts flush rather than growing unboundedly. */
const HIDDEN_MAX_QUEUED_BYTES = 512 * 1024;
/** A scroll this soon after a wheel/key/pointer action is the user's; later ones come from output. */
const USER_SCROLL_WINDOW_MS = 400;

export const LiveTerminalPane = memo(function LiveTerminalPane({
  session,
  isVisible,
  isActive,
  fontFamily,
  fontSize,
  theme,
  clearTrigger = 0,
  onActivity,
}: LiveTerminalPaneProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const termRef = useRef<Terminal | null>(null);
  const fitAddonRef = useRef<FitAddon | null>(null);
  const resizeTimerRef = useRef<number | null>(null);
  const webglRef = useRef<WebglAddon | null>(null);
  const copyNoticeTimerRef = useRef<number | undefined>(undefined);
  const lastSentSizeRef = useRef<{ cols: number; rows: number } | null>(null);
  const lastHandledClearRef = useRef(0);
  const flushPendingWritesRef = useRef<(() => void) | null>(null);
  const pinnedToBottomRef = useRef(true);
  const savedViewportYRef = useRef<number | null>(null);
  // Line the user scrolled to, tracked through scrollback trimming (gone if output clears it).
  const viewportAnchorRef = useRef<IMarker | null>(null);
  const lastUserScrollAtRef = useRef(0);
  const userPointerDownRef = useRef(false);
  const suppressScrollTrackRef = useRef(false);
  const scrollVerifyRafRef = useRef<number | null>(null);
  const scrollReleaseRafRef = useRef<number | null>(null);
  const promptEditSeqRef = useRef(0);
  const [copyNotice, setCopyNotice] = useState<{ message: string; seq: number } | null>(null);
  /** The mounted terminal, for what is drawn over it. */
  const [mountedTerm, setMountedTerm] = useState<Terminal | null>(null);
  /** Find bar state while open; `seq` refocuses its field when the shortcut is pressed again. */
  const [search, setSearch] = useState<{ seq: number } | null>(null);

  const effectiveKind = session.activeAgent ?? session.agentKind;
  const effectiveKindRef = useRef(effectiveKind);
  effectiveKindRef.current = effectiveKind;
  const isActiveRef = useRef(isActive);
  isActiveRef.current = isActive;
  const isVisibleRef = useRef(isVisible);
  isVisibleRef.current = isVisible;

  const themeRef = useRef(theme);
  themeRef.current = theme;
  const fontFamilyRef = useRef(fontFamily);
  fontFamilyRef.current = fontFamily;
  const fontSizeRef = useRef(fontSize);
  fontSizeRef.current = fontSize;

  const appliedThemeRef = useRef(theme);
  const appliedFontRef = useRef({ fontFamily, fontSize });

  const titleRef = useAgentActivity(
    session.id,
    effectiveKind,
    true,
    termRef,
    onActivity,
  );
  const pasteNotice = useTerminalPaste(
    session.id,
    isActive,
    true,
    containerRef,
    termRef,
  );
  const paneNotice = pasteNotice
    ? { message: pasteNotice, key: `paste:${pasteNotice}` }
    : copyNotice
      ? { message: copyNotice.message, key: `copy:${copyNotice.seq}` }
      : null;

  const showCopyNotice = useCallback((message: string) => {
    window.clearTimeout(copyNoticeTimerRef.current);
    setCopyNotice((prev) => ({ message, seq: (prev?.seq ?? 0) + 1 }));
    copyNoticeTimerRef.current = window.setTimeout(() => {
      setCopyNotice(null);
    }, 1800);
  }, []);

  const applyPendingVisualOptions = useCallback((term: Terminal): { changed: boolean; needsFit: boolean } => {
    let changed = false;
    let needsFit = false;

    const nextTheme = themeRef.current;
    if (appliedThemeRef.current !== nextTheme) {
      const modeChanged = appliedThemeRef.current.mode !== nextTheme.mode;
      appliedThemeRef.current = nextTheme;
      const isLight = nextTheme.mode === "light";
      term.options.allowTransparency = nextTheme.id !== "default";
      term.options.minimumContrastRatio = isLight ? 7.5 : 1;
      term.options.fontWeight = isLight ? "500" : "400";
      term.options.lineHeight = isLight ? 1.32 : 1.24;
      term.options.theme = nextTheme.xterm;
      changed = true;
      if (modeChanged) needsFit = true;
    }

    const nextFontFamily = fontFamilyRef.current;
    const nextFontSize = fontSizeRef.current;
    if (
      appliedFontRef.current.fontFamily !== nextFontFamily ||
      appliedFontRef.current.fontSize !== nextFontSize
    ) {
      appliedFontRef.current = { fontFamily: nextFontFamily, fontSize: nextFontSize };
      term.options.fontFamily = nextFontFamily;
      term.options.fontSize = nextFontSize;
      changed = true;
      needsFit = true;
    }

    return { changed, needsFit };
  }, []);

  // The only way a pane is resized. A hidden pane must be left alone: measuring it yields
  // a few columns, and that size would be pushed to the running process.
  const fitIfVisible = useCallback(
    (forceResizeIpc = false) => {
      const container = containerRef.current;
      const term = termRef.current;
      if (!container || !term || container.clientWidth < 40 || container.clientHeight < 40) return;

      const wasPinned =
        pinnedToBottomRef.current || term.buffer.active.viewportY >= term.buffer.active.baseY;
      const savedY = savedViewportYRef.current;
      suppressScrollTrackRef.current = true;

      try {
        fitAddonRef.current?.fit();

        if (wasPinned) {
          term.scrollToBottom();
        } else if (savedY !== null) {
          term.scrollToLine(Math.min(savedY, term.buffer.active.baseY));
        }

        // xterm 5.5 computes _scrollArea height from viewport.offsetHeight (0 while display:none)
        // and fit() skips resize when cols/rows match, leaving scrollTop/scrollHeight stale.
        const viewport = (
          term as unknown as {
            _core?: {
              viewport?: {
                _lastRecordedViewportHeight?: number;
                syncScrollArea: (immediate?: boolean) => void;
              };
            };
          }
        )._core?.viewport;
        if (viewport) {
          viewport._lastRecordedViewportHeight = -1;
          viewport.syncScrollArea(true);
        }

        if (scrollVerifyRafRef.current !== null) {
          window.cancelAnimationFrame(scrollVerifyRafRef.current);
          scrollVerifyRafRef.current = null;
        }
        if (scrollReleaseRafRef.current !== null) {
          window.cancelAnimationFrame(scrollReleaseRafRef.current);
          scrollReleaseRafRef.current = null;
        }
        scrollVerifyRafRef.current = window.requestAnimationFrame(() => {
          scrollVerifyRafRef.current = null;
          if (termRef.current !== term || !isVisibleRef.current) {
            suppressScrollTrackRef.current = false;
            return;
          }
          if (wasPinned && term.buffer.active.viewportY !== term.buffer.active.baseY) {
            term.scrollToBottom();
            if (viewport) {
              viewport._lastRecordedViewportHeight = -1;
              viewport.syncScrollArea(true);
            }
          } else if (!wasPinned && savedY !== null) {
            const clamped = Math.min(savedY, term.buffer.active.baseY);
            if (term.buffer.active.viewportY !== clamped) {
              term.scrollToLine(clamped);
              if (viewport) {
                viewport._lastRecordedViewportHeight = -1;
                viewport.syncScrollArea(true);
              }
            }
          }
          scrollReleaseRafRef.current = window.requestAnimationFrame(() => {
            scrollReleaseRafRef.current = null;
            suppressScrollTrackRef.current = false;
          });
        });

        const prev = lastSentSizeRef.current;
        if (forceResizeIpc || !prev || prev.cols !== term.cols || prev.rows !== term.rows) {
          lastSentSizeRef.current = { cols: term.cols, rows: term.rows };
          void veloxApi.resizePty(session.id, term.cols, term.rows);
        }
      } catch {
        suppressScrollTrackRef.current = false;
      }
    },
    [session.id],
  );

  // Clear terminal screen when triggered from Command Palette (at most once per trigger seq)
  useEffect(() => {
    if (
      clearTrigger > 0 &&
      clearTrigger !== lastHandledClearRef.current &&
      isActive &&
      termRef.current
    ) {
      lastHandledClearRef.current = clearTrigger;
      termRef.current.clear();
      termRef.current.focus();
    }
  }, [clearTrigger, isActive]);

  // Mount xterm.js while awake; unmount on sleep/exit to release WebGL + DOM memory
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    let disposed = false;
    let unlistenOutput: (() => void) | undefined;
    lastSentSizeRef.current = null;

    const initTheme = themeRef.current;
    const initFontFamily = fontFamilyRef.current;
    const initFontSize = fontSizeRef.current;
    appliedThemeRef.current = initTheme;
    appliedFontRef.current = { fontFamily: initFontFamily, fontSize: initFontSize };

    let activeTerm: Terminal | null = null;
    const hasSelection = () => activeTerm?.hasSelection() ?? false;
    const handleLinkClick = (event: MouseEvent, uri: string) => {
      openLinkFromClick(event, uri, hasSelection);
    };

    const isLight = initTheme.mode === "light";
    const term = new Terminal({
      theme: initTheme.xterm,
      // Fixed at construction: agent panes need it so the animated canvas can show through.
      allowTransparency: initTheme.id !== "default",
      // Auto-lifts pale ANSI / 256-color / truecolor CLI output emitted for dark terminals.
      minimumContrastRatio: isLight ? 7.5 : 1,
      cursorBlink: true,
      cursorStyle: "bar",
      scrollback: 3000,
      allowProposedApi: true,
      fontFamily: initFontFamily,
      fontSize: initFontSize,
      // Compensate optical thinning & lack of ClearType subpixel AA in WebGL on bright paper.
      fontWeight: isLight ? "500" : "400",
      fontWeightBold: "700",
      lineHeight: isLight ? 1.32 : 1.24,
      letterSpacing: 0,
      tabStopWidth: 4,
      linkHandler: { activate: handleLinkClick },
    });
    activeTerm = term;

    const fitAddon = new FitAddon();
    const unicode11 = new Unicode11Addon();
    term.loadAddon(fitAddon);
    term.loadAddon(new WebLinksAddon(handleLinkClick));
    term.loadAddon(unicode11);
    term.unicode.activeVersion = "11";

    term.onTitleChange((title) => {
      titleRef.current = title;
      setSessionWindowTitle(session.id, title);
    });

    term.open(container);
    // The WebGL renderer is attached by the visibility effect below, only while on screen.

    const writeToPty = (data: string) => {
      void veloxApi.writePty(session.id, data);
    };

    // Clipboard ergonomics: Ctrl+V / Ctrl+Shift+V paste, Ctrl+Shift+C copy, Ctrl+C smart copy/SIGINT,
    // and Backspace/Delete instant removal of selected text inside the active prompt.
    term.attachCustomKeyEventHandler((ev: KeyboardEvent) => {
      if (ev.type !== "keydown") return true;

      const isKeyC = ev.key.toLowerCase() === "c" || ev.code === "KeyC";

      if (ev.ctrlKey && ev.shiftKey && !ev.altKey && isKeyC) {
        const selection = term.getSelection();
        if (selection) {
          ev.preventDefault();
          void copyTextToClipboard(selection).then((ok) => {
            if (!disposed && ok) showCopyNotice(formatCopiedNotice(selection, t));
          });
        }
        return false;
      }

      // Not forwarded to the PTY: the browser then raises a native paste event, which
      // xterm handles for text and useTerminalPaste handles for images.
      if (ev.ctrlKey && !ev.altKey && (ev.key.toLowerCase() === "v" || ev.code === "KeyV")) {
        return false;
      }

      if (ev.ctrlKey && !ev.shiftKey && !ev.altKey && isKeyC) {
        const selection = term.getSelection();
        if (selection) {
          ev.preventDefault();
          void copyTextToClipboard(selection).then((ok) => {
            if (!disposed && ok) showCopyNotice(formatCopiedNotice(selection, t));
          });
          term.clearSelection();
          return false;
        }
        promptEditSeqRef.current += 1;
        return true;
      }

      // Delete selected editable prompt text in one shot on plain Backspace or Delete.
      if (
        !ev.ctrlKey &&
        !ev.altKey &&
        !ev.metaKey &&
        !ev.shiftKey &&
        (ev.key === "Backspace" || ev.key === "Delete") &&
        term.hasSelection()
      ) {
        const seq = ++promptEditSeqRef.current;
        const handled = tryDeletePromptSelection(
          term,
          writeToPty,
          effectiveKindRef.current,
          () => disposed || promptEditSeqRef.current !== seq,
        );
        if (handled) {
          ev.preventDefault();
          return false;
        }
      }

      if (ev.key !== "Shift" && ev.key !== "Control" && ev.key !== "Alt" && ev.key !== "Meta") {
        promptEditSeqRef.current += 1;
      }

      // Antigravity CLI (Bubble Tea v2) maps xterm's Ctrl+Backspace (\x08 / Ctrl+H) to
      // single-character backspace; send Ctrl+W (\x17) so Ctrl+Backspace deletes the previous word.
      if (
        effectiveKindRef.current === "agy" &&
        ev.ctrlKey &&
        !ev.altKey &&
        !ev.shiftKey &&
        !ev.metaKey &&
        ev.key === "Backspace"
      ) {
        ev.preventDefault();
        writeToPty("\x17");
        return false;
      }

      // Velox shortcuts: not sent to the PTY, handled by the window listener in App.
      // Plain Ctrl+B/M/H stay with the terminal program (Claude Code uses Ctrl+B; Ctrl+M is
      // Enter and Ctrl+H Backspace). Plain Ctrl+N, Ctrl+K, Ctrl+/, Ctrl+=/-/0, Ctrl+1..9 are Velox shortcuts.
      if (isVeloxGlobalShortcut(ev)) {
        return false;
      }

      return true;
    });

    termRef.current = term;
    setMountedTerm(term);
    fitAddonRef.current = fitAddon;

    fitIfVisible(true);
    if (isActiveRef.current) {
      term.focus();
    }

    const setAnchor = (viewportY: number | null) => {
      viewportAnchorRef.current?.dispose();
      viewportAnchorRef.current = null;
      if (viewportY === null) return;
      const buf = term.buffer.active;
      viewportAnchorRef.current = term.registerMarker(viewportY - (buf.baseY + buf.cursorY)) ?? null;
    };

    // Only the user decides whether the pane follows the output. Scrolls caused by the output
    // itself (an agent clearing and redrawing its scrollback, for one) must not re-pin it.
    const markUserScroll = () => {
      lastUserScrollAtRef.current = performance.now();
    };
    const onWheel = (ev: WheelEvent) => {
      markUserScroll();
      if (ev.deltaY < 0 && term.buffer.active.baseY > 0) pinnedToBottomRef.current = false;
    };
    const onPointerDown = () => {
      userPointerDownRef.current = true;
      markUserScroll();
    };
    const onPointerUp = () => {
      if (userPointerDownRef.current) markUserScroll();
      userPointerDownRef.current = false;
    };
    container.addEventListener("wheel", onWheel, { capture: true, passive: true });
    container.addEventListener("keydown", markUserScroll, { capture: true });
    container.addEventListener("pointerdown", onPointerDown, { capture: true });
    window.addEventListener("pointerup", onPointerUp, { capture: true });

    const scrollDisposable = term.onScroll((newViewportY) => {
      if (
        !isVisibleRef.current ||
        suppressScrollTrackRef.current ||
        container.clientHeight < 40
      ) {
        return;
      }
      const byUser =
        userPointerDownRef.current ||
        performance.now() - lastUserScrollAtRef.current < USER_SCROLL_WINDOW_MS;
      if (!byUser) return;
      const atBottom = newViewportY >= term.buffer.active.baseY;
      pinnedToBottomRef.current = atBottom;
      savedViewportYRef.current = atBottom ? null : newViewportY;
      setAnchor(atBottom ? null : newViewportY);
    });

    const dataDisposable = term.onData((data) => {
      writeToPty(data);
    });

    // Text typed by Windows voice typing or the emoji panel reaches the PTY exactly once.
    const detachInsertedText = attachInsertedTextGuard(container, (data) => term.input(data));

    const detachSelectionCopy = attachTerminalSelectionCopy(
      term,
      container,
      showCopyNotice,
      {
        translate: t,
        onSingleClick: (coords) => {
          // A link click schedules the dialog on mouseup before this listener runs.
          if (isLinkClickPending()) return true;
          const seq = ++promptEditSeqRef.current;
          const targetBufY = term.buffer.active.viewportY + coords.row;
          return movePromptCursorToClick(
            term,
            writeToPty,
            effectiveKindRef.current,
            targetBufY,
            coords.col,
            () => disposed || promptEditSeqRef.current !== seq,
          );
        },
      },
    );

    // Subscribe to live ConPTY output FIRST, then hydrate scrollback, merging both by stream
    // offset. Active panes coalesce streaming bursts within one animation frame; hidden panes
    // coalesce into ~250ms batches (with a memory cap) and flush synchronously on tab switch.
    let hydrated = false;
    const cursor: StreamCursor = { generation: -1, writtenEnd: 0 };
    const pending: PtyChunk[] = [];
    const writeQueue: Uint8Array[] = [];
    let queuedBytes = 0;
    let flushRaf = 0;
    let flushTimer = 0;
    let lastImmediateWrite = 0;

    const flushWrites = () => {
      flushRaf = 0;
      if (flushTimer !== 0) {
        window.clearTimeout(flushTimer);
        flushTimer = 0;
      }
      if (disposed || writeQueue.length === 0) {
        writeQueue.length = 0;
        queuedBytes = 0;
        return;
      }
      const batch = concatBytes(writeQueue.splice(0));
      queuedBytes = 0;
      const keepPinned = pinnedToBottomRef.current;
      term.write(batch, () => {
        if (disposed || !isVisibleRef.current) return;
        const buf = term.buffer.active;
        if (keepPinned && pinnedToBottomRef.current) {
          if (buf.viewportY !== buf.baseY) term.scrollToBottom();
          return;
        }
        if (pinnedToBottomRef.current || userPointerDownRef.current) return;
        // Scrolled up: keep the user's line on screen even if the output moved the viewport
        // (the anchor follows trimming; a cleared scrollback falls back to the saved row).
        const anchor = viewportAnchorRef.current;
        const wanted =
          anchor && !anchor.isDisposed && anchor.line >= 0 ? anchor.line : savedViewportYRef.current;
        if (wanted === null) return;
        const target = Math.min(wanted, buf.baseY);
        if (buf.viewportY !== target) {
          suppressScrollTrackRef.current = true;
          try {
            term.scrollToLine(target);
          } finally {
            suppressScrollTrackRef.current = false;
          }
          savedViewportYRef.current = target;
          if (!anchor || anchor.isDisposed) setAnchor(target);
        }
      });
    };

    flushPendingWritesRef.current = flushWrites;

    const enqueueBytes = (bytes: Uint8Array) => {
      if (bytes.length === 0) return;
      feedSessionOutput(session.id, bytes, effectiveKindRef.current === "shell");

      if (!isVisibleRef.current) {
        if (flushRaf !== 0) {
          cancelAnimationFrame(flushRaf);
          flushRaf = 0;
        }
        writeQueue.push(bytes);
        queuedBytes += bytes.length;
        if (queuedBytes >= HIDDEN_MAX_QUEUED_BYTES) {
          flushWrites();
        } else if (flushTimer === 0) {
          flushTimer = window.setTimeout(flushWrites, HIDDEN_FLUSH_MS);
        }
        return;
      }

      const now = performance.now();
      // First chunk after a brief quiet gap writes immediately (0ms typing echo latency).
      if (
        flushRaf === 0 &&
        flushTimer === 0 &&
        writeQueue.length === 0 &&
        now - lastImmediateWrite > 14
      ) {
        lastImmediateWrite = now;
        term.write(bytes);
        return;
      }
      writeQueue.push(bytes);
      queuedBytes += bytes.length;
      if (flushRaf === 0) {
        flushRaf = requestAnimationFrame(flushWrites);
      }
    };

    const writeChunk = (chunk: PtyChunk) => {
      const bytes = takeUnwritten(cursor, chunk);
      if (bytes) enqueueBytes(bytes);
    };

    void (async () => {
      try {
        const unlisten = await veloxApi.subscribePtyOutput(session.id, (chunk) => {
          if (disposed) return;
          if (hydrated) writeChunk(chunk);
          else pending.push(chunk);
        });
        if (disposed) {
          unlisten();
          return;
        }
        unlistenOutput = unlisten;
      } catch {
        // Ignore outside Tauri
      }

      try {
        const snap = await veloxApi.getScrollback(session.id);
        if (!disposed && snap) {
          cursor.generation = snap.generation;
          cursor.writtenEnd = snap.endOffset;
          if (snap.data.length > 0) {
            term.write(snap.data, () => {
              if (!disposed) fitIfVisible();
            });
          }
        }
      } catch {
        // Ignore scrollback fetch error
      }

      if (disposed) return;
      hydrated = true;
      for (const ev of pending.splice(0)) writeChunk(ev);
      // Make sure the agent sees the real pane size once it is up.
      fitIfVisible();
    })();

    const observer = new ResizeObserver(() => {
      if (resizeTimerRef.current !== null) {
        window.clearTimeout(resizeTimerRef.current);
      }
      resizeTimerRef.current = window.setTimeout(() => fitIfVisible(), 45);
    });
    observer.observe(container);

    return () => {
      disposed = true;
      promptEditSeqRef.current += 1;
      flushPendingWritesRef.current = null;
      if (flushRaf) cancelAnimationFrame(flushRaf);
      if (flushTimer) window.clearTimeout(flushTimer);
      if (scrollVerifyRafRef.current !== null) {
        window.cancelAnimationFrame(scrollVerifyRafRef.current);
        scrollVerifyRafRef.current = null;
      }
      if (scrollReleaseRafRef.current !== null) {
        window.cancelAnimationFrame(scrollReleaseRafRef.current);
        scrollReleaseRafRef.current = null;
      }
      suppressScrollTrackRef.current = false;
      container.removeEventListener("wheel", onWheel, { capture: true });
      container.removeEventListener("keydown", markUserScroll, { capture: true });
      container.removeEventListener("pointerdown", onPointerDown, { capture: true });
      window.removeEventListener("pointerup", onPointerUp, { capture: true });
      viewportAnchorRef.current?.dispose();
      viewportAnchorRef.current = null;
      writeQueue.length = 0;
      queuedBytes = 0;
      observer.disconnect();
      if (resizeTimerRef.current !== null) {
        window.clearTimeout(resizeTimerRef.current);
      }
      unlistenOutput?.();
      detachInsertedText();
      detachSelectionCopy();
      cancelPendingLinkClick(hasSelection);
      scrollDisposable.dispose();
      dataDisposable.dispose();
      window.clearTimeout(copyNoticeTimerRef.current);
      setCopyNotice(null);
      // == Lane T == xterm 5.5's Viewport schedules `setTimeout(syncScrollArea)` on open();
      // disposing synchronously (fast unmount, StrictMode double mount) lets that timer hit a
      // torn-down renderer ("reading 'dimensions'"). Dispose one macrotask later so any timer
      // queued by open() runs first; every listener above is already detached.
      const webgl = webglRef.current;
      webglRef.current = null;
      termRef.current = null;
      setMountedTerm(null);
      fitAddonRef.current = null;
      window.setTimeout(() => {
        webgl?.dispose();
        fitAddon.dispose();
        term.dispose();
      }, 0);
    };
    // Intentionally mount/unmount strictly on session identity
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session.id]);

  // GPU renderer only for visible panes: each WebGL context holds a texture atlas in the
  // GPU process. A pane hidden for a while drops it (xterm falls back to its DOM renderer,
  // which costs nothing while display:none) and gets it back when shown again.
  useEffect(() => {
    const term = termRef.current;
    if (!term) return;

    if (isVisible) {
      if (!webglRef.current) {
        let cancelled = false;
        void import("@xterm/addon-webgl")
          .then(({ WebglAddon }) => {
            if (cancelled || termRef.current !== term || webglRef.current) return;
            const addon = new WebglAddon();
            addon.onContextLoss(() => {
              addon.dispose();
              if (webglRef.current === addon) webglRef.current = null;
            });
            term.loadAddon(addon);
            fixTransparentCellBackgrounds(addon);
            webglRef.current = addon;
            fitIfVisible();
          })
          .catch(() => {
            webglRef.current = null;
          });
        return () => {
          cancelled = true;
        };
      }
      return;
    }

    const timer = window.setTimeout(() => {
      webglRef.current?.dispose();
      webglRef.current = null;
    }, WEBGL_RELEASE_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [isVisible, session.id, fitIfVisible]);

  // The PTY of a new or woken tab is spawned in the background: once it exists (pid set),
  // push the pane's real size to it.
  useEffect(() => {
    if (session.pid != null) fitIfVisible(true);
  }, [session.pid, fitIfVisible]);

  // Live theme, color mode & font updates for visible panes only. Hidden panes defer option
  // mutations until they are shown so display:none terminals never corrupt viewport scroll state.
  useEffect(() => {
    const term = termRef.current;
    if (!term || !isVisibleRef.current) return;
    const { changed, needsFit } = applyPendingVisualOptions(term);
    if (!changed) return;
    if (needsFit) {
      fitIfVisible();
    }
    term.refresh(0, term.rows - 1);
  }, [theme, fontFamily, fontSize, applyPendingVisualOptions, fitIfVisible]);

  // Apply any deferred theme/font changes, flush hidden-tab output, sync viewport & refit before paint
  useLayoutEffect(() => {
    if (!isVisible || !termRef.current) return;
    const term = termRef.current;
    const { changed } = applyPendingVisualOptions(term);
    flushPendingWritesRef.current?.();
    fitIfVisible();
    if (changed) {
      term.refresh(0, term.rows - 1);
    }
  }, [isVisible, applyPendingVisualOptions, fitIfVisible]);

  // The keyboard follows the focused pane (in split view, the others stay visible).
  useLayoutEffect(() => {
    if (!isActive || !isVisible) return;
    termRef.current?.focus();
  }, [isActive, isVisible]);

  // Find in terminal: opened by the shortcut or the Command Palette for the focused pane.
  useEffect(
    () =>
      onTerminalSearchRequest(session.id, () => {
        if (!termRef.current || !isActiveRef.current) return;
        setSearch((prev) => ({ seq: (prev?.seq ?? 0) + 1 }));
      }),
    [session.id],
  );

  // A pane that leaves the screen drops its search, so hidden terminals don't keep re-running
  // it on every output burst.
  useEffect(() => {
    if (!isVisible) setSearch(null);
  }, [isVisible]);

  const closeSearch = useCallback((refocusTerminal: boolean) => {
    setSearch(null);
    if (refocusTerminal) termRef.current?.focus();
  }, []);

  const handleVoiceTyping = useCallback(() => {
    termRef.current?.focus();
    openVoiceTyping().catch(() => showCopyNotice(t("voice.error")));
  }, [showCopyNotice]);

  const handleContextMenu = useCallback(
    (e: React.MouseEvent<HTMLDivElement>) => {
      e.preventDefault();
      const term = termRef.current;
      if (!term) return;
      const selection = term.getSelection();
      if (selection) {
        void copyTextToClipboard(selection).then((ok) => {
          if (ok) showCopyNotice(formatCopiedNotice(selection, t));
        });
        term.clearSelection();
      } else {
        void navigator.clipboard
          .readText()
          .then((text) => {
            if (text) term.paste(text);
          })
          .catch(() => {});
      }
    },
    [showCopyNotice],
  );

  return (
    <div
      data-terminal-box
      className={isVisible ? "relative z-10 h-full w-full overflow-hidden" : "hidden"}
      style={{ contain: "strict" }}
    >
      <div className="h-full w-full overflow-hidden">
        <div
          ref={containerRef}
          onContextMenu={handleContextMenu}
          className="h-full w-full"
          style={
            {
              "--velox-term-bg": theme.hasScene ? "transparent" : theme.background,
            } as React.CSSProperties
          }
        />
      </div>
      {search && termRef.current && (
        <Suspense fallback={null}>
          <TerminalSearchBar
            term={termRef.current}
            mode={theme.mode}
            focusRequest={search.seq}
            onClose={closeSearch}
          />
        </Suspense>
      )}
      {mountedTerm && hasInlineProgress(session) && (
        <InlineSessionProgress
          session={session}
          visible={isVisible}
          term={mountedTerm}
          fontFamily={fontFamily}
          fontSize={fontSize}
        />
      )}
      {isActive && !search && <VoiceButton kind={effectiveKind} onStart={handleVoiceTyping} />}
      {paneNotice && (
        <div
          key={paneNotice.key}
          role="status"
          className={`velox-toast pointer-events-none absolute right-3.5 ${search ? "top-12" : "top-3"} max-w-[80%] px-3 py-1.5 rounded-lg bg-[var(--velox-elevated)]/95 border border-[var(--velox-border-strong)] text-[12px] text-[var(--velox-ink)] shadow-[var(--velox-shadow-toast)] animate-velox-toast-in`}
        >
          {paneNotice.message}
        </div>
      )}
    </div>
  );
}, (prev, next) =>
  prev.isVisible === next.isVisible &&
  prev.isActive === next.isActive &&
  prev.fontFamily === next.fontFamily &&
  prev.fontSize === next.fontSize &&
  prev.theme === next.theme &&
  prev.clearTrigger === next.clearTrigger &&
  prev.onActivity === next.onActivity &&
  prev.session.id === next.session.id &&
  prev.session.status === next.session.status &&
  prev.session.pid === next.session.pid &&
  prev.session.activeAgent === next.session.activeAgent &&
  prev.session.agentKind === next.session.agentKind,
);

export default LiveTerminalPane;
