import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_MOBILE_CONFIG,
  classifyMobileStatus,
  pairedSince,
  requestMobilePairing,
  sortDevices,
  svgDataUrl,
  takeMobilePairingRequest,
  validateMobileConfig,
} from "../src/components/mobile/mobileSettings.ts";
import type { MobileStatus } from "../src/types/ipc";

const base: MobileStatus = {
  enabled: true,
  running: false,
  url: null,
  listenAddr: null,
  tailscaleIp: null,
  error: null,
  machineName: "PC",
  assetsAvailable: true,
  devices: [],
  connectedDeviceIds: [],
};

const dev = (id: string, lastSeenAt: string) => ({
  id,
  name: id,
  createdAt: lastSeenAt,
  lastSeenAt,
});

describe("mobile settings", () => {
  it("classifies server status", () => {
    assert.equal(classifyMobileStatus(null), "off");
    assert.equal(classifyMobileStatus({ ...base, enabled: false }), "off");
    assert.equal(classifyMobileStatus(base), "starting");
    assert.equal(classifyMobileStatus({ ...base, running: true }), "running");
    assert.equal(
      classifyMobileStatus({ ...base, error: "Tailscale not detected" }),
      "noTailscale",
    );
    assert.equal(
      classifyMobileStatus({
        ...base,
        error: "Refusing to bind unspecified address (0.0.0.0 / ::)",
      }),
      "unsafeBind",
    );
    assert.equal(classifyMobileStatus({ ...base, error: "Failed to bind" }), "error");
    // Switch off: never "ready", even with a stale running status.
    assert.equal(classifyMobileStatus({ ...base, running: true }, false), "off");
    assert.deepEqual(validateMobileConfig({ ...DEFAULT_MOBILE_CONFIG, serveHttpsPort: 0 }), {
      ok: false,
      error: "servePort",
    });
  });

  it("validates advanced fields and never allows 0.0.0.0", () => {
    assert.deepEqual(
      validateMobileConfig({ ...DEFAULT_MOBILE_CONFIG, bindHost: " 127.0.0.1 ", machineName: " PC " }),
      { ok: true, value: { ...DEFAULT_MOBILE_CONFIG, bindHost: "127.0.0.1", machineName: "PC" } },
    );
    assert.deepEqual(validateMobileConfig({ ...DEFAULT_MOBILE_CONFIG, port: 80 }), {
      ok: false,
      error: "port",
    });
    assert.deepEqual(validateMobileConfig({ ...DEFAULT_MOBILE_CONFIG, port: 70000 }), {
      ok: false,
      error: "port",
    });
    for (const host of ["0.0.0.0", "::", "[::]"]) {
      assert.deepEqual(validateMobileConfig({ ...DEFAULT_MOBILE_CONFIG, bindHost: host }), {
        ok: false,
        error: "bindHost",
      });
    }
  });

  it("sorts devices by last use and spots the newly paired one", () => {
    const a = dev("a", "2026-12-10T10:00:00Z");
    const b = dev("b", "2026-12-11T10:00:00Z");
    assert.deepEqual(sortDevices([a, b]).map((d) => d.id), ["b", "a"]);
    assert.equal(pairedSince([a], [a]), null);
    assert.equal(pairedSince([a], [a, b])?.id, "b");
  });

  it("encodes the QR as a data URL and hands the palette request over once", () => {
    assert.ok(svgDataUrl("<svg a='1'/>").startsWith("data:image/svg+xml;charset=utf-8,%3Csvg"));
    assert.equal(takeMobilePairingRequest(), false);
    requestMobilePairing();
    assert.equal(takeMobilePairingRequest(), true);
    assert.equal(takeMobilePairingRequest(), false);
  });
});
