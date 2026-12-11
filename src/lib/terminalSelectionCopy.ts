import type { Terminal } from "@xterm/xterm";
import { format } from "../i18n/core.ts";
import { en } from "../i18n/en.ts";
import { decodeBase64ToBytes } from "./tauri.ts";

const CLICK_DRAG_THRESHOLD_PX = 4;
const utf8Decoder = new TextDecoder("utf-8", { fatal: false });

export interface XtermMouseCoords {
  col: number;
  row: number;
  x: number;
  y: number;
}

interface XtermInternalCore {
  screenElement?: HTMLElement;
  coreMouseService?: {
    areMouseEventsActive: boolean;
    triggerMouseEvent: (event: {
      col: number;
      row: number;
      x: number;
      y: number;
      button: number;
      action: number;
      ctrl?: boolean;
      alt?: boolean;
      shift?: boolean;
    }) => boolean;
  };
  _mouseService?: {
    getMouseReportCoords: (
      event: MouseEvent,
      element: HTMLElement,
    ) => XtermMouseCoords | undefined;
  };
  _selectionService?: {
    shouldForceSelection: (event: MouseEvent) => boolean;
  };
}

function getCore(term: Terminal): XtermInternalCore | undefined {
  return (term as unknown as { _core?: XtermInternalCore })._core;
}

const quietSelectionTerminals = new WeakSet<Terminal>();

/**
 * Runs `fn` without auto-copying the selections it makes. Find-in-terminal selects each match
 * through `term.select`, and that must not overwrite the user's clipboard.
 */
export function withoutSelectionCopy<T>(term: Terminal, fn: () => T): T {
  if (quietSelectionTerminals.has(term)) return fn();
  quietSelectionTerminals.add(term);
  try {
    return fn();
  } finally {
    quietSelectionTerminals.delete(term);
  }
}

export type CopiedNoticeKey =
  | "terminal.copied.one"
  | "terminal.copied.many"
  | "terminal.copied.multiline";

export type CopiedNoticeTranslator = (
  key: CopiedNoticeKey,
  vars?: Record<string, string | number>,
) => string;

const defaultCopiedNoticeT: CopiedNoticeTranslator = (key, vars) => format(en[key], vars);

/**
 * Formats a concise clipboard confirmation message with Unicode character count
 * (and line count when multiple lines are selected).
 */
export function formatCopiedNotice(
  text: string,
  translate: CopiedNoticeTranslator = defaultCopiedNoticeT,
): string {
  const normalized = text.replace(/\r\n/g, "\n");
  const chars = [...normalized].length;
  const trimmedTrailingNewline = normalized.endsWith("\n")
    ? normalized.slice(0, -1)
    : normalized;
  const lines = trimmedTrailingNewline ? trimmedTrailingNewline.split("\n").length : 1;
  if (lines > 1) {
    return translate("terminal.copied.multiline", { chars, lines });
  }
  return chars === 1
    ? translate("terminal.copied.one")
    : translate("terminal.copied.many", { chars });
}

/**
 * Copies text reliably in WebView2 / Chromium: uses the async Clipboard API first and falls back
 * to a temporary offscreen textarea + `execCommand("copy")` if WebView2 rejects the async call.
 */
export async function copyTextToClipboard(text: string): Promise<boolean> {
  if (!text) return false;
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fall through to legacy execCommand copy below.
  }

  const prevActive = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const textarea = document.createElement("textarea");
  textarea.value = text;
  textarea.setAttribute("readonly", "");
  textarea.style.position = "fixed";
  textarea.style.left = "-9999px";
  textarea.style.top = "0";
  textarea.style.opacity = "0";
  document.body.appendChild(textarea);

  let ok = false;
  try {
    textarea.focus({ preventScroll: true });
    textarea.select();
    textarea.setSelectionRange(0, textarea.value.length);
    ok = document.execCommand("copy");
  } catch {
    ok = false;
  } finally {
    document.body.removeChild(textarea);
    prevActive?.focus({ preventScroll: true });
  }
  return ok;
}

function decodeBase64Utf8(b64: string): string | null {
  try {
    const cleaned = b64.replace(/\s+/g, "");
    return utf8Decoder.decode(decodeBase64ToBytes(cleaned));
  } catch {
    return null;
  }
}

/**
 * Enables frictionless select-to-copy across ALL terminal programs — including full-screen TUI
 * agents (Claude Code, Antigravity, OpenCode, vim, tmux) that turn on terminal mouse reporting.
 *
 * - Left-click drag, double-click, and triple-click ALWAYS select text (no Shift needed),
 *   auto-copying on release while keeping the highlight visible so pressing Ctrl+C right after
 *   also copies instead of sending SIGINT.
 * - Wheel scrolling stays routed to the TUI untouched.
 * - Clean single clicks (no drag, no prior selection cleared) are forwarded to mouse-reporting
 *   TUIs so clickable TUI controls continue working.
 * - Hold Alt while clicking/dragging to pass raw mouse events directly to the TUI.
 * - Handles OSC 52 clipboard writes initiated by TUI apps (e.g. Claude Code /copy, tmux, vim).
 */
export interface TerminalSelectionOptions {
  /**
   * Optional handler invoked on clean left single-clicks (no drag, no Alt/Ctrl/Shift).
   * Return `true` when the click was handled (e.g., moving the prompt cursor) to skip
   * forwarding a raw mouse click to mouse-reporting TUIs.
   */
  onSingleClick?: (coords: XtermMouseCoords, event: MouseEvent) => boolean;
  /** Translator for the copy confirmation notice (defaults to English). */
  translate?: CopiedNoticeTranslator;
}

export function attachTerminalSelectionCopy(
  term: Terminal,
  container: HTMLElement,
  onCopied: (notice: string) => void,
  options?: TerminalSelectionOptions,
): () => void {
  let disposed = false;
  const core = getCore(term);

  // Patch xterm's SelectionService so left-button mouse selection is allowed even while a TUI
  // enables DECSET 1000/1002/1003/1006 mouse tracking (Claude Code, Bubble Tea, vim, tmux).
  const selectionService = core?._selectionService;
  const origShouldForceSelection = selectionService?.shouldForceSelection?.bind(selectionService);
  if (selectionService) {
    selectionService.shouldForceSelection = (ev: MouseEvent) => {
      if (ev.button === 0 && !ev.altKey) return true;
      return origShouldForceSelection ? origShouldForceSelection(ev) : ev.shiftKey;
    };
  }

  let mouseDragging = false;
  let selectionChangedDuringDrag = false;
  let copiedOnMouseUp = false;
  let downX = 0;
  let downY = 0;
  let downMoved = false;
  let downDetail = 1;
  let hadSelectionBeforeDown = false;
  let downAltKey = false;
  let downEvent: MouseEvent | null = null;
  let copyRequestSeq = 0;

  const copySelection = (text?: string) => {
    if (disposed) return;
    const selection = text ?? term.getSelection();
    if (!selection) return;
    const seq = ++copyRequestSeq;
    void copyTextToClipboard(selection).then((ok) => {
      if (disposed || !ok || seq !== copyRequestSeq) return;
      onCopied(formatCopiedNotice(selection, options?.translate));
    });
  };

  const getClickCoords = (upEvent: MouseEvent): XtermMouseCoords | null => {
    const mouseService = core?._mouseService;
    const screenEl = core?.screenElement;
    if (!mouseService || !screenEl) return null;
    const sourceEv = downEvent ?? upEvent;
    if (sourceEv.ctrlKey || sourceEv.shiftKey) return null;
    if (sourceEv.target instanceof Node && !screenEl.contains(sourceEv.target)) {
      return null;
    }
    return mouseService.getMouseReportCoords(sourceEv, screenEl) ?? null;
  };

  const forwardSingleClickToTui = (upEvent: MouseEvent, coords: XtermMouseCoords) => {
    const coreMouse = core?.coreMouseService;
    if (!coreMouse || !coreMouse.areMouseEventsActive) {
      return;
    }
    const sourceEv = downEvent ?? upEvent;
    // CoreMouseButton.LEFT = 0, CoreMouseAction.DOWN = 1, CoreMouseAction.UP = 0
    coreMouse.triggerMouseEvent({
      col: coords.col,
      row: coords.row,
      x: coords.x,
      y: coords.y,
      button: 0,
      action: 1,
      ctrl: sourceEv.ctrlKey,
      alt: sourceEv.altKey,
      shift: sourceEv.shiftKey,
    });
    coreMouse.triggerMouseEvent({
      col: coords.col,
      row: coords.row,
      x: coords.x,
      y: coords.y,
      button: 0,
      action: 0,
      ctrl: upEvent.ctrlKey,
      alt: upEvent.altKey,
      shift: upEvent.shiftKey,
    });
  };

  let windowListenersAttached = false;

  const attachWindowListeners = () => {
    if (windowListenersAttached) return;
    windowListenersAttached = true;
    window.addEventListener("mousemove", onWindowMouseMove, true);
    window.addEventListener("mouseup", onWindowMouseUpCapture, true);
    window.addEventListener("mouseup", onWindowMouseUpBubble);
    window.addEventListener("blur", onWindowBlur);
  };

  const detachWindowListeners = () => {
    if (!windowListenersAttached) return;
    windowListenersAttached = false;
    window.removeEventListener("mousemove", onWindowMouseMove, true);
    window.removeEventListener("mouseup", onWindowMouseUpCapture, true);
    window.removeEventListener("mouseup", onWindowMouseUpBubble);
    window.removeEventListener("blur", onWindowBlur);
  };

  const onContainerMouseDown = (ev: MouseEvent) => {
    if (ev.button !== 0) return;
    mouseDragging = true;
    selectionChangedDuringDrag = false;
    copiedOnMouseUp = false;
    downX = ev.clientX;
    downY = ev.clientY;
    downMoved = false;
    downDetail = ev.detail;
    downAltKey = ev.altKey;
    hadSelectionBeforeDown = Boolean(term.getSelection());
    downEvent = ev;
    attachWindowListeners();
  };

  const onWindowMouseMove = (ev: MouseEvent) => {
    if (!mouseDragging || downMoved) return;
    if (Math.hypot(ev.clientX - downX, ev.clientY - downY) >= CLICK_DRAG_THRESHOLD_PX) {
      downMoved = true;
    }
  };

  const onWindowMouseUpCapture = (ev: MouseEvent) => {
    if (ev.button !== 0 || !mouseDragging) return;
    mouseDragging = false;
  };

  const onWindowMouseUpBubble = (ev: MouseEvent) => {
    if (ev.button !== 0) return;
    const currentSelection = term.getSelection();
    const shouldCopy =
      Boolean(currentSelection) &&
      !copiedOnMouseUp &&
      (selectionChangedDuringDrag || downMoved || downDetail >= 2);

    if (shouldCopy) {
      copySelection(currentSelection);
    } else if (
      downEvent &&
      !downAltKey &&
      !downMoved &&
      downDetail === 1 &&
      !currentSelection
    ) {
      const coords = getClickCoords(ev);
      if (coords) {
        const handled = options?.onSingleClick?.(coords, ev) ?? false;
        if (!handled && !hadSelectionBeforeDown) {
          forwardSingleClickToTui(ev, coords);
        }
      }
    }

    selectionChangedDuringDrag = false;
    copiedOnMouseUp = false;
    downMoved = false;
    downEvent = null;
    detachWindowListeners();
  };

  const onWindowBlur = () => {
    mouseDragging = false;
    selectionChangedDuringDrag = false;
    copiedOnMouseUp = false;
    downMoved = false;
    downEvent = null;
    detachWindowListeners();
  };

  container.addEventListener("mousedown", onContainerMouseDown, true);

  const selectionDisposable = term.onSelectionChange(() => {
    if (quietSelectionTerminals.has(term)) return;
    if (mouseDragging) {
      selectionChangedDuringDrag = true;
      return;
    }
    const selection = term.getSelection();
    if (!selection) return;
    copiedOnMouseUp = true;
    copySelection(selection);
  });

  // OSC 52 clipboard write: `\x1b]52;<selection>;<base64>\x07` (used by Claude Code /copy, vim, tmux).
  const osc52Disposable = term.parser.registerOscHandler(52, (data: string) => {
    const sep = data.indexOf(";");
    if (sep === -1) return false;
    const payload = data.slice(sep + 1);
    // Ignore clipboard read queries ("?") for security; handle write payloads.
    if (!payload || payload === "?") return true;
    const decoded = decodeBase64Utf8(payload);
    if (decoded) {
      copySelection(decoded);
    }
    return true;
  });

  return () => {
    disposed = true;
    if (selectionService && origShouldForceSelection) {
      selectionService.shouldForceSelection = origShouldForceSelection;
    }
    container.removeEventListener("mousedown", onContainerMouseDown, true);
    detachWindowListeners();
    selectionDisposable.dispose();
    osc52Disposable.dispose();
  };
}
