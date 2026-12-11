import { useEffect, useMemo, useState } from "react";
import {
  MobileConnection,
  loadStoredAuth,
  type ConnectionSnapshot,
} from "./connection.ts";
import { useMobileT } from "./i18n.ts";
import { createMockSocketFactory } from "./mockServer.ts";
import type { MobileSession } from "./protocol.ts";

export function MobileApp() {
  const t = useMobileT();
  const isMock = useMemo(() => {
    const params = new URLSearchParams(window.location.search);
    return params.get("mock") === "1";
  }, []);

  const [connSnap, setConnSnap] = useState<ConnectionSnapshot>({
    state: "disconnected",
    machineName: "Velox",
    lastError: null,
    protocol: null,
    reconnectAttempt: 0,
  });
  const [sessions, setSessions] = useState<MobileSession[]>([]);

  useEffect(() => {
    const stored = loadStoredAuth();
    const conn = new MobileConnection({
      createSocket: isMock ? createMockSocketFactory() : undefined,
      initialMachineName: stored?.machineName ?? (isMock ? "PC-DIP" : "Velox"),
    });
    const offState = conn.onStateChange(setConnSnap);
    const offMsg = conn.onMessage((msg) => {
      if (msg.type === "sessions") setSessions(msg.sessions);
    });
    if (isMock) {
      conn.connect("mock-token", "PC-DIP");
    } else if (stored) {
      conn.connect(stored.token, stored.machineName);
    }
    return () => {
      offState();
      offMsg();
      conn.dispose();
    };
  }, [isMock]);

  return (
    <div className="h-full w-full flex flex-col bg-[var(--velox-canvas)] text-[var(--velox-ink)] velox-safe-top velox-safe-bottom p-4">
      <div className="text-[18px] font-semibold">
        {t("app.title")} · {connSnap.machineName} ({connSnap.state})
      </div>
      <div className="mt-2 text-[15px] text-[var(--velox-ink-secondary)]">
        {sessions.length} sessions
      </div>
    </div>
  );
}
