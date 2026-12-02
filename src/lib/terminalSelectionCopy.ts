import type { Terminal } from "@xterm/xterm";

const CLICK_DRAG_THRESHOLD_PX = 4;

interface XtermMouseCoords {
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

/**
 * Formats a concise clipboard confirmation message with Unicode character count
 * (and line count when multiple lines are selected).
 */
export function formatCopiedNotice(text: string): string {
  const normalized = text.replace(/\r\n/g, "\n");
  const chars = [...normalized].length;
  const trimmedTrailingNewline = normalized.endsWith("\n")
    ? normalized.slice(0, -1)
    : normalized;
  const lines = trimmedTrailingNewline ? trimmedTrailingNewline.split("\n").length : 1;
  const charLabel = chars === 1 ? "1 char" : `${chars} chars`;
  if (lines > 1) {
    return `Copied ${charLabel} · ${lines} lines`;
  }
  return `Copied ${charLabel}`;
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
    const binary = atob(cleaned);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    return new TextDecoder("utf-8", { fatal: false }).decode(bytes);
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
export function attachTerminalSelectionCopy(
  term: Terminal,
  container: HTMLElement,
  onCopied: (notice: string) => void,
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
      onCopied(formatCopiedNotice(selection));
    });
  };

  const forwardSingleClickToTui = (upEvent: MouseEvent) => {
    const mouseService = core?._mouseService;
    const coreMouse = core?.coreMouseService;
    const screenEl = core?.screenElement;
    if (!mouseService || !coreMouse || !screenEl || !coreMouse.areMouseEventsActive) {
      return;
    }
    const sourceEv = downEvent ?? upEvent;
    if (sourceEv.ctrlKey) return;
    if (sourceEv.target instanceof Node && !screenEl.contains(sourceEv.target)) {
      return;
    }
    const coords = mouseService.getMouseReportCoords(sourceEv, screenEl);
    if (!coords) return;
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
      !hadSelectionBeforeDown &&
      !currentSelection
    ) {
      forwardSingleClickToTui(ev);
    }

    selectionChangedDuringDrag = false;
    copiedOnMouseUp = false;
    downMoved = false;
    downEvent = null;
  };

  const onWindowBlur = () => {
    mouseDragging = false;
    selectionChangedDuringDrag = false;
    copiedOnMouseUp = false;
    downMoved = false;
    downEvent = null;
  };

  container.addEventListener("mousedown", onContainerMouseDown, true);
  window.addEventListener("mousemove", onWindowMouseMove, true);
  window.addEventListener("mouseup", onWindowMouseUpCapture, true);
  window.addEventListener("mouseup", onWindowMouseUpBubble);
  window.addEventListener("blur", onWindowBlur);

  const selectionDisposable = term.onSelectionChange(() => {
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
    window.removeEventListener("mousemove", onWindowMouseMove, true);
    window.removeEventListener("mouseup", onWindowMouseUpCapture, true);
    window.removeEventListener("mouseup", onWindowMouseUpBubble);
    window.removeEventListener("blur", onWindowBlur);
    selectionDisposable.dispose();
    osc52Disposable.dispose();
  };
}
