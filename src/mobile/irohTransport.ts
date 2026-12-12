import {
  PairError,
  type SocketFactory,
  type SocketLike,
  type TransportKind,
} from "./connection.ts";
import {
  normalizePairCode,
  parseIrohPairResponse,
  type IrohPairRequest,
  type PairResponse,
} from "./protocol.ts";

/* ---- Contract types for Lane O's wasm-bindgen package (src/mobile/iroh/pkg/) ----------- */

export interface VeloxIrohStreamLike {
  send(json: string): Promise<void>;
  recv(): Promise<string | undefined>;
  close(): void;
}

export interface VeloxIrohClientLike {
  secretKeyHex(): string;
  endpointId(): string;
  connect(pcEndpointId: string, relayUrl?: string | null): Promise<VeloxIrohStreamLike>;
  close(): Promise<void>;
}

export interface VeloxIrohModule {
  /** wasm-bindgen `target "web"` async initializer. */
  default?: () => Promise<unknown>;
  VeloxIrohClient: {
    create(secretKeyHex?: string | null): Promise<VeloxIrohClientLike>;
  };
}

/* ---- Build mode & transport selection -------------------------------------------------- */

export function isHostedMobileBuild(): boolean {
  return (
    typeof import.meta !== "undefined" &&
    typeof import.meta.env !== "undefined" &&
    import.meta.env.VITE_MOBILE_HOSTED === "1"
  );
}

export function choosePairTransport(options: {
  hosted: boolean;
  pcEndpointId?: string | null;
}): TransportKind {
  if (options.hosted) return "remote";
  return "local";
}

export function chooseConnectionTransports(options: {
  hosted: boolean;
  pcEndpointId?: string | null;
}): { primary: TransportKind; fallback: TransportKind | null } {
  if (options.hosted) {
    return { primary: "remote", fallback: null };
  }
  const hasPc = Boolean(options.pcEndpointId?.trim());
  return {
    primary: "local",
    fallback: hasPc ? "remote" : null,
  };
}

/* ---- Persistent phone iroh secret key (hex in localStorage; never logged) -------------- */

export const IROH_KEY_STORAGE_KEY = "velox.mobile.irohKey";

export function loadIrohSecretKey(): string | null {
  try {
    const raw = globalThis.localStorage?.getItem(IROH_KEY_STORAGE_KEY);
    const trimmed = raw?.trim() ?? "";
    return trimmed.length > 0 ? trimmed : null;
  } catch {
    return null;
  }
}

export function saveIrohSecretKey(hex: string): void {
  const trimmed = hex.trim();
  if (!trimmed) return;
  try {
    globalThis.localStorage?.setItem(IROH_KEY_STORAGE_KEY, trimmed);
  } catch {
    // Ignore storage quota / privacy mode errors
  }
}

/* ---- Lazy dynamic loader for Lane O's wasm package ------------------------------------- */

let modulePromise: Promise<VeloxIrohModule> | null = null;
let sharedClientPromise: Promise<VeloxIrohClientLike> | null = null;

function getIrohPkgLoaders(): Record<string, () => Promise<VeloxIrohModule>> {
  try {
    // Vite replaces this call at build time with a lazy chunk loader when Lane O's pkg exists,
    // or `{}` when it has not been merged yet — so WS builds never load wasm and builds stay green.
    return import.meta.glob<VeloxIrohModule>("./iroh/pkg/velox_mobile_iroh.js");
  } catch {
    // Outside Vite (e.g. Node unit tests), import.meta.glob is not transformed.
    return {};
  }
}

export async function loadIrohModule(): Promise<VeloxIrohModule> {
  if (!modulePromise) {
    modulePromise = (async () => {
      const loaders = getIrohPkgLoaders();
      const entry = Object.values(loaders)[0];
      if (!entry) {
        throw new Error("iroh wasm package is not available in this build");
      }
      const mod = await entry();
      if (typeof mod.default === "function") {
        await mod.default();
      }
      return mod;
    })().catch((err) => {
      modulePromise = null;
      throw err;
    });
  }
  return modulePromise;
}

/**
 * Returns the shared `VeloxIrohClient` for this browser tab, persisting its hex secret key
 * in `localStorage` so the phone keeps a stable EndpointId across reconnects and reloads.
 */
export async function getSharedIrohClient(options?: {
  loadModule?: () => Promise<VeloxIrohModule>;
}): Promise<VeloxIrohClientLike> {
  if (options?.loadModule) {
    const mod = await options.loadModule();
    if (typeof mod.default === "function") {
      await mod.default();
    }
    const storedKey = loadIrohSecretKey();
    const client = await mod.VeloxIrohClient.create(storedKey);
    const nextKey = client.secretKeyHex();
    if (nextKey && nextKey !== storedKey) {
      saveIrohSecretKey(nextKey);
    }
    return client;
  }

  if (!sharedClientPromise) {
    sharedClientPromise = (async () => {
      const mod = await loadIrohModule();
      const storedKey = loadIrohSecretKey();
      const client = await mod.VeloxIrohClient.create(storedKey);
      const nextKey = client.secretKeyHex();
      if (nextKey && nextKey !== storedKey) {
        saveIrohSecretKey(nextKey);
      }
      return client;
    })().catch((err) => {
      sharedClientPromise = null;
      throw err;
    });
  }
  return sharedClientPromise;
}

/** Tears down the cached client (useful for tests or explicit cleanup). */
export async function resetSharedIrohClient(): Promise<void> {
  const pending = sharedClientPromise;
  sharedClientPromise = null;
  modulePromise = null;
  if (pending) {
    try {
      const client = await pending;
      await client.close();
    } catch {
      // Ignore shutdown errors
    }
  }
}

/* ---- SocketLike adapter over VeloxIrohClient / VeloxIrohStream ------------------------- */

const SOCKET_CONNECTING = 0;
const SOCKET_OPEN = 1;
const SOCKET_CLOSED = 3;

export interface IrohSocketOptions {
  pcEndpointId: string;
  relayUrl?: string | null;
  getClient?: () => Promise<VeloxIrohClientLike>;
}

/**
 * Wraps a single bidirectional iroh stream (`VeloxIrohStream`) in the `SocketLike` interface
 * expected by `MobileConnection`. Serializes outbound `send()` calls so frames stay strictly
 * ordered and converts stream EOF / errors into standard `onclose` / `onerror` callbacks.
 */
export class IrohSocket implements SocketLike {
  private _readyState: number = SOCKET_CONNECTING;
  private stream: VeloxIrohStreamLike | null = null;
  private closed = false;
  private sendChain: Promise<void> = Promise.resolve();

  onopen: (() => void) | null = null;
  onmessage: ((ev: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  onclose: ((ev: { code: number; reason?: string }) => void) | null = null;

  constructor(options: IrohSocketOptions) {
    const getClient = options.getClient ?? (() => getSharedIrohClient());
    const pcEndpointId = options.pcEndpointId;
    const relayUrl = options.relayUrl ?? null;

    // Defer async open by one microtask so the caller can attach handlers first.
    void Promise.resolve().then(() => this.start(getClient, pcEndpointId, relayUrl));
  }

  get readyState(): number {
    return this._readyState;
  }

  send(data: string): void {
    if (this._readyState !== SOCKET_OPEN || !this.stream || this.closed) {
      throw new Error("IrohSocket is not open");
    }
    const activeStream = this.stream;
    this.sendChain = this.sendChain.then(async () => {
      if (this.closed || this.stream !== activeStream) return;
      try {
        await activeStream.send(data);
      } catch (err) {
        this.failAndClose(1006, err instanceof Error ? err.message : "Iroh send failed");
      }
    });
  }

  close(code = 1000, reason = ""): void {
    if (this.closed) return;
    this.closed = true;
    this._readyState = SOCKET_CLOSED;
    const active = this.stream;
    this.stream = null;
    if (active) {
      try {
        active.close();
      } catch {
        // Ignore close errors
      }
    }
    this.onclose?.({ code, reason });
  }

  private async start(
    getClient: () => Promise<VeloxIrohClientLike>,
    pcEndpointId: string,
    relayUrl: string | null,
  ): Promise<void> {
    if (this.closed) return;
    let stream: VeloxIrohStreamLike;
    try {
      const client = await getClient();
      if (this.closed) return;
      stream = await client.connect(pcEndpointId, relayUrl);
    } catch (err) {
      this.failAndClose(1006, err instanceof Error ? err.message : "Iroh connect failed");
      return;
    }

    if (this.closed) {
      try {
        stream.close();
      } catch {
        // Ignore close errors
      }
      return;
    }

    this.stream = stream;
    this._readyState = SOCKET_OPEN;
    this.onopen?.();
    void this.recvLoop(stream);
  }

  private async recvLoop(stream: VeloxIrohStreamLike): Promise<void> {
    try {
      while (!this.closed && this.stream === stream) {
        const frame = await stream.recv();
        if (this.closed || this.stream !== stream) break;
        if (frame === undefined) {
          this.close(1000, "");
          return;
        }
        this.onmessage?.({ data: frame });
      }
    } catch (err) {
      if (!this.closed && this.stream === stream) {
        this.failAndClose(1006, err instanceof Error ? err.message : "Iroh receive failed");
      }
    }
  }

  private failAndClose(code: number, reason: string): void {
    if (this.closed) return;
    this.onerror?.();
    this.close(code, reason);
  }
}

export function createIrohSocketFactory(options: IrohSocketOptions): SocketFactory {
  return () => new IrohSocket(options);
}

/* ---- Remote pairing over iroh (`pair` -> `paired` | `pairError`) ----------------------- */

const PAIR_TIMEOUT_MS = 15_000;

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(label)), ms);
    promise.then(
      (val) => {
        clearTimeout(timer);
        resolve(val);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}

/**
 * Pairs this phone with the PC over an iroh stream using the contract's first-frame `pair`
 * exchange instead of HTTP `POST /api/mobile/pair`.
 */
export async function pairOverIroh(options: {
  code: string;
  deviceName: string;
  pcEndpointId: string;
  relayUrl?: string | null;
  getClient?: () => Promise<VeloxIrohClientLike>;
  timeoutMs?: number;
}): Promise<PairResponse> {
  const normalized = normalizePairCode(options.code);
  const timeoutMs = options.timeoutMs ?? PAIR_TIMEOUT_MS;
  const getClient = options.getClient ?? (() => getSharedIrohClient());

  let stream: VeloxIrohStreamLike;
  try {
    const client = await withTimeout(getClient(), timeoutMs, "Iroh client init timed out");
    stream = await withTimeout(
      client.connect(options.pcEndpointId, options.relayUrl ?? null),
      timeoutMs,
      "Iroh connect timed out",
    );
  } catch (err) {
    throw new PairError(
      "network",
      err instanceof Error ? err.message : "Could not reach PC over iroh",
    );
  }

  let rawResponse: string | undefined;
  try {
    const req: IrohPairRequest = {
      type: "pair",
      code: normalized,
      deviceName: options.deviceName,
    };
    await withTimeout(stream.send(JSON.stringify(req)), timeoutMs, "Iroh send timed out");
    rawResponse = await withTimeout(stream.recv(), timeoutMs, "Iroh pair response timed out");
  } catch (err) {
    throw new PairError(
      "network",
      err instanceof Error ? err.message : "Pairing failed over iroh",
    );
  } finally {
    try {
      stream.close();
    } catch {
      // Ignore close errors
    }
  }

  if (rawResponse === undefined) {
    throw new PairError("network", "Pairing stream closed before response");
  }

  const parsed = parseIrohPairResponse(rawResponse);
  if (!parsed) {
    throw new PairError("invalid", "Malformed pairing response");
  }

  if (parsed.type === "pairError") {
    if (parsed.code === "rateLimited") {
      throw new PairError("rateLimited", parsed.message || "Too many pairing attempts");
    }
    throw new PairError("invalid", parsed.message || parsed.code);
  }

  return {
    token: parsed.token,
    machineName: parsed.machineName,
  };
}

/* ---- Contract-shaped mock iroh module (for tests & dev before Lane O merges pkg/) ------ */

export interface MockIrohPeerStream {
  /** Pushes a JSON frame from the simulated PC to the phone. */
  pushToClient(json: string): void;
  /** Ends the stream cleanly (`recv()` resolves to `undefined`). */
  endFromServer(): void;
  /** Fails the stream (`recv()` rejects). */
  failFromServer(err: Error): void;
  /** True once the client called `stream.close()`. */
  readonly clientClosed: boolean;
}

export interface MockIrohServerHandler {
  onConnect: (
    ctx: {
      pcEndpointId: string;
      relayUrl: string | null;
      clientEndpointId: string;
      stream: MockIrohPeerStream;
    },
  ) =>
    | {
        onClientFrame?: (json: string) => void | Promise<void>;
        onClientClose?: () => void;
      }
    | Promise<{
        onClientFrame?: (json: string) => void | Promise<void>;
        onClientClose?: () => void;
      }>;
}

function generateMockHexKey(): string {
  const bytes = new Uint8Array(32);
  if (typeof crypto !== "undefined" && typeof crypto.getRandomValues === "function") {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i++) {
      bytes[i] = (i * 37 + 19) & 0xff;
    }
  }
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * In-memory mock implementing the exact `VeloxIrohClient` / `VeloxIrohStream` contract
 * from CONTRATO-MOVIL-IROH.md so Lane P can test the entire remote stack before Lane O's
 * wasm package lands.
 */
export function createMockIrohModule(handler: MockIrohServerHandler): VeloxIrohModule {
  return {
    default: async () => {},
    VeloxIrohClient: {
      async create(secretKeyHex?: string | null): Promise<VeloxIrohClientLike> {
        const key = secretKeyHex?.trim() || generateMockHexKey();
        const endpointId = key.split("").reverse().join("");
        let clientClosed = false;

        return {
          secretKeyHex: () => key,
          endpointId: () => endpointId,
          async connect(
            pcEndpointId: string,
            relayUrl?: string | null,
          ): Promise<VeloxIrohStreamLike> {
            if (clientClosed) {
              throw new Error("Iroh client is closed");
            }

            const queue: Array<
              | { kind: "frame"; data: string }
              | { kind: "eof" }
              | { kind: "err"; error: Error }
            > = [];
            let waiter: ((item: (typeof queue)[number]) => void) | null = null;
            let closed = false;

            const enqueue = (item: (typeof queue)[number]) => {
              if (waiter) {
                const w = waiter;
                waiter = null;
                w(item);
              } else {
                queue.push(item);
              }
            };

            const peerStream: MockIrohPeerStream = {
              pushToClient(json: string) {
                if (!closed) enqueue({ kind: "frame", data: json });
              },
              endFromServer() {
                enqueue({ kind: "eof" });
              },
              failFromServer(error: Error) {
                enqueue({ kind: "err", error });
              },
              get clientClosed() {
                return closed;
              },
            };

            const hooks = await handler.onConnect({
              pcEndpointId,
              relayUrl: relayUrl ?? null,
              clientEndpointId: endpointId,
              stream: peerStream,
            });

            return {
              async send(json: string): Promise<void> {
                if (closed) throw new Error("Stream closed");
                await hooks.onClientFrame?.(json);
              },
              async recv(): Promise<string | undefined> {
                const next =
                  queue.length > 0
                    ? queue.shift()!
                    : await new Promise<(typeof queue)[number]>((resolve) => {
                        waiter = resolve;
                      });
                if (next.kind === "eof") return undefined;
                if (next.kind === "err") throw next.error;
                return next.data;
              },
              close(): void {
                if (closed) return;
                closed = true;
                enqueue({ kind: "eof" });
                hooks.onClientClose?.();
              },
            };
          },
          async close(): Promise<void> {
            clientClosed = true;
          },
        };
      },
    },
  };
}
