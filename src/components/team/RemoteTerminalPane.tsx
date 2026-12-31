import {
  lazy,
  memo,
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { Terminal } from "@xterm/xterm";
import { Unicode11Addon } from "@xterm/addon-unicode11";
import { WebLinksAddon } from "@xterm/addon-web-links";
import type { WebglAddon } from "@xterm/addon-webgl";
import {
  AlertCircle,
  ArrowLeft,
  Eye,
  Loader2,
  Moon,
  RefreshCw,
  Send,
  ShieldAlert,
  WifiOff,
} from "lucide-react";
import { t, useT } from "../../i18n";
import { getErrorMessage } from "../../lib/errors";
import { isVeloxGlobalShortcut } from "../../lib/shortcuts";
import {
  cancelPendingLinkClick,
  isLinkClickPending,
  openLinkFromClick,
} from "../../lib/terminalLinks";
import { concatBytes, decodeBase64ToBytes, veloxApi } from "../../lib/tauri";
import {
  attachTerminalSelectionCopy,
  copyTextToClipboard,
  formatCopiedNotice,
} from "../../lib/terminalSelectionCopy";
import {
  movePromptCursorToClick,
  tryDeletePromptSelection,
} from "../../lib/terminalPromptEdit";
import { getAgentTheme } from "../../themes/registry";
import type { ColorMode, ThemePreference } from "../../themes/types";
import type {
  RemoteSessionInfo,
  TaskTicket,
  TeamPtyOutputEvent,
} from "../../types/ipc";
import { AgentIcon } from "../icons/AgentIcons";
import { getSessionStatusDotClass } from "./taskStyles";
import { onTerminalSearchRequest, REMOTE_TERMINAL_SEARCH_ID } from "../../lib/terminalSearch";

const TerminalSearchBar = lazy(() => import("../TerminalSearchBar"));

export interface RemoteTerminalPaneProps {
  peer: string;
  sessionId: string;
  remoteSession: RemoteSessionInfo | null;
  peerOnline: boolean;
  /** True only when mutual "Control total" is active with this peer. */
  fullControlActive: boolean;
  tasks: TaskTicket[];
  fontFamily: string;
  fontSize: number;
  themePreference?: ThemePreference;
  colorMode?: ColorMode;
  onSendTask: (
    peer: string | null,
    sessionId: string,
    text: string,
  ) => Promise<TaskTicket>;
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

const TERM_PAD_X = 24;
const TERM_PAD_Y = 16;

function measureTerminalPixels(
  term: Terminal,
  cols: number,
  rows: number,
  fontSize: number,
): { w: number; h: number; screenW: number; screenH: number } {
  const css = (term as unknown as XtermRenderDimensions)._core?._renderService
    ?.dimensions?.css;
  const rawCanvasW = css?.canvas?.width ?? 0;
  const rawCanvasH = css?.canvas?.height ?? 0;
  const cellW = css?.cell?.width ?? 0;
  const cellH = css?.cell?.height ?? 0;

  const screenW =
    rawCanvasW > 0
      ? Math.ceil(rawCanvasW)
      : cellW > 0
        ? Math.ceil(cellW * cols)
        : Math.ceil(cols * fontSize * 0.62);
  const screenH =
    rawCanvasH > 0
      ? Math.ceil(rawCanvasH)
      : cellH > 0
        ? Math.ceil(cellH * rows)
        : Math.ceil(rows * fontSize * 1.24);

  return {
    screenW: Math.max(1, screenW),
    screenH: Math.max(1, screenH),
    w: Math.max(1, screenW + TERM_PAD_X),
    h: Math.max(1, screenH + TERM_PAD_Y),
  };
}

function formatTicketStatus(
  ticket: TaskTicket,
  peer: string,
): { text: string; toneClass: string } {
  switch (ticket.state) {
    case "pending":
      return {
        text: t("remote.ticket.pending", { peer }),
        toneClass: "text-[var(--velox-warning-text)]",
      };
    case "accepted":
      return {
        text: t("remote.ticket.accepted"),
        toneClass: "text-[var(--velox-info-text)]",
      };
    case "delivered":
      return {
        text: t("tasks.state.delivered"),
        toneClass: "text-[var(--velox-success-text)]",
      };
    case "rejected":
      return {
        text: ticket.message || t("tasks.state.rejected"),
        toneClass: "text-[var(--velox-danger-text)]",
      };
    case "failed":
      return {
        text: ticket.message || t("remote.ticket.failed"),
        toneClass: "text-[var(--velox-danger-text)]",
      };
    case "expired":
      return {
        text: ticket.message || t("remote.ticket.expired"),
        toneClass: "text-[var(--velox-ink-muted)]",
      };
  }
}

export const RemoteTerminalPane = memo(function RemoteTerminalPane({
  peer,
  sessionId,
  remoteSession,
  peerOnline,
  fullControlActive,
  tasks,
  fontFamily,
  fontSize,
  themePreference = "auto",
  colorMode = "dark",
  onSendTask,
  onBack,
}: RemoteTerminalPaneProps) {
  useT();
  const [cachedMeta, setCachedMeta] = useState<RemoteSessionInfo | null>(
    remoteSession,
  );
  useEffect(() => {
    setCachedMeta(remoteSession);
    // Reset cached metadata only when target changes; keep last known metadata if peer goes offline
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [peer, sessionId]);
  useEffect(() => {
    if (remoteSession) setCachedMeta(remoteSession);
  }, [remoteSession]);

  const meta = remoteSession ?? cachedMeta;
  const initialCols = meta?.cols ?? 120;
  const initialRows = meta?.rows ?? 34;

  const measureRef = useRef<HTMLDivElement | null>(null);
  const hostRef = useRef<HTMLDivElement | null>(null);
  const termRef = useRef<Terminal | null>(null);
  const webglRef = useRef<WebglAddon | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  const [connecting, setConnecting] = useState(true);
  const [subscribeError, setSubscribeError] = useState<string | null>(null);
  const [sessionGone, setSessionGone] = useState(false);
  const [retryNonce, setRetryNonce] = useState(0);

  const [gridSize, setGridSize] = useState<{ cols: number; rows: number }>({
    cols: initialCols,
    rows: initialRows,
  });
  const [availSize, setAvailSize] = useState<{ w: number; h: number }>({
    w: 0,
    h: 0,
  });
  const [termPixels, setTermPixels] = useState<{
    w: number;
    h: number;
    screenW: number;
    screenH: number;
  }>({
    w: Math.ceil(initialCols * fontSize * 0.62) + TERM_PAD_X,
    h: Math.ceil(initialRows * fontSize * 1.24) + TERM_PAD_Y,
    screenW: Math.ceil(initialCols * fontSize * 0.62),
    screenH: Math.ceil(initialRows * fontSize * 1.24),
  });

  const [taskText, setTaskText] = useState("");
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  const [inputError, setInputError] = useState<string | null>(null);
  const [copyNotice, setCopyNotice] = useState<{ message: string; seq: number } | null>(null);
  const [search, setSearch] = useState<{ seq: number } | null>(null);
  const copyNoticeTimerRef = useRef<number | undefined>(undefined);

  const showCopyNotice = useCallback((message: string) => {
    window.clearTimeout(copyNoticeTimerRef.current);
    setCopyNotice((prev) => ({ message, seq: (prev?.seq ?? 0) + 1 }));
    copyNoticeTimerRef.current = window.setTimeout(() => {
      setCopyNotice(null);
    }, 1800);
  }, []);

  const canControl = fullControlActive && peerOnline && !sessionGone;
  const canControlRef = useRef(canControl);
  canControlRef.current = canControl;

  const effectiveKind = meta?.activeAgent ?? meta?.agentKind ?? "shell";
  const effectiveKindRef = useRef(effectiveKind);
  effectiveKindRef.current = effectiveKind;
  const promptEditSeqRef = useRef(0);
  const agentTheme = useMemo(
    () => getAgentTheme(effectiveKind, false, themePreference, colorMode),
    [effectiveKind, themePreference, colorMode],
  );

  const fontFamilyRef = useRef(fontFamily);
  fontFamilyRef.current = fontFamily;
  const fontSizeRef = useRef(fontSize);
  fontSizeRef.current = fontSize;
  const gridSizeRef = useRef(gridSize);
  gridSizeRef.current = gridSize;
  const agentThemeRef = useRef(agentTheme);
  agentThemeRef.current = agentTheme;

  const appliedFontRef = useRef({ fontFamily, fontSize });
  const appliedGridRef = useRef({ cols: initialCols, rows: initialRows });
  const appliedThemeRef = useRef(agentTheme);
  const appliedCanControlRef = useRef(canControl);

  const updateTermPixels = useCallback(
    (term: Terminal, cols: number, rows: number, currentFontSize: number) => {
      const next = measureTerminalPixels(term, cols, rows, currentFontSize);
      setTermPixels((prev) =>
        prev.w === next.w &&
        prev.h === next.h &&
        prev.screenW === next.screenW &&
        prev.screenH === next.screenH
          ? prev
          : next,
      );
    },
    [],
  );

  // Track available viewport space for scaling
  useEffect(() => {
    const el = measureRef.current;
    if (!el) return;

    const updateAvail = () => {
      const w = el.clientWidth;
      const h = el.clientHeight;
      setAvailSize((prev) => (prev.w === w && prev.h === h ? prev : { w, h }));
    };

    updateAvail();
    const observer = new ResizeObserver(updateAvail);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  // Recompute pixel size when font options change (skip initial mount already applied in new Terminal)
  useLayoutEffect(() => {
    const term = termRef.current;
    if (!term) return;
    if (
      appliedFontRef.current.fontFamily === fontFamily &&
      appliedFontRef.current.fontSize === fontSize
    ) {
      return;
    }
    appliedFontRef.current = { fontFamily, fontSize };
    term.options.fontFamily = fontFamily;
    term.options.fontSize = fontSize;
    const { cols, rows } = gridSizeRef.current;
    updateTermPixels(term, cols, rows, fontSize);
    const raf = window.requestAnimationFrame(() => {
      if (termRef.current === term) {
        updateTermPixels(term, gridSizeRef.current.cols, gridSizeRef.current.rows, fontSize);
      }
    });
    return () => window.cancelAnimationFrame(raf);
  }, [fontFamily, fontSize, updateTermPixels]);

  // Recompute pixel size when remote grid cols/rows change
  useLayoutEffect(() => {
    const term = termRef.current;
    if (!term) return;
    if (
      appliedGridRef.current.cols === gridSize.cols &&
      appliedGridRef.current.rows === gridSize.rows
    ) {
      return;
    }
    appliedGridRef.current = { cols: gridSize.cols, rows: gridSize.rows };
    updateTermPixels(term, gridSize.cols, gridSize.rows, fontSizeRef.current);
    const raf = window.requestAnimationFrame(() => {
      if (termRef.current === term) {
        updateTermPixels(term, gridSize.cols, gridSize.rows, fontSizeRef.current);
      }
    });
    return () => window.cancelAnimationFrame(raf);
  }, [gridSize.cols, gridSize.rows, updateTermPixels]);

  // Update theme live without remounting
  useEffect(() => {
    const term = termRef.current;
    if (!term) return;
    if (appliedThemeRef.current === agentTheme) return;
    appliedThemeRef.current = agentTheme;
    const isLight = agentTheme.mode === "light";
    term.options.minimumContrastRatio = isLight ? 7.5 : 1;
    term.options.fontWeight = isLight ? "500" : "400";
    term.options.theme = agentTheme.xterm;
    term.refresh(0, Math.max(0, term.rows - 1));
  }, [agentTheme]);

  // Toggle interactive keyboard control instantaneously without remounting xterm
  useEffect(() => {
    const term = termRef.current;
    if (!term) return;
    if (appliedCanControlRef.current === canControl) return;
    appliedCanControlRef.current = canControl;
    term.options.disableStdin = !canControl;
    term.options.cursorBlink = canControl;
    if (!canControl) {
      setInputError(null);
    }
  }, [canControl]);

  // Mount xterm (interactive when mutual Control total is active, read-only otherwise),
  // subscribe to remote stream, unsubscribe on unmount/change
  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;

    let disposed = false;
    let unlistenSnapshot: (() => void) | undefined;
    let unlistenOutput: (() => void) | undefined;
    let unlistenResize: (() => void) | undefined;
    let unlistenGone: (() => void) | undefined;

    const initFontFamily = fontFamilyRef.current;
    const initFontSize = fontSizeRef.current;
    const initTheme = agentThemeRef.current;
    const initCanControl = canControlRef.current;

    appliedFontRef.current = { fontFamily: initFontFamily, fontSize: initFontSize };
    appliedGridRef.current = { cols: initialCols, rows: initialRows };
    appliedThemeRef.current = initTheme;
    appliedCanControlRef.current = initCanControl;

    setConnecting(true);
    setSubscribeError(null);
    setSessionGone(false);
    setInputError(null);
    setGridSize({ cols: initialCols, rows: initialRows });

    let activeTerm: Terminal | null = null;
    const hasSelection = () => activeTerm?.hasSelection() ?? false;
    const handleLinkClick = (event: MouseEvent, uri: string) => {
      openLinkFromClick(event, uri, hasSelection);
    };

    const isLight = initTheme.mode === "light";
    const term = new Terminal({
      disableStdin: !initCanControl,
      theme: initTheme.xterm,
      allowTransparency: false,
      minimumContrastRatio: isLight ? 7.5 : 1,
      cursorBlink: initCanControl,
      cursorStyle: "bar",
      scrollback: 3000,
      allowProposedApi: true,
      fontFamily: initFontFamily,
      fontSize: initFontSize,
      fontWeight: isLight ? "500" : "400",
      fontWeightBold: "700",
      lineHeight: 1.24,
      letterSpacing: 0,
      tabStopWidth: 4,
      linkHandler: { activate: handleLinkClick },
      cols: initialCols,
      rows: initialRows,
    });
    activeTerm = term;

    const unicode11 = new Unicode11Addon();
    term.loadAddon(new WebLinksAddon(handleLinkClick));
    term.loadAddon(unicode11);
    term.unicode.activeVersion = "11";

    const sendRemoteInput = (data: string) => {
      if (!canControlRef.current) return;
      void veloxApi.sendTeamInput(peer, sessionId, data).catch((err) => {
        if (!disposed) {
          setInputError(
            getErrorMessage(err, t("remote.err.input")),
          );
        }
      });
    };

    term.attachCustomKeyEventHandler((ev: KeyboardEvent) => {
      if (ev.type !== "keydown") return true;
      const key = ev.key.toLowerCase();
      const isKeyC = key === "c" || ev.code === "KeyC";

      if (ev.ctrlKey && ev.shiftKey && !ev.altKey && isKeyC) {
        const selection = term.getSelection();
        if (selection) {
          ev.preventDefault();
          void copyTextToClipboard(selection).then((ok) => {
            if (!disposed && ok) showCopyNotice(formatCopiedNotice(selection));
          });
        }
        return false;
      }

      if (ev.ctrlKey && !ev.shiftKey && !ev.altKey && isKeyC) {
        const selection = term.getSelection();
        if (selection) {
          ev.preventDefault();
          void copyTextToClipboard(selection).then((ok) => {
            if (!disposed && ok) showCopyNotice(formatCopiedNotice(selection));
          });
          term.clearSelection();
          return false;
        }
        promptEditSeqRef.current += 1;
        // Without a selection: send SIGINT (\x03) only when Control total is active
        return canControlRef.current;
      }

      if (!canControlRef.current) {
        return false;
      }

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
          sendRemoteInput,
          effectiveKindRef.current,
          () => disposed || !canControlRef.current || promptEditSeqRef.current !== seq,
        );
        if (handled) {
          ev.preventDefault();
          return false;
        }
      }

      if (ev.key !== "Shift" && ev.key !== "Control" && ev.key !== "Alt" && ev.key !== "Meta") {
        promptEditSeqRef.current += 1;
      }

      // Let browser fire native paste (xterm sends pasted text to onData)
      if (ev.ctrlKey && !ev.altKey && key === "v") {
        return false;
      }

      // Preserve Velox global shortcuts (handled by App window listener)
      if (isVeloxGlobalShortcut(ev)) {
        return false;
      }

      return true;
    });

    const dataDisposable = term.onData((data) => {
      sendRemoteInput(data);
    });

    term.open(host);
    termRef.current = term;

    const detachSelectionCopy = attachTerminalSelectionCopy(
      term,
      host,
      showCopyNotice,
      {
        onSingleClick: (coords) => {
          // A link click schedules the dialog on mouseup before this listener runs.
          if (isLinkClickPending()) return true;
          if (!canControlRef.current) return false;
          const seq = ++promptEditSeqRef.current;
          const targetBufY = term.buffer.active.viewportY + coords.row;
          return movePromptCursorToClick(
            term,
            sendRemoteInput,
            effectiveKindRef.current,
            targetBufY,
            coords.col,
            () => disposed || !canControlRef.current || promptEditSeqRef.current !== seq,
          );
        },
      },
    );

    updateTermPixels(term, initialCols, initialRows, initFontSize);

    let hasSnapshot = false;
    let streamGen = -1;
    let writtenEnd = 0;
    const pending: TeamPtyOutputEvent[] = [];

    // Coalesce high-frequency remote PTY bursts into one xterm.write() per animation frame,
    // while writing the first chunk immediately (0 ms latency).
    const writeQueue: Uint8Array[] = [];
    let flushRaf: number | null = null;
    let webglRaf: number | null = null;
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
      term.write(concatBytes(writeQueue.splice(0)));
    };

    const enqueueWrite = (bytes: Uint8Array) => {
      if (bytes.length === 0) return;
      const now = performance.now();
      if (flushRaf === null && writeQueue.length === 0 && now - lastImmediateWrite > 14) {
        lastImmediateWrite = now;
        term.write(bytes);
        return;
      }
      writeQueue.push(bytes);
      if (flushRaf === null) {
        flushRaf = window.requestAnimationFrame(flushWriteQueue);
      }
    };

    const applyOutputChunk = (ev: TeamPtyOutputEvent) => {
      if (ev.generation < streamGen) return;
      if (ev.generation !== streamGen) {
        streamGen = ev.generation;
        writtenEnd = 0;
      }
      if (ev.endOffset <= writtenEnd) return;
      let bytes = decodeBase64ToBytes(ev.dataB64);
      const start = ev.endOffset - bytes.length;
      if (start < writtenEnd) {
        bytes = bytes.subarray(writtenEnd - start);
      }
      writtenEnd = ev.endOffset;
      enqueueWrite(bytes);
    };

    // Start listener registration and remote subscription BEFORE WebGL shader setup so
    // network/cache snapshot delivery never waits on GPU context creation.
    void (async () => {
      try {
        const [uSnap, uOut, uResize, uGone] = await Promise.all([
          veloxApi.onTeamPtySnapshot((ev) => {
            if (disposed || ev.peer !== peer || ev.sessionId !== sessionId) {
              return;
            }
            clearWriteQueue();
            const isResync = hasSnapshot;
            hasSnapshot = true;
            streamGen = ev.generation;
            writtenEnd = ev.endOffset;
            if (isResync) {
              term.reset();
            }
            if (term.cols !== ev.cols || term.rows !== ev.rows) {
              term.resize(ev.cols, ev.rows);
              appliedGridRef.current = { cols: ev.cols, rows: ev.rows };
              setGridSize({ cols: ev.cols, rows: ev.rows });
              updateTermPixels(term, ev.cols, ev.rows, fontSizeRef.current);
            }
            const finishConnect = () => {
              if (!disposed) {
                setConnecting(false);
              }
            };
            if (ev.dataB64) {
              term.write(decodeBase64ToBytes(ev.dataB64), finishConnect);
            } else {
              finishConnect();
            }
            for (const queued of pending.splice(0)) {
              applyOutputChunk(queued);
            }
            setSubscribeError(null);
          }),
          veloxApi.onTeamPtyOutput((ev) => {
            if (disposed || ev.peer !== peer || ev.sessionId !== sessionId) {
              return;
            }
            if (!hasSnapshot) {
              pending.push(ev);
              return;
            }
            applyOutputChunk(ev);
          }),
          veloxApi.onTeamPtyResize((ev) => {
            if (disposed || ev.peer !== peer || ev.sessionId !== sessionId) {
              return;
            }
            if (term.cols !== ev.cols || term.rows !== ev.rows) {
              term.resize(ev.cols, ev.rows);
              appliedGridRef.current = { cols: ev.cols, rows: ev.rows };
              setGridSize({ cols: ev.cols, rows: ev.rows });
              updateTermPixels(term, ev.cols, ev.rows, fontSizeRef.current);
            }
          }),
          veloxApi.onTeamSessionGone((ev) => {
            if (disposed || ev.peer !== peer || ev.sessionId !== sessionId) {
              return;
            }
            setSessionGone(true);
            setConnecting(false);
          }),
        ]);

        if (disposed) {
          uSnap();
          uOut();
          uResize();
          uGone();
          return;
        }
        unlistenSnapshot = uSnap;
        unlistenOutput = uOut;
        unlistenResize = uResize;
        unlistenGone = uGone;
      } catch (err) {
        if (!disposed) {
          setSubscribeError(
            getErrorMessage(err, t("remote.err.listen")),
          );
          setConnecting(false);
        }
        return;
      }

      try {
        await veloxApi.teamSubscribe(peer, sessionId);
      } catch (err) {
        if (!disposed) {
          setSubscribeError(
            getErrorMessage(err, t("remote.err.connect", { peer })),
          );
          setConnecting(false);
        }
      }
    })();

    // Defer WebGL addon creation to the next frame so it overlaps with subscription RTT
    // rather than stalling initial paint.
    webglRaf = window.requestAnimationFrame(() => {
      webglRaf = null;
      if (disposed) return;
      void import("@xterm/addon-webgl")
        .then(({ WebglAddon }) => {
          if (disposed) return;
          const addon = new WebglAddon();
          addon.onContextLoss(() => {
            addon.dispose();
            if (webglRef.current === addon) webglRef.current = null;
          });
          term.loadAddon(addon);
          webglRef.current = addon;
          updateTermPixels(term, term.cols, term.rows, fontSizeRef.current);
        })
        .catch(() => {
          webglRef.current = null;
        });
    });

    return () => {
      disposed = true;
      promptEditSeqRef.current += 1;
      clearWriteQueue();
      if (webglRaf !== null) {
        window.cancelAnimationFrame(webglRaf);
        webglRaf = null;
      }
      unlistenSnapshot?.();
      unlistenOutput?.();
      unlistenResize?.();
      unlistenGone?.();
      detachSelectionCopy();
      cancelPendingLinkClick(hasSelection);
      dataDisposable.dispose();
      window.clearTimeout(copyNoticeTimerRef.current);
      setCopyNotice(null);
      void veloxApi.teamUnsubscribe(peer, sessionId).catch(() => {});
      webglRef.current?.dispose();
      webglRef.current = null;
      term.dispose();
      termRef.current = null;
    };
    // Mount/subscribe lifecycle is tied strictly to target (peer, sessionId) and explicit retry
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [peer, sessionId, retryNonce]);

  // Find in terminal (shortcut / Command Palette) for the mirrored terminal.
  useEffect(
    () =>
      onTerminalSearchRequest(REMOTE_TERMINAL_SEARCH_ID, () => {
        if (!termRef.current) return;
        setSearch((prev) => ({ seq: (prev?.seq ?? 0) + 1 }));
      }),
    [],
  );

  // A new target (or a retry) builds a new terminal: the old search goes with it.
  useEffect(() => {
    setSearch(null);
  }, [peer, sessionId, retryNonce]);

  const closeSearch = useCallback((refocusTerminal: boolean) => {
    setSearch(null);
    if (refocusTerminal) termRef.current?.focus();
  }, []);

  // Reset draft & error when switching target
  useEffect(() => {
    setTaskText("");
    setSendError(null);
    if (textareaRef.current) {
      textareaRef.current.style.height = "48px";
    }
  }, [peer, sessionId]);

  const handleContextMenu = useCallback(
    (e: React.MouseEvent<HTMLDivElement>) => {
      e.preventDefault();
      const term = termRef.current;
      if (!term) return;
      const selection = term.getSelection();
      if (selection) {
        void copyTextToClipboard(selection).then((ok) => {
          if (ok) showCopyNotice(formatCopiedNotice(selection));
        });
        term.clearSelection();
      } else if (canControlRef.current) {
        void navigator.clipboard
          .readText()
          .then((text) => {
            if (text && canControlRef.current) term.paste(text);
          })
          .catch(() => {});
      }
    },
    [showCopyNotice],
  );

  const adjustTextareaHeight = (el: HTMLTextAreaElement) => {
    el.style.height = "auto";
    const clamped = Math.min(136, Math.max(48, el.scrollHeight));
    el.style.height = `${clamped}px`;
  };

  const handleSend = useCallback(async () => {
    const trimmed = taskText.trim();
    if (!trimmed || sending || !peerOnline || sessionGone) return;
    setSending(true);
    setSendError(null);
    try {
      await onSendTask(peer, sessionId, trimmed);
      setTaskText("");
      if (textareaRef.current) {
        textareaRef.current.style.height = "48px";
      }
    } catch (err) {
      setSendError(getErrorMessage(err, t("remote.err.sendTask")));
    } finally {
      setSending(false);
    }
  }, [taskText, sending, peerOnline, sessionGone, onSendTask, peer, sessionId]);

  const newestTicket = useMemo(
    () =>
      tasks.find(
        (t) =>
          t.direction === "outgoing" &&
          t.peer === peer &&
          t.sessionId === sessionId,
      ) ?? null,
    [tasks, peer, sessionId],
  );

  const ticketStatus = newestTicket
    ? formatTicketStatus(newestTicket, peer)
    : null;

  const scale =
    availSize.w > 0 && availSize.h > 0
      ? Math.min(1, availSize.w / termPixels.w, availSize.h / termPixels.h)
      : 1;
  const scaledW = Math.max(1, Math.floor(termPixels.w * scale));
  const scaledH = Math.max(1, Math.floor(termPixels.h * scale));

  const displayTitle = meta?.title ?? sessionId;
  const statusLabel = !peerOnline
    ? t("remote.status.offline")
    : sessionGone
      ? t("remote.status.ended")
      : t(`remote.status.${meta?.status ?? "running"}`);

  return (
    <div className="relative z-10 h-full w-full flex flex-col bg-[var(--velox-canvas)] overflow-hidden">
      {/* Header strip */}
      <div className="h-9 shrink-0 px-3 border-b border-[var(--velox-border-subtle)] bg-[var(--velox-surface)]/80 flex items-center justify-between gap-3">
        <div className="flex items-center gap-2 min-w-0">
          <button
            type="button"
            onClick={onBack}
            title={t("remote.back.aria")}
            aria-label={t("remote.back.aria")}
            className="h-6 w-6 flex items-center justify-center rounded text-[var(--velox-ink-muted)] hover:text-[var(--velox-ink)] hover:bg-[var(--velox-hover)] transition-colors cursor-pointer shrink-0"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
          </button>

          <span
            title={peerOnline && !sessionGone ? t("remote.live") : statusLabel}
            className={`w-2 h-2 rounded-full shrink-0 ${
              sessionGone
                ? "bg-rose-500"
                : peerOnline
                  ? "bg-emerald-500"
                  : "bg-[var(--velox-ink-faint)]"
            }`}
          />

          <AgentIcon
            kind={effectiveKind}
            className="w-4 h-4 shrink-0"
            active={peerOnline && !sessionGone}
            blocked={meta?.status === "blocked"}
          />

          <div className="flex items-center gap-1.5 min-w-0 text-[12.5px] font-medium">
            <span className="shrink-0" style={{ color: "var(--velox-peer-text)" }}>
              {peer}
            </span>
            <span className="text-[var(--velox-ink-muted)] shrink-0">·</span>
            <span className="text-[var(--velox-ink)] truncate">
              {displayTitle}
            </span>
          </div>

          <span className="shrink-0 inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-[var(--velox-tint-subtle)] border border-[var(--velox-border-subtle)] text-[11px] text-[var(--velox-ink-secondary)]">
            <span
              className={`w-1.5 h-1.5 rounded-full ${
                !peerOnline || sessionGone
                  ? "bg-[var(--velox-ink-faint)]"
                  : getSessionStatusDotClass(meta?.status ?? "running")
              }`}
            />
            <span>{statusLabel}</span>
          </span>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <span className="text-[11px] font-mono tabular-nums text-[var(--velox-ink-muted)] hidden sm:inline">
            {gridSize.cols}×{gridSize.rows}
          </span>
          {canControl ? (
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-amber-500/18 border border-amber-500/40 text-[11px] font-medium text-[var(--velox-warning-text-strong)]">
              <ShieldAlert className="w-3 h-3 text-[var(--velox-warning-text)]" />
              <span>{t("team.fullControl")}</span>
            </span>
          ) : (
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-[var(--velox-tint-subtle)] border border-[var(--velox-border)] text-[11px] text-[var(--velox-ink-secondary)]">
              <Eye className="w-3 h-3 text-[var(--velox-ink-muted)]" />
              <span>{t("remote.readOnly")}</span>
            </span>
          )}
        </div>
      </div>

      {/* Scaled terminal mirror viewport */}
      <div className="flex-1 min-h-0 p-2 relative overflow-hidden flex flex-col">
        <div
          ref={measureRef}
          className="flex-1 min-h-0 w-full relative flex items-center justify-center overflow-hidden"
        >
          <div
            style={{
              width: `${scaledW}px`,
              height: `${scaledH}px`,
              position: "relative",
            }}
            className="rounded-lg overflow-hidden border border-[var(--velox-border)] shadow-inner"
          >
            <div
              ref={hostRef}
              onContextMenu={handleContextMenu}
              className="velox-remote-xterm"
              style={
                {
                  width: `${termPixels.w}px`,
                  height: `${termPixels.h}px`,
                  transform: `scale(${scale})`,
                  transformOrigin: "top left",
                  "--velox-term-bg": agentTheme.background,
                  "--velox-remote-screen-w": `${termPixels.screenW}px`,
                  "--velox-remote-screen-h": `${termPixels.screenH}px`,
                } as React.CSSProperties
              }
            />
          </div>

          {search && termRef.current && (
            <Suspense fallback={null}>
              <TerminalSearchBar
                term={termRef.current}
                mode={agentTheme.mode}
                focusRequest={search.seq}
                onClose={closeSearch}
              />
            </Suspense>
          )}

          {copyNotice && (
            <div
              key={copyNotice.seq}
              role="status"
              className={`pointer-events-none absolute right-3.5 ${search ? "top-12" : "top-3"} max-w-[80%] px-3 py-1.5 rounded-lg bg-[var(--velox-elevated)]/95 border border-[var(--velox-border-strong)] text-[12px] text-[var(--velox-ink)] shadow-[var(--velox-shadow-toast)] animate-velox-toast-in`}
            >
              {copyNotice.message}
            </div>
          )}

          {/* Loading overlay */}
          {connecting && !subscribeError && !sessionGone && (
            <div className="absolute inset-0 flex items-center justify-center bg-[var(--velox-canvas)]/85 backdrop-blur-[1px]">
              <div className="flex items-center gap-2.5 px-4 py-2.5 rounded-xl bg-[var(--velox-elevated)] border border-[var(--velox-border)] text-[12.5px] text-[var(--velox-ink)] shadow-[var(--velox-shadow-popover)]">
                <Loader2 className="w-4 h-4 animate-spin text-[var(--velox-accent-soft)]" />
                <span>{t("remote.connecting", { peer })}</span>
              </div>
            </div>
          )}

          {/* Subscribe error overlay */}
          {subscribeError && !sessionGone && (
            <div className="absolute inset-0 flex items-center justify-center bg-[var(--velox-canvas)]/85 p-6">
              <div className="w-full max-w-[360px] rounded-xl bg-[var(--velox-elevated)] border border-rose-500/28 p-5 text-center shadow-[var(--velox-shadow-popover)] space-y-3">
                <AlertCircle className="w-6 h-6 text-rose-500 mx-auto" />
                <div className="space-y-1">
                  <div className="text-[13px] font-medium text-[var(--velox-ink)]">
                    {t("remote.mirrorError")}
                  </div>
                  <div className="text-[12px] text-[var(--velox-danger-text)] break-words">
                    {subscribeError}
                  </div>
                </div>
                <div className="flex items-center justify-center gap-2 pt-1">
                  <button
                    type="button"
                    onClick={onBack}
                    className="h-8 px-3 rounded-lg bg-[var(--velox-surface)] hover:bg-[var(--velox-hover)] border border-[var(--velox-border)] text-[12px] text-[var(--velox-ink-secondary)] cursor-pointer"
                  >
                    {t("remote.goBack")}
                  </button>
                  <button
                    type="button"
                    onClick={() => setRetryNonce((n) => n + 1)}
                    className="h-8 px-3 rounded-lg bg-[var(--velox-accent)]/15 hover:bg-[var(--velox-accent)]/25 border border-[var(--velox-accent)]/30 text-[12px] font-medium text-[var(--velox-accent-soft)] inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <RefreshCw className="w-3.5 h-3.5" />
                    <span>{t("remote.retry")}</span>
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* Sleeping shared session hint (under Control total, sending a task or typing wakes it) */}
          {meta?.status === "sleeping" && !connecting && !subscribeError && !sessionGone && (
            <div className="pointer-events-none absolute top-3 left-1/2 -translate-x-1/2 px-3.5 py-1.5 rounded-full bg-[var(--velox-elevated)]/95 border border-[var(--velox-border-strong)] text-[11.5px] text-[var(--velox-ink-secondary)] inline-flex items-center gap-2 shadow-[var(--velox-shadow-toast)]">
              <Moon className="w-3.5 h-3.5 text-[var(--velox-warning-text)] shrink-0" />
              <span>{t("remote.sleepingHint")}</span>
            </div>
          )}

          {/* Session gone overlay */}
          {sessionGone && (
            <div className="absolute inset-0 flex items-center justify-center bg-[var(--velox-canvas)]/88 backdrop-blur-[1px] p-6">
              <div className="w-full max-w-[340px] rounded-xl bg-[var(--velox-elevated)] border border-[var(--velox-border)] p-5 text-center shadow-[var(--velox-shadow-popover)] space-y-3">
                <div className="text-[13.5px] font-medium text-[var(--velox-ink)]">
                  {t("remote.gone.title")}
                </div>
                <p className="text-[12px] text-[var(--velox-ink-muted)]">
                  {t("remote.gone.desc", { peer })}
                </p>
                <button
                  type="button"
                  onClick={onBack}
                  className="h-8 px-4 rounded-lg bg-[var(--velox-accent)] hover:brightness-110 text-[var(--velox-accent-fg)] text-[12px] font-semibold cursor-pointer"
                >
                  {t("remote.goBack")}
                </button>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Send a task bar */}
      <div className="shrink-0 border-t border-[var(--velox-border-subtle)] bg-[var(--velox-surface)]/90 px-3.5 py-2.5 space-y-1.5">
        {!peerOnline && !sessionGone && (
          <div className="flex items-center gap-1.5 text-[11.5px] text-[var(--velox-warning-text)]">
            <WifiOff className="w-3.5 h-3.5 shrink-0" />
            <span>{t("remote.offlineBanner", { peer })}</span>
          </div>
        )}

        <div className="flex items-end gap-2">
          <textarea
            ref={textareaRef}
            rows={2}
            value={taskText}
            disabled={!peerOnline || sessionGone || sending}
            placeholder={
              peerOnline
                ? t("remote.task.placeholder", { peer, title: displayTitle })
                : t("remote.task.offlinePlaceholder", { peer })
            }
            onChange={(e) => {
              setTaskText(e.target.value);
              adjustTextareaHeight(e.target);
            }}
            onKeyDown={(e) => {
              if (e.ctrlKey && e.key === "Enter") {
                e.preventDefault();
                e.stopPropagation();
                void handleSend();
              }
            }}
            className="flex-1 min-h-[48px] max-h-[136px] resize-none rounded-lg bg-[var(--velox-canvas)] border border-[var(--velox-border)] px-3 py-2 text-[12.5px] font-mono text-[var(--velox-ink)] placeholder:text-[var(--velox-ink-muted)] outline-none focus:border-[var(--velox-accent)]/60 disabled:opacity-50 disabled:cursor-not-allowed"
          />
          <button
            type="button"
            disabled={
              !peerOnline || sessionGone || sending || taskText.trim().length === 0
            }
            onClick={() => void handleSend()}
            title={t("remote.task.sendTooltip")}
            className="h-9 px-3.5 rounded-lg bg-[var(--velox-accent)] hover:brightness-110 disabled:opacity-45 disabled:cursor-not-allowed text-[var(--velox-accent-fg)] text-[12.5px] font-semibold inline-flex items-center gap-1.5 transition-colors cursor-pointer shrink-0"
          >
            {sending ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Send className="w-3.5 h-3.5" />
            )}
            <span>{t("remote.task.send")}</span>
          </button>
        </div>

        <div className="flex items-center justify-between gap-3 text-[11px]">
          <span className="text-[var(--velox-ink-muted)]">
            {canControl
              ? t("remote.footer.fullControl")
              : t("remote.footer.review")}{" "}
            <span className="hidden sm:inline text-[var(--velox-ink-faint)]">
              {t("remote.footer.shortcut")}
            </span>
          </span>

          <div className="min-w-0 truncate">
            {sendError || inputError ? (
              <span className="text-[var(--velox-danger-text)]">{sendError ?? inputError}</span>
            ) : ticketStatus ? (
              <span className={ticketStatus.toneClass}>{ticketStatus.text}</span>
            ) : null}
          </div>
        </div>
      </div>
    </div>
  );
});
