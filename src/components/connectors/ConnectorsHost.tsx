import { lazy, Suspense, useCallback, useEffect, useState } from "react";
import { isConnectorsShortcut, OPEN_CONNECTORS_EVENT } from "../../lib/connectors";

const ConnectorsPanel = lazy(() =>
  import("./ConnectorsPanel").then((m) => ({ default: m.ConnectorsPanel })),
);

/**
 * Mounted once by App. Opens the Connectors panel on Ctrl+Shift+K or on the
 * `velox:open-connectors` window event (Command Palette, future buttons). The panel code is
 * loaded only the first time it opens.
 */
export function ConnectorsHost() {
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);

  useEffect(() => {
    const onOpen = () => setOpen(true);
    const onKeyDown = (e: KeyboardEvent) => {
      if (!isConnectorsShortcut(e)) return;
      e.preventDefault();
      setOpen((v) => !v);
    };
    window.addEventListener(OPEN_CONNECTORS_EVENT, onOpen);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener(OPEN_CONNECTORS_EVENT, onOpen);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, []);

  if (!open) return null;
  return (
    <Suspense fallback={null}>
      <ConnectorsPanel onClose={close} />
    </Suspense>
  );
}
