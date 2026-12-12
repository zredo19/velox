import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_MOBILE_CONFIG,
  classifyMobileRemoteStatus,
  classifyMobileStatus,
  isValidWebAppUrl,
  normalizeMobileConfig,
  pairedSince,
  requestMobilePairing,
  sortDevices,
  svgDataUrl,
  takeMobilePairingRequest,
  validateMobileConfig,
  type MobileStatusV2,
} from "../src/components/mobile/mobileSettings.ts";

const base: MobileStatusV2 = {
  enabled: true,
  running: false,
  url: null,
  listenAddr: null,
  lanIp: null,
  error: null,
  machineName: "PC",
  assetsAvailable: true,
  devices: [],
  connectedDeviceIds: [],
  pairingExpired: false,
  remote: {
    state: "off",
    endpointId: null,
    homeRelay: null,
    error: null,
  },
};

const dev = (id: string, lastSeenAt: string) => ({
  id,
  name: id,
  createdAt: lastSeenAt,
  lastSeenAt,
});

describe("mobile settings", () => {
  it("classifies server status and remote status", () => {
    assert.equal(classifyMobileStatus(null), "off");
    assert.equal(classifyMobileStatus({ ...base, enabled: false }), "off");
    assert.equal(classifyMobileStatus(base), "starting");
    assert.equal(classifyMobileStatus({ ...base, running: true }), "running");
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

    assert.equal(classifyMobileRemoteStatus(null), "off");
    assert.equal(
      classifyMobileRemoteStatus(
        { ...base, remote: { state: "online", endpointId: "abc", homeRelay: null, error: null } },
        true,
        true,
      ),
      "online",
    );
    assert.equal(
      classifyMobileRemoteStatus(
        { ...base, remote: { state: "starting", endpointId: null, homeRelay: null, error: null } },
        true,
        true,
      ),
      "starting",
    );
    assert.equal(
      classifyMobileRemoteStatus(
        { ...base, remote: { state: "error", endpointId: null, homeRelay: null, error: "boom" } },
        true,
        true,
      ),
      "error",
    );
    // Respects saved toggles even if status is stale.
    assert.equal(
      classifyMobileRemoteStatus(
        { ...base, remote: { state: "online", endpointId: "abc", homeRelay: null, error: null } },
        true,
        false,
      ),
      "off",
    );
    assert.equal(
      classifyMobileRemoteStatus(
        { ...base, remote: { state: "online", endpointId: "abc", homeRelay: null, error: null } },
        false,
        true,
      ),
      "off",
    );
  });

  it("normalizes legacy configs with default remote fields", () => {
    assert.deepEqual(normalizeMobileConfig(undefined), DEFAULT_MOBILE_CONFIG);
    assert.deepEqual(normalizeMobileConfig({ enabled: true, port: 44000 }), {
      enabled: true,
      port: 44000,
      bindHost: "",
      machineName: "",
      remote: true,
      webAppUrl: "",
      relayUrl: "",
    });
  });

  it("validates webAppUrl (https only or empty)", () => {
    assert.equal(isValidWebAppUrl(""), true);
    assert.equal(isValidWebAppUrl("   "), true);
    assert.equal(isValidWebAppUrl("https://velox.pages.dev"), true);
    assert.equal(isValidWebAppUrl("https://user.github.io/velox-mobile/"), true);
    assert.equal(isValidWebAppUrl("http://velox.pages.dev"), false);
    assert.equal(isValidWebAppUrl("https://velox.pages.dev/#pair=123"), false);
    assert.equal(isValidWebAppUrl("not a url"), false);
    assert.equal(isValidWebAppUrl("javascript:alert(1)"), false);
  });

  it("validates fields and never allows 0.0.0.0", () => {
    assert.deepEqual(
      validateMobileConfig({
        ...DEFAULT_MOBILE_CONFIG,
        bindHost: " 127.0.0.1 ",
        machineName: " PC ",
        webAppUrl: " https://velox.pages.dev ",
        relayUrl: " https://relay.example.com ",
      }),
      {
        ok: true,
        value: {
          ...DEFAULT_MOBILE_CONFIG,
          bindHost: "127.0.0.1",
          machineName: "PC",
          webAppUrl: "https://velox.pages.dev",
          relayUrl: "https://relay.example.com",
        },
      },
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
    assert.deepEqual(
      validateMobileConfig({ ...DEFAULT_MOBILE_CONFIG, webAppUrl: "http://insecure.example.com" }),
      { ok: false, error: "webAppUrl" },
    );
    assert.deepEqual(
      validateMobileConfig({ ...DEFAULT_MOBILE_CONFIG, relayUrl: "ftp://bad.relay" }),
      { ok: false, error: "relayUrl" },
    );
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
