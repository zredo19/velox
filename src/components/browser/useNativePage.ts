import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import { browserApi, type BrowserNotice, type BrowserState, type PageLayout } from "../../lib/browserApi";
import { isCovered, OVERLAY_SELECTOR, toPhysicalBounds } from "../../lib/browserLayout";

/** Menus appear at most this long under the page; also caps the work while the DOM is busy. */
const OVERLAY_CHECK_MS = 50;

const HIDDEN: PageLayout = { x: 0, y: 0, width: 0, height: 0, visible: false, suspend: true };

function measure(host: HTMLElement | null, hidden: boolean): PageLayout {
  if (!host || hidden) return HIDDEN;
  const box = host.getBoundingClientRect();
  const overlays = Array.from(document.querySelectorAll(OVERLAY_SELECTOR), (el) =>
    el.getBoundingClientRect(),
  );
  return {
    ...toPhysicalBounds(box, window.devicePixelRatio),
    visible: box.width > 1 && box.height > 1 && !isCovered(box, overlays),
    suspend: false,
  };
}

/**
 * The page is a native window above the UI: this keeps it glued to `hostRef`, hides it under
 * menus and dialogs, and destroys it on unmount. Nothing is observed while `hidden`.
 */
export function useNativePage(hostRef: RefObject<HTMLElement | null>, hidden: boolean) {
  const [isOpen, setIsOpen] = useState(false);
  const [state, setState] = useState<BrowserState | null>(null);
  const [notice, setNotice] = useState<BrowserNotice | null>(null);
  const aliveRef = useRef(false);
  const hiddenRef = useRef(hidden);
  hiddenRef.current = hidden;

  // Layout calls are asynchronous and could overtake each other: one at a time, latest wins.
  const queueRef = useRef<{ sent: string; next: PageLayout | null; busy: boolean }>({
    sent: "",
    next: null,
    busy: false,
  });
  const push = useCallback((layout: PageLayout) => {
    const queue = queueRef.current;
    queue.next = layout;
    if (queue.busy) return;
    queue.busy = true;
    void (async () => {
      while (queue.next) {
        const next = queue.next;
        queue.next = null;
        const key = JSON.stringify(next);
        if (key === queue.sent) continue;
        queue.sent = key;
        await browserApi.layout(next).catch(() => {
          queue.sent = "";
        });
      }
      queue.busy = false;
    })();
  }, []);

  useEffect(() => {
    aliveRef.current = true;
    const unlisten = [
      browserApi.onState(setState),
      browserApi.onNotice(setNotice),
      browserApi.onClosed(() => {
        setIsOpen(false);
        setState(null);
      }),
    ];
    return () => {
      aliveRef.current = false;
      for (const off of unlisten) void off.then((fn) => fn()).catch(() => {});
      void browserApi.close().catch(() => {});
    };
  }, []);

  useEffect(() => {
    if (!isOpen) return;
    push(measure(hostRef.current, hidden));
    const host = hostRef.current;
    if (hidden || !host) return;

    let timer: number | undefined;
    const update = () => push(measure(host, false));
    const updateSoon = () => {
      timer ??= window.setTimeout(() => {
        timer = undefined;
        update();
      }, OVERLAY_CHECK_MS);
    };
    const resize = new ResizeObserver(update);
    resize.observe(host);
    window.addEventListener("resize", update);
    const overlays = new MutationObserver(updateSoon);
    overlays.observe(document.body, { childList: true, subtree: true });
    return () => {
      window.clearTimeout(timer);
      resize.disconnect();
      overlays.disconnect();
      window.removeEventListener("resize", update);
    };
  }, [hidden, hostRef, isOpen, push]);

  const open = useCallback(
    async (url: string) => {
      setNotice(null);
      queueRef.current.sent = "";
      await browserApi.open(url, measure(hostRef.current, hiddenRef.current));
      // The pane was closed while the webview was starting.
      if (!aliveRef.current) {
        await browserApi.close();
        return;
      }
      setIsOpen(true);
    },
    [hostRef],
  );

  const dismissNotice = useCallback(() => setNotice(null), []);

  return { isOpen, state, notice, dismissNotice, open };
}
