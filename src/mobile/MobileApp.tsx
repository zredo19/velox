import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { SessionsView } from "./components/SessionsView.tsx";
import {
  MobileConnection,
  clearStoredAuth,
  loadStoredAuth,
  type ConnectionSnapshot,
} from "./connection.ts";
import type { AttentionRecord } from "./helpers.ts";
import { useMobileT } from "./i18n.ts";
import { createMockSocketFactory } from "./mockServer.ts";
import type { MobileSession } from "./protocol.ts";

const SessionView = lazy(() => import("./components/SessionView.tsx"));

export function MobileApp() {
  const t = useMobileT();
  const isMock = useMemo(() => {
    const params = new URLSearchParams(window.location.search);
    return params.get("mock") === "1";
  }, []);

  const connRef = useRef<MobileConnection | null>(null);
  const [connSnap, setConnSnap] = useState<ConnectionSnapshot>({
    state: "disconnected",
    machineName: isMock ? "PC-DIP" : "Velox",
    lastError: null,
    protocol: null,
    reconnectAttempt: 0,
  });
  const [sessions, setSessions] = useState<MobileSession[]>([]);
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null);
  const [unreadAttention, setUnreadAttention] = useState<Map<string, AttentionRecord>>(
    () => new Map(),
  );

  useEffect(() => {
    const stored = loadStoredAuth();
    const conn = new MobileConnection({
      createSocket: isMock ? createMockSocketFactory() : undefined,
      initialMachineName: stored?.machineName ?? (isMock ? "PC-DIP" : "Velox"),
    });
    connRef.current = conn;
    const offState = conn.onStateChange(setConnSnap);
    const offMsg = conn.onMessage((msg) => {
      if (msg.type === "sessions") {
        setSessions(msg.sessions);
      } else if (msg.type === "attention") {
        setUnreadAttention((prev) => {
          const next = new Map(prev);
          next.set(msg.sessionId, {
            sessionId: msg.sessionId,
            kind: msg.kind,
            title: msg.title,
            at: Date.now(),
          });
          return next;
        });
      }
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
      connRef.current = null;
    };
  }, [isMock]);

  const activeSession = useMemo(
    () => sessions.find((s) => s.id === activeSessionId) ?? null,
    [sessions, activeSessionId],
  );

  const handleSelectSession = useCallback((session: MobileSession) => {
    setActiveSessionId(session.id);
    setUnreadAttention((prev) => {
      if (!prev.has(session.id)) return prev;
      const next = new Map(prev);
      next.delete(session.id);
      return next;
    });
  }, []);

  const handleBack = useCallback(() => {
    setActiveSessionId(null);
  }, []);

  const handleRefresh = useCallback(() => {
    connRef.current?.forceReconnect();
  }, []);

  const handleUnpair = useCallback(() => {
    clearStoredAuth();
    setActiveSessionId(null);
    connRef.current?.disconnect();
  }, []);

  if (activeSession && connRef.current) {
    return (
      <Suspense
        fallback={
          <div className="h-full w-full flex items-center justify-center bg-[var(--velox-canvas)] text-[15px] text-[var(--velox-ink-secondary)]">
            {t("session.connecting")}
          </div>
        }
      >
        <SessionView
          session={activeSession}
          conn={connRef.current}
          connSnap={connSnap}
          onBack={handleBack}
        />
      </Suspense>
    );
  }

  return (
    <SessionsView
      conn={connSnap}
      sessions={sessions}
      unreadAttention={unreadAttention}
      isMock={isMock}
      canEnableNotifications={false}
      notificationsEnabled={false}
      onEnableNotifications={() => {}}
      onSelectSession={handleSelectSession}
      onOpenNewSession={() => {}}
      onRefresh={handleRefresh}
      onUnpair={handleUnpair}
    />
  );
}
