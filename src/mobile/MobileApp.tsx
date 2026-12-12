import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AttentionBanner } from "./components/AttentionBanner.tsx";
import { MobileSettingsSheet } from "./components/MobileSettingsSheet.tsx";
import { NewSessionSheet } from "./components/NewSessionSheet.tsx";
import { PairView, type RemotePairTarget } from "./components/PairView.tsx";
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
  type TransportKind,
} from "./connection.ts";
import type { AttentionRecord } from "./helpers.ts";
import { mt, useMobileT } from "./i18n.ts";
import {
  chooseConnectionTransports,
  choosePairTransport,
  createIrohSocketFactory,
  isHostedMobileBuild,
  pairOverIroh,
} from "./irohTransport.ts";
import {
  defaultDeviceName,
  parsePairParams,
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
  const hosted = isHostedMobileBuild();

  const urlFlags = useMemo(() => {
    const params = new URLSearchParams(window.location.search);
    const transportParam = params.get("transport");
    return {
      isMock: params.get("mock") === "1",
      mockUnpaired: params.get("unpaired") === "1",
      mockTransport:
        transportParam === "remote" || (hosted && transportParam !== "local")
          ? ("remote" as TransportKind)
          : ("local" as TransportKind),
      initialSession: params.get("session"),
      initialNewSheet: params.get("new") === "1",
      initialSettings: params.get("settings") === "1",
      hashPair: parsePairParams(window.location.hash),
    };
  }, [hosted]);

  const [pendingRemoteTarget, setPendingRemoteTarget] = useState<RemotePairTarget | null>(() => {
    const hp = urlFlags.hashPair;
    if (hp?.pcEndpointId) {
      return {
        pcEndpointId: hp.pcEndpointId,
        relayUrl: hp.relayUrl,
        machineName: hp.machineName,
      };
    }
    return null;
  });

  const [auth, setAuth] = useState<StoredAuth | null>(() => {
    if (urlFlags.hashPair) return null;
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

  const [autoPairing, setAutoPairing] = useState<boolean>(!!urlFlags.hashPair);
  const [pairError, setPairError] = useState<string | null>(null);
  const [authExpired, setAuthExpired] = useState(false);

  const connRef = useRef<MobileConnection | null>(null);
  const [connSnap, setConnSnap] = useState<ConnectionSnapshot>({
    state: "disconnected",
    transport: hosted ? "remote" : "local",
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
  const pendingRemoteTargetRef = useRef<RemotePairTarget | null>(pendingRemoteTarget);
  pendingRemoteTargetRef.current = pendingRemoteTarget;
  const autoPairStartedRef = useRef(false);
  const pushedHistoryRef = useRef(false);
  const bannerTimerRef = useRef<number | null>(null);

  const executePair = useCallback(
    async (code: string, deviceName: string, overrideTarget?: RemotePairTarget | null) => {
      const target = overrideTarget ?? pendingRemoteTargetRef.current;
      if (target?.pcEndpointId) {
        setPendingRemoteTarget(target);
      }

      let res;
      if (urlFlags.isMock) {
        res = await import("./mockServer.ts").then((m) => m.mockPairWithServer(code));
      } else {
        const pairTransport = choosePairTransport({
          hosted,
          pcEndpointId: target?.pcEndpointId,
        });
        if (pairTransport === "remote") {
          if (!target?.pcEndpointId) {
            throw new PairError("invalid", "Missing PC EndpointId for remote pairing");
          }
          res = await pairOverIroh({
            code,
            deviceName,
            pcEndpointId: target.pcEndpointId,
            relayUrl: target.relayUrl,
          });
        } else {
          try {
            res = await pairWithServer(code, deviceName);
          } catch (err) {
            if (err instanceof PairError && err.kind === "network" && target?.pcEndpointId) {
              res = await pairOverIroh({
                code,
                deviceName,
                pcEndpointId: target.pcEndpointId,
                relayUrl: target.relayUrl,
              });
            } else {
              throw err;
            }
          }
        }
      }

      const nextAuth: StoredAuth = {
        token: res.token,
        machineName: res.machineName || target?.machineName || "Velox",
        ...(target?.pcEndpointId ? { pcEndpointId: target.pcEndpointId } : {}),
        ...(target?.relayUrl ? { relayUrl: target.relayUrl } : {}),
      };
      if (!urlFlags.isMock) {
        saveStoredAuth(nextAuth);
      }
      setAuthExpired(false);
      setPairError(null);
      setAuth(nextAuth);
    },
    [hosted, urlFlags.isMock],
  );

  // Auto-redeem `#pair=<CODE>&pc=...&relay=...&name=...` on launch and strip the hash immediately.
  useEffect(() => {
    const hashPair = urlFlags.hashPair;
    if (!hashPair || autoPairStartedRef.current) return;
    autoPairStartedRef.current = true;
    try {
      window.history.replaceState(null, "", window.location.pathname + window.location.search);
    } catch {
      // Ignore history API restrictions
    }
    const target: RemotePairTarget | null = hashPair.pcEndpointId
      ? {
          pcEndpointId: hashPair.pcEndpointId,
          relayUrl: hashPair.relayUrl,
          machineName: hashPair.machineName,
        }
      : null;
    let cancelled = false;
    setAutoPairing(true);
    void executePair(hashPair.code, defaultDeviceName(), target)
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
  }, [executePair, urlFlags.hashPair]);

  // Manage connection lifecycle (WebSocket local + iroh remote) whenever `auth` changes.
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
      let createSocket;
      let initialTransport: TransportKind = "local";
      let fallbackTransport:
        | { transport: TransportKind; createSocket: ReturnType<typeof createIrohSocketFactory> }
        | undefined;

      if (urlFlags.isMock) {
        createSocket = (await import("./mockServer.ts")).createMockSocketFactory();
        initialTransport = urlFlags.mockTransport;
      } else {
        const plan = chooseConnectionTransports({
          hosted,
          pcEndpointId: auth.pcEndpointId,
        });
        initialTransport = plan.primary;

        if (plan.primary === "remote") {
          if (!auth.pcEndpointId) {
            clearStoredAuth();
            setAuthExpired(true);
            setAuth(null);
            return;
          }
          createSocket = createIrohSocketFactory({
            pcEndpointId: auth.pcEndpointId,
            relayUrl: auth.relayUrl,
          });
        } else if (plan.fallback === "remote" && auth.pcEndpointId) {
          fallbackTransport = {
            transport: "remote",
            createSocket: createIrohSocketFactory({
              pcEndpointId: auth.pcEndpointId,
              relayUrl: auth.relayUrl,
            }),
          };
        }
      }

      if (disposed) return;

      const conn = new MobileConnection({
        createSocket,
        initialTransport,
        fallbackTransport,
        initialMachineName: auth.machineName,
      });
      connRef.current = conn;

      const offState = conn.onStateChange((snap) => {
        setConnSnap(snap);
        if (snap.state === "authFailed") {
          if (auth.pcEndpointId) {
            setPendingRemoteTarget({
              pcEndpointId: auth.pcEndpointId,
              relayUrl: auth.relayUrl ?? null,
              machineName: auth.machineName,
            });
          }
          if (!urlFlags.isMock) clearStoredAuth();
          setAuthExpired(true);
          setAuth(null);
        } else if (
          snap.state === "connected" &&
          snap.machineName &&
          snap.machineName !== auth.machineName
        ) {
          if (!urlFlags.isMock) {
            saveStoredAuth({
              ...auth,
              machineName: snap.machineName,
            });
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
                icon: hosted ? "./icon-192.png" : "/mobile/icon-192.png",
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
                  .getRegistration(hosted ? "./" : "/mobile/")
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
  }, [auth, hosted, urlFlags.isMock, urlFlags.mockTransport]);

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
    if (auth?.pcEndpointId) {
      setPendingRemoteTarget({
        pcEndpointId: auth.pcEndpointId,
        relayUrl: auth.relayUrl ?? null,
        machineName: auth.machineName,
      });
    }
    if (!urlFlags.isMock) clearStoredAuth();
    setAuthExpired(false);
    setActiveSessionId(null);
    setAuth(null);
  }, [auth, urlFlags.isMock]);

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
        hosted={hosted}
        remoteTarget={pendingRemoteTarget}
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
