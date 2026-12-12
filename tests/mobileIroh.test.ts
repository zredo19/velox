import assert from "node:assert/strict";
import test from "node:test";
import {
  MobileConnection,
  PairError,
  clearStoredAuth,
  loadStoredAuth,
  saveStoredAuth,
  type SocketLike,
} from "../src/mobile/connection.ts";
import {
  IROH_KEY_STORAGE_KEY,
  IrohSocket,
  chooseConnectionTransports,
  choosePairTransport,
  createIrohSocketFactory,
  createMockIrohModule,
  getSharedIrohClient,
  loadIrohSecretKey,
  pairOverIroh,
} from "../src/mobile/irohTransport.ts";
import {
  parseIrohPairResponse,
  parsePairParams,
} from "../src/mobile/protocol.ts";

function withMockLocalStorage<T>(fn: (store: Map<string, string>) => Promise<T> | T): Promise<T> {
  const prev = globalThis.localStorage;
  const store = new Map<string, string>();
  const mockStorage: Storage = {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key: string) {
      return store.get(key) ?? null;
    },
    key(index: number) {
      return [...store.keys()][index] ?? null;
    },
    removeItem(key: string) {
      store.delete(key);
    },
    setItem(key: string, value: string) {
      store.set(key, String(value));
    },
  };
  Object.defineProperty(globalThis, "localStorage", {
    value: mockStorage,
    configurable: true,
    writable: true,
  });
  return Promise.resolve()
    .then(() => fn(store))
    .finally(() => {
      Object.defineProperty(globalThis, "localStorage", {
        value: prev,
        configurable: true,
        writable: true,
      });
    });
}

function waitFor(predicate: () => boolean, timeoutMs = 1500): Promise<void> {
  return new Promise((resolve, reject) => {
    const start = Date.now();
    const tick = () => {
      if (predicate()) return resolve();
      if (Date.now() - start > timeoutMs) return reject(new Error("Timed out waiting for condition"));
      setTimeout(tick, 10);
    };
    tick();
  });
}

test("parsePairParams extracts code, pc, relay, and name from hash or full URL", () => {
  const full = parsePairParams(
    "#pair=k7q2-m9xr&pc=0123abcd&relay=https%3A%2F%2Fuse1-1.relay.n0.iroh.link.&name=PC%20de%20Dip",
  );
  assert.deepEqual(full, {
    code: "K7Q2M9XR",
    pcEndpointId: "0123abcd",
    relayUrl: "https://use1-1.relay.n0.iroh.link.",
    machineName: "PC de Dip",
  });

  const pastedUrl = parsePairParams(
    "https://velox.pages.dev/#pair=ab12cd34&pc=deadbeef&name=Casa",
  );
  assert.deepEqual(pastedUrl, {
    code: "AB12CD34",
    pcEndpointId: "deadbeef",
    relayUrl: null,
    machineName: "Casa",
  });

  const legacy = parsePairParams("#pair=ZX98CV76");
  assert.deepEqual(legacy, {
    code: "ZX98CV76",
    pcEndpointId: null,
    relayUrl: null,
    machineName: null,
  });

  assert.equal(parsePairParams("#pc=onlypc"), null);
  assert.equal(parsePairParams(""), null);
});

test("parseIrohPairResponse parses paired and pairError frames per contract", () => {
  assert.deepEqual(
    parseIrohPairResponse('{"type":"paired","token":"tok123","machineName":"PC-CASA"}'),
    { type: "paired", token: "tok123", machineName: "PC-CASA" },
  );
  assert.equal(parseIrohPairResponse('{"type":"paired","token":""}'), null);

  for (const code of ["badCode", "expired", "rateLimited", "noPairing"] as const) {
    assert.deepEqual(
      parseIrohPairResponse(JSON.stringify({ type: "pairError", code, message: `err ${code}` })),
      { type: "pairError", code, message: `err ${code}` },
    );
  }

  assert.equal(parseIrohPairResponse("not json"), null);
  assert.equal(parseIrohPairResponse('{"type":"hello"}'), null);
});

test("transport selection follows contract for PC-served and hosted builds", () => {
  assert.equal(choosePairTransport({ hosted: true, pcEndpointId: "pc1" }), "remote");
  assert.equal(choosePairTransport({ hosted: false, pcEndpointId: "pc1" }), "local");

  assert.deepEqual(chooseConnectionTransports({ hosted: true, pcEndpointId: "pc1" }), {
    primary: "remote",
    fallback: null,
  });
  assert.deepEqual(chooseConnectionTransports({ hosted: false, pcEndpointId: "pc1" }), {
    primary: "local",
    fallback: "remote",
  });
  assert.deepEqual(chooseConnectionTransports({ hosted: false, pcEndpointId: null }), {
    primary: "local",
    fallback: null,
  });
});

test("StoredAuth persists token, machineName, pcEndpointId, and relayUrl", async () => {
  await withMockLocalStorage(() => {
    saveStoredAuth({
      token: "tok-1",
      machineName: "PC-DIP",
      pcEndpointId: "pc-endpoint-hex",
      relayUrl: "https://relay.example.com",
    });
    assert.deepEqual(loadStoredAuth(), {
      token: "tok-1",
      machineName: "PC-DIP",
      pcEndpointId: "pc-endpoint-hex",
      relayUrl: "https://relay.example.com",
    });

    // Legacy entry without pc/relay still loads cleanly.
    globalThis.localStorage.setItem(
      "velox.mobile.auth",
      JSON.stringify({ token: "tok-legacy", machineName: "PC-OLD" }),
    );
    assert.deepEqual(loadStoredAuth(), {
      token: "tok-legacy",
      machineName: "PC-OLD",
    });

    clearStoredAuth();
    assert.equal(loadStoredAuth(), null);
  });
});

test("getSharedIrohClient persists phone secret key in localStorage for a stable EndpointId", async () => {
  await withMockLocalStorage(async (store) => {
    const mod = createMockIrohModule({ onConnect: () => ({}) });
    const c1 = await getSharedIrohClient({ loadModule: async () => mod });
    const savedKey = loadIrohSecretKey();
    assert.ok(savedKey && savedKey.length === 64);
    assert.equal(store.get(IROH_KEY_STORAGE_KEY), savedKey);
    assert.equal(c1.secretKeyHex(), savedKey);

    const c2 = await getSharedIrohClient({ loadModule: async () => mod });
    assert.equal(c2.secretKeyHex(), savedKey);
    assert.equal(c2.endpointId(), c1.endpointId());
  });
});

test("pairOverIroh exchanges pair -> paired/pairError over iroh stream and closes stream", async () => {
  const seen: Array<{ pcEndpointId: string; relayUrl: string | null; frame: unknown }> = [];
  let closedCount = 0;

  const mod = createMockIrohModule({
    onConnect({ pcEndpointId, relayUrl, stream }) {
      return {
        onClientFrame(json) {
          const parsed = JSON.parse(json) as { type: string; code: string; deviceName: string };
          seen.push({ pcEndpointId, relayUrl, frame: parsed });
          if (parsed.code === "GOODCODE") {
            stream.pushToClient(
              JSON.stringify({ type: "paired", token: "tok-remote", machineName: "PC-CASA" }),
            );
            stream.endFromServer();
          } else if (parsed.code === "RATE429") {
            stream.pushToClient(
              JSON.stringify({ type: "pairError", code: "rateLimited", message: "Slow down" }),
            );
            stream.endFromServer();
          } else if (parsed.code === "EXPIRED1") {
            stream.pushToClient(
              JSON.stringify({ type: "pairError", code: "expired", message: "Expired" }),
            );
            stream.endFromServer();
          } else if (parsed.code === "DROPME00") {
            stream.endFromServer();
          } else {
            stream.pushToClient(
              JSON.stringify({ type: "pairError", code: "badCode", message: "Wrong code" }),
            );
            stream.endFromServer();
          }
        },
        onClientClose() {
          closedCount += 1;
        },
      };
    },
  });

  const client = await mod.VeloxIrohClient.create("a".repeat(64));

  const ok = await pairOverIroh({
    code: "good-code",
    deviceName: "iPhone",
    pcEndpointId: "pc-id-123",
    relayUrl: "https://use1-1.relay.n0.iroh.link.",
    getClient: async () => client,
  });
  assert.deepEqual(ok, { token: "tok-remote", machineName: "PC-CASA" });
  assert.deepEqual(seen[0], {
    pcEndpointId: "pc-id-123",
    relayUrl: "https://use1-1.relay.n0.iroh.link.",
    frame: { type: "pair", code: "GOODCODE", deviceName: "iPhone" },
  });

  await assert.rejects(
    () =>
      pairOverIroh({
        code: "RATE429",
        deviceName: "iPhone",
        pcEndpointId: "pc-id-123",
        getClient: async () => client,
      }),
    (err: unknown) => err instanceof PairError && err.kind === "rateLimited",
  );

  await assert.rejects(
    () =>
      pairOverIroh({
        code: "EXPIRED1",
        deviceName: "iPhone",
        pcEndpointId: "pc-id-123",
        getClient: async () => client,
      }),
    (err: unknown) => err instanceof PairError && err.kind === "invalid",
  );

  await assert.rejects(
    () =>
      pairOverIroh({
        code: "DROPME00",
        deviceName: "iPhone",
        pcEndpointId: "pc-id-123",
        getClient: async () => client,
      }),
    (err: unknown) => err instanceof PairError && err.kind === "network",
  );

  assert.equal(closedCount, 4);
});

test("IrohSocket + MobileConnection run full auth, prompt RPC, FIFO sends, and EOF handling", async () => {
  const receivedFrames: string[] = [];
  let activeServerStream: { endFromServer(): void } | null = null;

  const mod = createMockIrohModule({
    onConnect({ stream }) {
      activeServerStream = stream;
      return {
        onClientFrame(json) {
          receivedFrames.push(json);
          const msg = JSON.parse(json) as { type: string; token?: string; requestId?: string };
          if (msg.type === "auth") {
            if (msg.token === "valid-token") {
              stream.pushToClient(
                JSON.stringify({ type: "hello", protocol: 1, machineName: "PC-REMOTE" }),
              );
            } else {
              stream.pushToClient(JSON.stringify({ type: "error", message: "Invalid token" }));
              stream.endFromServer();
            }
          } else if (msg.type === "sendPrompt" && msg.requestId) {
            stream.pushToClient(
              JSON.stringify({ type: "result", requestId: msg.requestId, ok: true, error: null }),
            );
          }
        },
      };
    },
  });

  const client = await mod.VeloxIrohClient.create("b".repeat(64));
  const conn = new MobileConnection({
    initialTransport: "remote",
    createSocket: createIrohSocketFactory({
      pcEndpointId: "pc-remote-id",
      relayUrl: "https://relay.example.com",
      getClient: async () => client,
    }),
  });

  conn.connect("valid-token", "PC");
  await waitFor(() => conn.getSnapshot().state === "connected");
  assert.equal(conn.getSnapshot().transport, "remote");
  assert.equal(conn.getSnapshot().machineName, "PC-REMOTE");

  conn.subscribe("s-1");
  const promptRes = await conn.sendPrompt("s-1", "hi from phone");
  assert.equal(promptRes.ok, true);
  assert.deepEqual(
    receivedFrames.map((f) => JSON.parse(f).type),
    ["auth", "subscribe", "sendPrompt"],
  );

  // Server clean EOF moves connection into reconnecting.
  activeServerStream?.endFromServer();
  await waitFor(() => conn.getSnapshot().state === "reconnecting");

  conn.dispose();
});

test("IrohSocket closes cleanly if closed before or during connect", async () => {
  let connectStarted = false;
  let streamClosed = false;
  const mod = createMockIrohModule({
    async onConnect() {
      connectStarted = true;
      await new Promise((r) => setTimeout(r, 25));
      return {
        onClientClose() {
          streamClosed = true;
        },
      };
    },
  });
  const client = await mod.VeloxIrohClient.create("c".repeat(64));

  // Case 1: closed synchronously before deferred connect starts -> never calls connect().
  const sockImmediate = new IrohSocket({
    pcEndpointId: "pc-1",
    getClient: async () => client,
  });
  sockImmediate.close();
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(connectStarted, false);

  // Case 2: closed while connect() is in-flight -> stream is closed upon resolution and onopen never fires.
  const sock = new IrohSocket({
    pcEndpointId: "pc-1",
    getClient: async () => client,
  });
  let opened = false;
  let closed = false;
  sock.onopen = () => {
    opened = true;
  };
  sock.onclose = () => {
    closed = true;
  };
  await waitFor(() => connectStarted);
  sock.close();
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(opened, false);
  assert.equal(closed, true);
  assert.equal(streamClosed, true);
});

test("MobileConnection falls back from local WS to remote iroh when WS fails or hangs, but never on authFailed", async () => {
  const makeControllableWs = () => {
    const list: Array<SocketLike & { open(): void; fail(): void; receive(m: unknown): void }> = [];
    const factory = () => {
      const sock: SocketLike & { open(): void; fail(): void; receive(m: unknown): void } = {
        readyState: 0,
        onopen: null,
        onmessage: null,
        onerror: null,
        onclose: null,
        send() {},
        close(code = 1000, reason = "") {
          (sock as { readyState: number }).readyState = 3;
          sock.onclose?.({ code, reason });
        },
        open() {
          (sock as { readyState: number }).readyState = 1;
          sock.onopen?.();
        },
        fail() {
          (sock as { readyState: number }).readyState = 3;
          sock.onerror?.();
          sock.onclose?.({ code: 1006, reason: "unreachable" });
        },
        receive(m: unknown) {
          sock.onmessage?.({ data: JSON.stringify(m) });
        },
      };
      list.push(sock);
      return sock;
    };
    return { list, factory };
  };

  let irohConnects = 0;
  const mod = createMockIrohModule({
    onConnect({ stream }) {
      irohConnects += 1;
      return {
        onClientFrame(json) {
          const msg = JSON.parse(json) as { type: string };
          if (msg.type === "auth") {
            stream.pushToClient(
              JSON.stringify({ type: "hello", protocol: 1, machineName: "PC-VIA-IROH" }),
            );
          }
        },
      };
    },
  });
  const client = await mod.VeloxIrohClient.create("d".repeat(64));

  // 1) Immediate WS failure switches to remote iroh.
  const ws1 = makeControllableWs();
  const conn1 = new MobileConnection({
    initialTransport: "local",
    createSocket: ws1.factory,
    fallbackTransport: {
      transport: "remote",
      createSocket: createIrohSocketFactory({
        pcEndpointId: "pc-1",
        getClient: async () => client,
      }),
    },
    localConnectTimeoutMs: 500,
  });

  conn1.connect("tok");
  assert.equal(conn1.getSnapshot().transport, "local");
  assert.equal(ws1.list.length, 1);
  ws1.list[0].fail();

  await waitFor(() => conn1.getSnapshot().state === "connected");
  assert.equal(conn1.getSnapshot().transport, "remote");
  assert.equal(conn1.getSnapshot().machineName, "PC-VIA-IROH");
  assert.equal(irohConnects, 1);

  // Manual forceReconnect tries local primary first again.
  conn1.forceReconnect();
  assert.equal(conn1.getSnapshot().transport, "local");
  assert.equal(ws1.list.length, 2);
  conn1.dispose();

  // 2) Hanging local WS times out quickly and switches to remote iroh.
  const ws2 = makeControllableWs();
  const conn2 = new MobileConnection({
    initialTransport: "local",
    createSocket: ws2.factory,
    fallbackTransport: {
      transport: "remote",
      createSocket: createIrohSocketFactory({
        pcEndpointId: "pc-1",
        getClient: async () => client,
      }),
    },
    localConnectTimeoutMs: 40,
  });
  conn2.connect("tok");
  await waitFor(() => conn2.getSnapshot().state === "connected");
  assert.equal(conn2.getSnapshot().transport, "remote");
  assert.equal(irohConnects, 2);
  conn2.dispose();

  // 3) Explicit auth rejection on local WS must NOT fall back to iroh.
  const ws3 = makeControllableWs();
  const conn3 = new MobileConnection({
    initialTransport: "local",
    createSocket: ws3.factory,
    fallbackTransport: {
      transport: "remote",
      createSocket: createIrohSocketFactory({
        pcEndpointId: "pc-1",
        getClient: async () => client,
      }),
    },
  });
  conn3.connect("bad-tok");
  ws3.list[0].open();
  ws3.list[0].receive({ type: "error", message: "Invalid token" });
  assert.equal(conn3.getSnapshot().state, "authFailed");
  assert.equal(irohConnects, 2);
  conn3.dispose();
});
