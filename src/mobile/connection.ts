import { computeBackoffMs } from "./helpers.ts";
import {
  AUTH_TIMEOUT_MS,
  buildWsUrl,
  encodeUtf8ToBase64,
  normalizePairCode,
  parseServerMessage,
  type ClientMessage,
  type PairResponse,
  type ResultMessage,
  type ServerMessage,
} from "./protocol.ts";

export type ConnectionState =
  | "disconnected"
  | "connecting"
  | "authenticating"
  | "connected"
  | "reconnecting"
  | "authFailed";

export type TransportKind = "local" | "remote";

export interface ConnectionSnapshot {
  state: ConnectionState;
  transport: TransportKind;
  machineName: string;
  lastError: string | null;
  protocol: number | null;
  reconnectAttempt: number;
}

export interface StoredAuth {
  token: string;
  machineName: string;
  /** PC iroh EndpointId saved from the QR/pairing link (enables remote iroh access). */
  pcEndpointId?: string | null;
  /** Optional PC home relay URL hint saved from the QR/pairing link. */
  relayUrl?: string | null;
}

const AUTH_STORAGE_KEY = "velox.mobile.auth";
const REQUEST_TIMEOUT_MS = 15_000;
const DEFAULT_LOCAL_FALLBACK_TIMEOUT_MS = 3_000;

export function loadStoredAuth(): StoredAuth | null {
  try {
    const raw = globalThis.localStorage?.getItem(AUTH_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<StoredAuth>;
    if (typeof parsed.token === "string" && parsed.token.length > 0) {
      const pcEndpointId =
        typeof parsed.pcEndpointId === "string" && parsed.pcEndpointId.trim()
          ? parsed.pcEndpointId.trim()
          : null;
      const relayUrl =
        typeof parsed.relayUrl === "string" && parsed.relayUrl.trim()
          ? parsed.relayUrl.trim()
          : null;
      return {
        token: parsed.token,
        machineName: typeof parsed.machineName === "string" ? parsed.machineName : "Velox",
        ...(pcEndpointId ? { pcEndpointId } : {}),
        ...(relayUrl ? { relayUrl } : {}),
      };
    }
  } catch {
    // Ignore corrupt or unavailable localStorage
  }
  return null;
}

export function saveStoredAuth(auth: StoredAuth): void {
  try {
    globalThis.localStorage?.setItem(AUTH_STORAGE_KEY, JSON.stringify(auth));
  } catch {
    // Ignore storage quota errors
  }
}

export function clearStoredAuth(): void {
  try {
    globalThis.localStorage?.removeItem(AUTH_STORAGE_KEY);
  } catch {
    // Ignore storage errors
  }
}

export class PairError extends Error {
  readonly kind: "invalid" | "rateLimited" | "network";
  constructor(kind: "invalid" | "rateLimited" | "network", message: string) {
    super(message);
    this.kind = kind;
  }
}

export async function pairWithServer(
  code: string,
  deviceName: string,
): Promise<PairResponse> {
  const normalized = normalizePairCode(code);
  let response: Response;
  try {
    response = await fetch("/api/mobile/pair", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code: normalized, deviceName }),
    });
  } catch {
    throw new PairError("network", "Network request failed");
  }

  if (response.status === 429) {
    throw new PairError("rateLimited", "Too many pairing attempts (429)");
  }
  if (response.status === 401 || response.status === 403) {
    throw new PairError("invalid", `Pairing rejected (${response.status})`);
  }
  if (!response.ok) {
    throw new PairError("network", `Unexpected status ${response.status}`);
  }

  const data = (await response.json()) as Partial<PairResponse>;
  if (typeof data.token !== "string" || !data.token) {
    throw new PairError("invalid", "Missing token in pair response");
  }
  return {
    token: data.token,
    machineName: typeof data.machineName === "string" && data.machineName ? data.machineName : "Velox",
  };
}

/** Minimal socket abstraction shared by real WebSocket and the in-browser mock server. */
export interface SocketLike {
  readonly readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  onopen: (() => void) | null;
  onmessage: ((ev: { data: string }) => void) | null;
  onerror: (() => void) | null;
  onclose: ((ev: { code: number; reason?: string }) => void) | null;
}

export type SocketFactory = (url: string) => SocketLike;

const SOCKET_OPEN = 1;

interface PendingRequest {
  resolve: (res: ResultMessage) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

/**
 * Manages the Velox Mobile WebSocket lifecycle:
 * - sends `auth` as the very first frame on connect (within the 5 s server window)
 * - reconnects with exponential backoff (1, 2, 4, 8, 16, 30 s) on drops
 * - automatically re-subscribes to the open session after reconnect
 * - immediately probes on `online` / `visibilitychange` when backgrounded on a phone
 */
export class MobileConnection {
  private socket: SocketLike | null = null;
  private token: string | null = null;
  private disposed = false;
  private intentionalClose = false;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private authTimer: ReturnType<typeof setTimeout> | null = null;
  private connectTimer: ReturnType<typeof setTimeout> | null = null;
  private subscribedSessionId: string | null = null;
  private reqCounter = 0;
  private usingFallback = false;
  private readonly pending = new Map<string, PendingRequest>();
  private readonly stateListeners = new Set<(snap: ConnectionSnapshot) => void>();
  private readonly messageListeners = new Set<(msg: ServerMessage) => void>();
  private readonly createSocket: SocketFactory;
  private readonly wsUrlProvider: () => string;
  private readonly primaryTransport: TransportKind;
  private readonly fallbackTransport: {
    transport: TransportKind;
    createSocket: SocketFactory;
  } | null;
  private readonly localConnectTimeoutMs: number;

  private snapshot: ConnectionSnapshot = {
    state: "disconnected",
    transport: "local",
    machineName: "Velox",
    lastError: null,
    protocol: null,
    reconnectAttempt: 0,
  };

  private readonly handleOnline = () => {
    if (!this.disposed && this.token && this.snapshot.state === "reconnecting") {
      this.forceReconnect();
    }
  };

  private readonly handleVisibility = () => {
    if (
      !this.disposed &&
      typeof document !== "undefined" &&
      document.visibilityState === "visible" &&
      this.token &&
      (this.snapshot.state === "reconnecting" || this.snapshot.state === "disconnected")
    ) {
      this.forceReconnect();
    }
  };

  constructor(options?: {
    createSocket?: SocketFactory;
    wsUrl?: () => string;
    initialMachineName?: string;
    initialTransport?: TransportKind;
    fallbackTransport?: {
      transport: TransportKind;
      createSocket: SocketFactory;
    };
    localConnectTimeoutMs?: number;
  }) {
    this.createSocket =
      options?.createSocket ??
      ((url) => new WebSocket(url) as unknown as SocketLike);
    this.wsUrlProvider =
      options?.wsUrl ??
      (() =>
        typeof window !== "undefined"
          ? buildWsUrl(window.location)
          : "ws://127.0.0.1:43140/api/mobile/ws");
    this.primaryTransport = options?.initialTransport ?? "local";
    this.fallbackTransport = options?.fallbackTransport ?? null;
    this.localConnectTimeoutMs =
      options?.localConnectTimeoutMs ?? DEFAULT_LOCAL_FALLBACK_TIMEOUT_MS;
    this.snapshot = {
      ...this.snapshot,
      transport: this.primaryTransport,
      ...(options?.initialMachineName ? { machineName: options.initialMachineName } : {}),
    };

    if (typeof window !== "undefined") {
      window.addEventListener("online", this.handleOnline);
    }
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", this.handleVisibility);
    }
  }

  getSnapshot(): ConnectionSnapshot {
    return this.snapshot;
  }

  onStateChange(cb: (snap: ConnectionSnapshot) => void): () => void {
    this.stateListeners.add(cb);
    return () => {
      this.stateListeners.delete(cb);
    };
  }

  onMessage(cb: (msg: ServerMessage) => void): () => void {
    this.messageListeners.add(cb);
    return () => {
      this.messageListeners.delete(cb);
    };
  }

  connect(token: string, machineName?: string): void {
    this.token = token;
    this.intentionalClose = false;
    this.usingFallback = false;
    this.clearTimers();
    this.closeSocketOnly();
    this.updateSnapshot({
      state: "connecting",
      transport: this.primaryTransport,
      machineName: machineName || this.snapshot.machineName,
      lastError: null,
      reconnectAttempt: 0,
    });
    this.openSocket();
  }

  forceReconnect(): void {
    if (this.disposed || !this.token) return;
    this.intentionalClose = false;
    this.usingFallback = false;
    this.clearTimers();
    this.closeSocketOnly();
    this.updateSnapshot({
      state: "connecting",
      transport: this.primaryTransport,
      lastError: null,
      reconnectAttempt: 0,
    });
    this.openSocket();
  }

  disconnect(): void {
    this.intentionalClose = true;
    this.token = null;
    this.subscribedSessionId = null;
    this.clearTimers();
    this.rejectAllPending("Disconnected");
    this.closeSocketOnly();
    this.updateSnapshot({
      state: "disconnected",
      lastError: null,
      reconnectAttempt: 0,
    });
  }

  dispose(): void {
    this.disposed = true;
    this.disconnect();
    this.stateListeners.clear();
    this.messageListeners.clear();
    if (typeof window !== "undefined") {
      window.removeEventListener("online", this.handleOnline);
    }
    if (typeof document !== "undefined") {
      document.removeEventListener("visibilitychange", this.handleVisibility);
    }
  }

  subscribe(sessionId: string): void {
    if (this.subscribedSessionId && this.subscribedSessionId !== sessionId) {
      this.sendIfConnected({ type: "unsubscribe", sessionId: this.subscribedSessionId });
    }
    this.subscribedSessionId = sessionId;
    this.sendIfConnected({ type: "subscribe", sessionId });
  }

  unsubscribe(sessionId: string): void {
    if (this.subscribedSessionId === sessionId) {
      this.subscribedSessionId = null;
    }
    this.sendIfConnected({ type: "unsubscribe", sessionId });
  }

  sendInput(sessionId: string, rawText: string): boolean {
    if (!rawText) return false;
    return this.sendIfConnected({
      type: "input",
      sessionId,
      dataB64: encodeUtf8ToBase64(rawText),
    });
  }

  sendPrompt(sessionId: string, text: string): Promise<ResultMessage> {
    const requestId = this.nextRequestId();
    return this.sendRequest(requestId, {
      type: "sendPrompt",
      requestId,
      sessionId,
      text,
    });
  }

  wake(sessionId: string): Promise<ResultMessage> {
    const requestId = this.nextRequestId();
    return this.sendRequest(requestId, {
      type: "wake",
      requestId,
      sessionId,
    });
  }

  sleep(sessionId: string): Promise<ResultMessage> {
    const requestId = this.nextRequestId();
    return this.sendRequest(requestId, {
      type: "sleep",
      requestId,
      sessionId,
    });
  }

  createSession(
    presetId: string,
    workspacePath: string,
    title: string | null,
  ): Promise<ResultMessage> {
    const requestId = this.nextRequestId();
    return this.sendRequest(requestId, {
      type: "createSession",
      requestId,
      presetId,
      workspacePath,
      title,
    });
  }

  private nextRequestId(): string {
    this.reqCounter += 1;
    return `r${this.reqCounter}`;
  }

  private sendRequest(requestId: string, payload: ClientMessage): Promise<ResultMessage> {
    if (this.snapshot.state !== "connected" || !this.socket || this.socket.readyState !== SOCKET_OPEN) {
      return Promise.reject(new Error("Not connected"));
    }
    return new Promise<ResultMessage>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(requestId);
        reject(new Error("Request timed out"));
      }, REQUEST_TIMEOUT_MS);

      this.pending.set(requestId, { resolve, reject, timer });
      try {
        this.socket!.send(JSON.stringify(payload));
      } catch (err) {
        clearTimeout(timer);
        this.pending.delete(requestId);
        reject(err instanceof Error ? err : new Error("Send failed"));
      }
    });
  }

  private sendIfConnected(payload: ClientMessage): boolean {
    if (this.snapshot.state !== "connected" || !this.socket || this.socket.readyState !== SOCKET_OPEN) {
      return false;
    }
    try {
      this.socket.send(JSON.stringify(payload));
      return true;
    } catch {
      return false;
    }
  }

  private openSocket(): void {
    if (this.disposed || !this.token) return;

    const activeFallback = this.usingFallback ? this.fallbackTransport : null;
    const activeTransport: TransportKind = activeFallback
      ? activeFallback.transport
      : this.primaryTransport;
    const factory = activeFallback ? activeFallback.createSocket : this.createSocket;

    if (this.snapshot.transport !== activeTransport) {
      this.updateSnapshot({ transport: activeTransport });
    }

    let ws: SocketLike;
    try {
      ws = factory(this.wsUrlProvider());
    } catch {
      if (this.trySwitchToFallback()) return;
      this.scheduleReconnect("Unable to open connection");
      return;
    }

    this.socket = ws;

    // When trying local WS with an iroh fallback available, cap the TCP connect wait so
    // phones away from home switch to remote quickly instead of hanging on a private LAN IP.
    if (!this.usingFallback && this.fallbackTransport && this.localConnectTimeoutMs > 0) {
      this.connectTimer = setTimeout(() => {
        this.connectTimer = null;
        if (this.socket === ws && ws.readyState === 0 && !this.disposed && !this.intentionalClose) {
          this.closeSocketOnly();
          this.trySwitchToFallback();
        }
      }, this.localConnectTimeoutMs);
    }

    ws.onopen = () => {
      if (this.socket !== ws || this.disposed || !this.token) return;
      this.clearConnectTimer();
      this.updateSnapshot({ state: "authenticating", lastError: null });
      try {
        // First frame MUST be `auth` within 5 s per contract.
        ws.send(JSON.stringify({ type: "auth", token: this.token } satisfies ClientMessage));
      } catch {
        ws.close();
        return;
      }
      this.authTimer = setTimeout(() => {
        if (this.socket === ws && this.snapshot.state === "authenticating") {
          ws.close();
        }
      }, AUTH_TIMEOUT_MS);
    };

    ws.onmessage = (ev) => {
      if (this.socket !== ws || this.disposed) return;
      if (typeof ev.data !== "string") return;
      const msg = parseServerMessage(ev.data);
      if (!msg) return;
      this.handleServerMessage(msg, ws);
    };

    ws.onerror = () => {
      // `onclose` follows and owns fallback / reconnect scheduling.
    };

    ws.onclose = (ev) => {
      if (this.socket !== ws) return;
      const prevState = this.snapshot.state;
      this.socket = null;
      this.clearConnectTimer();
      this.clearAuthTimer();
      this.rejectAllPending("Connection closed");

      if (this.disposed || this.intentionalClose) return;

      if (prevState === "authFailed") {
        return;
      }
      // Explicit auth rejection codes while authenticating stop the reconnect loop.
      if (
        prevState === "authenticating" &&
        (ev.code === 4001 || ev.code === 4003 || ev.code === 1008)
      ) {
        this.updateSnapshot({
          state: "authFailed",
          lastError: ev.reason || "Unauthorized",
        });
        return;
      }

      // If the primary local WS could not establish a session, switch immediately to remote iroh.
      if (prevState !== "connected" && this.trySwitchToFallback()) {
        return;
      }

      this.scheduleReconnect(ev.reason || null);
    };
  }

  private trySwitchToFallback(): boolean {
    if (this.usingFallback || !this.fallbackTransport || this.disposed || this.intentionalClose) {
      return false;
    }
    this.usingFallback = true;
    this.clearTimers();
    this.updateSnapshot({
      state: "connecting",
      transport: this.fallbackTransport.transport,
      lastError: null,
    });
    this.openSocket();
    return true;
  }

  private handleServerMessage(msg: ServerMessage, ws: SocketLike): void {
    if (msg.type === "hello") {
      this.clearAuthTimer();
      this.updateSnapshot({
        state: "connected",
        machineName: msg.machineName || this.snapshot.machineName,
        protocol: msg.protocol,
        lastError: null,
        reconnectAttempt: 0,
      });
      // Re-subscribe to whichever session the user currently has open.
      if (this.subscribedSessionId) {
        this.sendIfConnected({ type: "subscribe", sessionId: this.subscribedSessionId });
      }
      this.emitMessage(msg);
      return;
    }

    if (msg.type === "error" && this.snapshot.state === "authenticating") {
      this.clearAuthTimer();
      this.updateSnapshot({
        state: "authFailed",
        lastError: msg.message,
      });
      this.emitMessage(msg);
      ws.close();
      return;
    }

    if (msg.type === "result") {
      const entry = this.pending.get(msg.requestId);
      if (entry) {
        clearTimeout(entry.timer);
        this.pending.delete(msg.requestId);
        entry.resolve(msg);
      }
      this.emitMessage(msg);
      return;
    }

    this.emitMessage(msg);
  }

  private scheduleReconnect(reason: string | null): void {
    if (this.disposed || this.intentionalClose || !this.token) return;
    const attempt = this.snapshot.reconnectAttempt;
    const delay = computeBackoffMs(attempt);
    this.updateSnapshot({
      state: "reconnecting",
      lastError: reason,
      reconnectAttempt: attempt + 1,
    });
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (!this.disposed && !this.intentionalClose && this.token) {
        this.openSocket();
      }
    }, delay);
  }

  private closeSocketOnly(): void {
    const ws = this.socket;
    this.socket = null;
    if (ws) {
      ws.onopen = null;
      ws.onmessage = null;
      ws.onerror = null;
      ws.onclose = null;
      try {
        ws.close();
      } catch {
        // Ignore close errors
      }
    }
  }

  private clearConnectTimer(): void {
    if (this.connectTimer !== null) {
      clearTimeout(this.connectTimer);
      this.connectTimer = null;
    }
  }

  private clearAuthTimer(): void {
    if (this.authTimer !== null) {
      clearTimeout(this.authTimer);
      this.authTimer = null;
    }
  }

  private clearTimers(): void {
    this.clearConnectTimer();
    this.clearAuthTimer();
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private rejectAllPending(message: string): void {
    for (const [, req] of this.pending) {
      clearTimeout(req.timer);
      req.reject(new Error(message));
    }
    this.pending.clear();
  }

  private updateSnapshot(patch: Partial<ConnectionSnapshot>): void {
    this.snapshot = { ...this.snapshot, ...patch };
    for (const cb of this.stateListeners) {
      cb(this.snapshot);
    }
  }

  private emitMessage(msg: ServerMessage): void {
    for (const cb of this.messageListeners) {
      cb(msg);
    }
  }
}
