import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AttentionBanner } from "./components/AttentionBanner.tsx";
import { MobileSettingsSheet } from "./components/MobileSettingsSheet.tsx";
import { NewSessionSheet } from "./components/NewSessionSheet.tsx";
import { PairView } from "./components/PairView.tsx";
import { SessionsView } from "./components/SessionsView.tsx";
import {
  MobileConnection,
  PairError,
  clearStoredAuth,
  loadStoredAuth,
  pairWithServer,
  saveStoredAuth,
  type ConnectionSnapshot,
  type StoredAuth,
} from "./connection.ts";
import type { AttentionRecord } from "./helpers.ts";
import { mt, useMobileT } from "./i18n.ts";
import {
  defaultDeviceName,
  parsePairHash,
  type MobilePreset,
  type MobileSession,
  type MobileWorkspace,
} from "./protocol.ts";

const SessionView = lazy(() => import("./components/SessionView.tsx"));

function canUseSystemNotifications(): boolean {
  return (
    typeof window !== "undefined" &&
    window.isSecureContext &&
    "Notification" in window
  );
}

export function MobileApp() {
  const t = useMobileT();

  const urlFlags = useMemo(() => {
    const params = new URLSearchParams(window.location.search);
    return {
      isMock: params.get("mock") === "1",
      mockUnpaired: params.get("unpaired") === "1",
      initialSession: params.get("session"),
      initialNewSheet: params.get("new") === "1",
      initialSettings: params.get("settings") === "1",
      hashPairCode: parsePairHash(window.location.hash),
    };
  }, []);

  const [auth, setAuth] = useState<StoredAuth | null>(() => {
    if (urlFlags.hashPairCode) return null;
    if (urlFlags.isMock) {
      return urlFlags.mockUnpaired
        ? null
        : {
            token: "mock0000111122223333444455556666777788889999aaaabbbbccccddddeeee",
            machineName: "PC-DIP",
          };
    }
    return loadStoredAuth();
  });

  const [autoPairing, setAutoPairing] = useState<boolean>(!!urlFlags.hashPairCode);
  const [pairError, setPairError] = useState<string | null>(null);
  const [authExpired, setAuthExpired] = useState(false);

  const connRef = useRef<MobileConnection | null>(null);
  const [connSnap, setConnSnap] = useState<ConnectionSnapshot>({
    state: "disconnected",
    machineName: auth?.machineName ?? "Velox",
    lastError: null,
    protocol: null,
    reconnectAttempt: 0,
  });

  const [sessions, setSessions] = useState<MobileSession[]>([]);
  const [presets, setPresets] = useState<MobilePreset[]>([]);
  const [workspaces, setWorkspaces] = useState<MobileWorkspace[]>([]);
  const [activeSessionId, setActiveSessionId] = useState<string | null>(urlFlags.initialSession);
  const [pendingOpenId, setPendingOpenId] = useState<string | null>(null);
  const [newSheetOpen, setNewSheetOpen] = useState<boolean>(urlFlags.initialNewSheet);
  const [settingsOpen, setSettingsOpen] = useState<boolean>(urlFlags.initialSettings);
  const [unreadAttention, setUnreadAttention] = useState<Map<string, AttentionRecord>>(
    () => new Map(),
  );
  const [bannerAlert, setBannerAlert] = useState<AttentionRecord | null>(null);
  const [notifyPerm, setNotifyPerm] = useState<NotificationPermission>(() =>
    canUseSystemNotifications() ? Notification.permission : "denied",
  );

  const activeSessionIdRef = useRef<string | null>(activeSessionId);
  activeSessionIdRef.current = activeSessionId;
  const pushedHistoryRef = useRef(false);
  const bannerTimerRef = useRef<number | null>(null);

  const executePair = useCallback(
    async (code: string, deviceName: string) => {
      const res = urlFlags.isMock
        ? await import("./mockServer.ts").then((m) => m.mockPairWithServer(code))
        : await pairWithServer(code, deviceName);
      const nextAuth: StoredAuth = { token: res.token, machineName: res.machineName };
      if (!urlFlags.isMock) {
        saveStoredAuth(nextAuth);
      }
      setAuthExpired(false);
      setPairError(null);
      setAuth(nextAuth);
    },
    [urlFlags.isMock],
  );

  // Auto-redeem `#pair=<CODE>` on launch and immediately strip the code from the URL.
  useEffect(() => {
    const code = urlFlags.hashPairCode;
    if (!code) return;
    try {
      window.history.replaceState(null, "", window.location.pathname + window.location.search);
    } catch {
      // Ignore history API restrictions
    }
    let cancelled = false;
    setAutoPairing(true);
    void executePair(code, defaultDeviceName())
      .catch((err) => {
        if (cancelled) return;
        if (err instanceof PairError && err.kind === "rateLimited") {
          setPairError(mt("pair.errRateLimited"));
        } else if (err instanceof PairError && err.kind === "network") {
          setPairError(mt("pair.errNetwork"));
        } else {
          setPairError(mt("pair.errInvalid"));
        }
      })
      .finally(() => {
        if (!cancelled) setAutoPairing(false);
      });
    return () => {
      cancelled = true;
    };
  }, [executePair, urlFlags.hashPairCode]);

  // Manage WebSocket connection lifecycle whenever `auth` changes.
  useEffect(() => {
    if (!auth) {
      connRef.current?.dispose();
      connRef.current = null;
      setSessions([]);
      setPresets([]);
      setWorkspaces([]);
      setActiveSessionId(null);
      setBannerAlert(null);
      return;
    }

    let disposed = false;
    let cleanup: (() => void) | undefined;

    const start = async () => {
      const createSocket = urlFlags.isMock
        ? (await import("./mockServer.ts")).createMockSocketFactory()
        : undefined;
      if (disposed) return;

      const conn = new MobileConnection({
        createSocket,
        initialMachineName: auth.machineName,
      });
      connRef.current = conn;

      const offState = conn.onStateChange((snap) => {
        setConnSnap(snap);
        if (snap.state === "authFailed") {
          if (!urlFlags.isMock) clearStoredAuth();
          setAuthExpired(true);
          setAuth(null);
        } else if (
          snap.state === "connected" &&
          snap.machineName &&
          snap.machineName !== auth.machineName
        ) {
          if (!urlFlags.isMock) {
            saveStoredAuth({ token: auth.token, machineName: snap.machineName });
          }
        }
      });

      const offMsg = conn.onMessage((msg) => {
        switch (msg.type) {
          case "sessions":
            setSessions(msg.sessions);
            break;
          case "launchOptions":
            setPresets(msg.presets);
            setWorkspaces(msg.workspaces);
            break;
          case "attention": {
            // Skip alert if the user is already viewing that exact session.
            if (activeSessionIdRef.current === msg.sessionId) break;
            const record: AttentionRecord = {
              sessionId: msg.sessionId,
              kind: msg.kind,
              title: msg.title,
              at: Date.now(),
            };
            setUnreadAttention((prev) => {
              const next = new Map(prev);
              next.set(msg.sessionId, record);
              return next;
            });
            setBannerAlert(record);
            if (bannerTimerRef.current !== null) window.clearTimeout(bannerTimerRef.current);
            bannerTimerRef.current = window.setTimeout(() => {
              setBannerAlert((cur) => (cur?.at === record.at ? null : cur));
            }, 8000);

            if (typeof navigator !== "undefined" && typeof navigator.vibrate === "function") {
              navigator.vibrate(msg.kind === "needsInput" ? [120, 60, 120] : [80]);
            }

            if (
              canUseSystemNotifications() &&
              Notification.permission === "granted" &&
              document.visibilityState === "hidden"
            ) {
              const body =
                msg.kind === "needsInput"
                  ? mt("attention.needsInput", { title: msg.title })
                  : mt("attention.finished", { title: msg.title });
              const options: NotificationOptions = {
                body,
                icon: "/mobile/icon-192.png",
                tag: `velox-${msg.sessionId}`,
              };
              const showFallback = () => {
                try {
                  const n = new Notification("Velox", options);
                  n.onclick = () => {
                    window.focus();
                    setActiveSessionId(msg.sessionId);
                    n.close();
                  };
                } catch {
                  // Ignore browsers that restrict direct Notification construction
                }
              };
              if ("serviceWorker" in navigator) {
                void navigator.serviceWorker
                  .getRegistration("/mobile/")
                  .then((reg) => {
                    if (reg?.showNotification) {
                      return reg.showNotification("Velox", options);
                    }
                    showFallback();
                  })
                  .catch(showFallback);
              } else {
                showFallback();
              }
            }
            break;
          }
        }
      });

      conn.connect(auth.token, auth.machineName);

      cleanup = () => {
        if (bannerTimerRef.current !== null) {
          window.clearTimeout(bannerTimerRef.current);
          bannerTimerRef.current = null;
        }
        offState();
        offMsg();
        conn.dispose();
        connRef.current = null;
      };
    };

    void start();

    return () => {
      disposed = true;
      cleanup?.();
    };
  }, [auth, urlFlags.isMock]);

  // Open newly created session as soon as it arrives in `sessions`.
  useEffect(() => {
    if (!pendingOpenId) return;
    if (sessions.some((s) => s.id === pendingOpenId)) {
      setActiveSessionId(pendingOpenId);
      setPendingOpenId(null);
    }
  }, [pendingOpenId, sessions]);

  // Support hardware/gesture back button on Android & iOS to leave a session cleanly.
  useEffect(() => {
    const onPopState = () => {
      pushedHistoryRef.current = false;
      setActiveSessionId(null);
    };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);

  const openSession = useCallback((sessionId: string) => {
    setActiveSessionId((prev) => {
      if (prev === null) {
        try {
          window.history.pushState({ sessionId }, "");
          pushedHistoryRef.current = true;
        } catch {
          // Ignore history push errors
        }
      }
      return sessionId;
    });
    setBannerAlert((cur) => (cur?.sessionId === sessionId ? null : cur));
    setUnreadAttention((prev) => {
      if (!prev.has(sessionId)) return prev;
      const next = new Map(prev);
      next.delete(sessionId);
      return next;
    });
  }, []);

  const handleSelectSession = useCallback(
    (session: MobileSession) => {
      openSession(session.id);
    },
    [openSession],
  );

  const handleBack = useCallback(() => {
    if (pushedHistoryRef.current) {
      pushedHistoryRef.current = false;
      window.history.back();
    } else {
      setActiveSessionId(null);
    }
  }, []);

  const handleRefresh = useCallback(() => {
    connRef.current?.forceReconnect();
  }, []);

  const handleUnpair = useCallback(() => {
    if (!urlFlags.isMock) clearStoredAuth();
    setAuthExpired(false);
    setActiveSessionId(null);
    setAuth(null);
  }, [urlFlags.isMock]);

  const handleCreateSession = useCallback(
    async (
      presetId: string,
      workspacePath: string,
      title: string | null,
    ): Promise<string | null> => {
      const conn = connRef.current;
      if (!conn) return t("newSession.errCreate");
      const res = await conn.createSession(presetId, workspacePath, title);
      if (!res.ok) {
        return res.error || t("newSession.errCreate");
      }
      if (res.sessionId) {
        setPendingOpenId(res.sessionId);
      }
      return null;
    },
    [t],
  );

  const handleEnableNotifications = useCallback(() => {
    if (!canUseSystemNotifications()) return;
    void Notification.requestPermission()
      .then((perm) => setNotifyPerm(perm))
      .catch(() => {});
  }, []);

  const activeSession = useMemo(
    () => sessions.find((s) => s.id === activeSessionId) ?? null,
    [sessions, activeSessionId],
  );

  if (!auth) {
    return (
      <PairView
        autoPairing={autoPairing}
        authExpired={authExpired}
        initialError={pairError}
        onPair={executePair}
      />
    );
  }

  return (
    <>
      <AttentionBanner
        alert={bannerAlert}
        onOpen={openSession}
        onDismiss={() => setBannerAlert(null)}
      />

      {activeSession && connRef.current ? (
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
      ) : (
        <SessionsView
          conn={connSnap}
          sessions={sessions}
          unreadAttention={unreadAttention}
          isMock={urlFlags.isMock}
          onSelectSession={handleSelectSession}
          onOpenNewSession={() => setNewSheetOpen(true)}
          onOpenSettings={() => setSettingsOpen(true)}
          onRefresh={handleRefresh}
        />
      )}

      <NewSessionSheet
        open={newSheetOpen}
        presets={presets}
        workspaces={workspaces}
        onClose={() => setNewSheetOpen(false)}
        onCreate={handleCreateSession}
      />

      <MobileSettingsSheet
        open={settingsOpen}
        conn={connSnap}
        canEnableNotifications={canUseSystemNotifications() && notifyPerm !== "denied"}
        notificationsEnabled={notifyPerm === "granted"}
        onEnableNotifications={handleEnableNotifications}
        onUnpair={handleUnpair}
        onClose={() => setSettingsOpen(false)}
      />
    </>
  );
}
