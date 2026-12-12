/**
 * End-to-end smoke test: loads the real target="web" wasm bundle
 * (`src/mobile/iroh/pkg/velox_mobile_iroh.js` + `_bg.wasm`) in Node 22+
 * and connects over the PUBLIC n0 relays to the native `echo_server` example.
 *
 * Usage:
 *   # Self-contained (spawns `echo_server` automatically):
 *   node mobile-iroh/scripts/smoke-relay.mjs
 *
 *   # Against an already-running echo_server:
 *   node mobile-iroh/scripts/smoke-relay.mjs <endpointId> [relayUrl]
 */

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import readline from "node:readline";
import { fileURLToPath, pathToFileURL } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const crateDir = path.resolve(__dirname, "..");
const repoRoot = path.resolve(crateDir, "..");
const pkgDir = path.join(repoRoot, "src", "mobile", "iroh", "pkg");

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function startEchoServer() {
  const cargoTargetDir = process.env.CARGO_TARGET_DIR || path.join(crateDir, "target");
  const exeName = process.platform === "win32" ? "echo_server.exe" : "echo_server";
  const builtExe = path.join(cargoTargetDir, "debug", "examples", exeName);

  let child;
  try {
    await fs.access(builtExe);
    console.log(`[smoke] launching prebuilt ${builtExe}`);
    child = spawn(builtExe, [], { stdio: ["ignore", "pipe", "pipe"] });
  } catch {
    console.log("[smoke] launching `cargo run --example echo_server`...");
    child = spawn("cargo", ["run", "--example", "echo_server"], {
      cwd: crateDir,
      stdio: ["ignore", "pipe", "pipe"],
      env: process.env,
    });
  }

  child.stderr.on("data", (chunk) => {
    process.stderr.write(chunk);
  });

  const ready = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error("Timed out waiting 45s for echo_server READY line"));
    }, 45_000);

    const rl = readline.createInterface({ input: child.stdout });
    rl.on("line", (line) => {
      if (line.startsWith("READY ")) {
        clearTimeout(timer);
        try {
          resolve(JSON.parse(line.slice("READY ".length)));
        } catch (err) {
          reject(err);
        }
      }
    });

    child.once("exit", (code, signal) => {
      clearTimeout(timer);
      reject(new Error(`echo_server exited early (code=${code}, signal=${signal})`));
    });
  });

  return { child, ...ready };
}

async function main() {
  if (typeof globalThis.WebSocket !== "function" || typeof globalThis.fetch !== "function") {
    throw new Error(`Node 22+ with global WebSocket and fetch is required (found ${process.version})`);
  }

  // Load the real target="web" wasm package committed for the PWA.
  const jsUrl = pathToFileURL(path.join(pkgDir, "velox_mobile_iroh.js")).href;
  const wasmBytes = await fs.readFile(path.join(pkgDir, "velox_mobile_iroh_bg.wasm"));
  const mod = await import(jsUrl);
  await mod.default({ module_or_path: wasmBytes });
  const { VeloxIrohClient } = mod;

  let serverChild = null;
  let endpointId = process.argv[2];
  let relayUrl = process.argv[3] || null;

  if (!endpointId) {
    const started = await startEchoServer();
    serverChild = started.child;
    endpointId = started.endpointId;
    relayUrl = started.relayUrl;
  }

  console.log(`[smoke] target EndpointId: ${endpointId}`);
  console.log(`[smoke] target relayUrl:   ${relayUrl ?? "<none>"}`);

  try {
    // 1. Key generation & persistence roundtrip.
    const c1 = await VeloxIrohClient.create();
    const savedHex = c1.secretKeyHex();
    const id1 = c1.endpointId();
    assert.match(savedHex, /^[0-9a-f]{64}$/, "secretKeyHex must be 64 lowercase hex chars");
    assert.ok(id1.length >= 32, "endpointId must be non-empty");
    await c1.close();

    const client = await VeloxIrohClient.create(savedHex);
    assert.equal(client.secretKeyHex(), savedHex, "reloaded key hex must match");
    assert.equal(client.endpointId(), id1, "reloaded endpointId must match");
    console.log(`[smoke] wasm client ready (id=${id1.slice(0, 12)}..., key roundtrip OK)`);

    // 2. Real roundtrip WITH explicit relayUrl over public n0 relay.
    if (relayUrl) {
      const t0 = Date.now();
      const stream = await client.connect(endpointId, relayUrl);
      console.log(`[smoke] connected WITH relayUrl in ${Date.now() - t0} ms`);

      const msg1 = JSON.stringify({ type: "ping", seq: 1, text: "hola velox wasm" });
      await stream.send(msg1);
      const echo1 = await stream.recv();
      assert.equal(echo1, msg1, "echo #1 must match sent JSON");

      // Concurrent recv() already pending while send() is called.
      const msg2 = JSON.stringify({ type: "concurrent", seq: 2, bytes: "ok" });
      const recv2Promise = stream.recv();
      await stream.send(msg2);
      const echo2 = await recv2Promise;
      assert.equal(echo2, msg2, "concurrent echo #2 must match sent JSON");

      // Outbound 64 KiB cap check.
      const oversized = JSON.stringify({ type: "big", data: "x".repeat(65 * 1024) });
      await assert.rejects(
        () => stream.send(oversized),
        /outside allowed range/,
        "send > 64 KiB must reject",
      );

      // Server-side clean stream finish -> recv() returns undefined.
      const msg3 = JSON.stringify({ type: "bye", finishAfterEcho: true });
      await stream.send(msg3);
      const echo3 = await stream.recv();
      assert.equal(echo3, msg3, "echo #3 must match");
      const eof = await stream.recv();
      assert.equal(eof, undefined, "clean server EOF must resolve to undefined");

      stream.close();
      console.log("[smoke] PASS: WITH relayUrl (echo, concurrent send/recv, 64 KiB cap, clean EOF)");
    }

    // 3. Real roundtrip WITHOUT relayUrl using a BRAND-NEW cold VeloxIrohClient
    // (zero cached peer info) to verify pure EndpointId-only lookup via n0 HTTPS pkarr.
    await client.close();
    const coldClient = await VeloxIrohClient.create();
    console.log(`[smoke] cold wasm client ready for pkarr lookup (id=${coldClient.endpointId().slice(0, 12)}...)`);

    let streamNoRelay = null;
    const pkarrStart = Date.now();
    let lastErr = null;
    for (let attempt = 1; attempt <= 8; attempt++) {
      try {
        streamNoRelay = await coldClient.connect(endpointId, null);
        break;
      } catch (err) {
        lastErr = err;
        console.log(
          `[smoke] connect WITHOUT relayUrl attempt ${attempt}/8 failed (${err?.message ?? err}); retrying in 2s...`,
        );
        await sleep(2000);
      }
    }
    if (!streamNoRelay) {
      throw new Error(`Failed to connect WITHOUT relayUrl via pkarr: ${lastErr?.message ?? lastErr}`);
    }
    console.log(`[smoke] cold client connected WITHOUT relayUrl (pkarr) in ${Date.now() - pkarrStart} ms`);

    const msgPkarr = JSON.stringify({ type: "pkarr-echo", ok: true });
    await streamNoRelay.send(msgPkarr);
    const echoPkarr = await streamNoRelay.recv();
    assert.equal(echoPkarr, msgPkarr, "pkarr echo must match");

    // Local stream.close() while recv() is awaiting -> resolves cleanly to undefined.
    const pendingRecv = streamNoRelay.recv();
    await sleep(50);
    streamNoRelay.close();
    const afterLocalClose = await pendingRecv;
    assert.equal(afterLocalClose, undefined, "local close() must resolve pending recv() to undefined");

    console.log("[smoke] PASS: WITHOUT relayUrl (cold pkarr HTTPS lookup, echo, local close)");

    await coldClient.close();
    console.log("[smoke] ALL E2E RELAY TESTS PASSED!");
  } finally {
    if (serverChild && !serverChild.killed) {
      serverChild.kill();
    }
  }
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error("[smoke] FAILED:", err);
    process.exit(1);
  });
