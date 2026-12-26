import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { EMPTY_SPOTIFY_STATE, type SpotifyState } from "../src/lib/spotify.ts";
import {
  desktopStep,
  errorAfterState,
  mergeWebPlayer,
  parseSpotifyLink,
  playRoutes,
  problemOf,
  searchUri,
} from "../src/lib/spotifyMode.ts";
import { createPlayerManager, type SdkNamespace } from "../src/lib/spotifyPlayer.ts";

const st = (patch: Partial<SpotifyState> = {}): SpotifyState => ({ ...EMPTY_SPOTIFY_STATE, ...patch });
const track = { uri: "smtc:A:B", name: "B", artists: "A", album: "C", image: null, durationMs: 1000 };

describe("Spotify mode choice", () => {
  it("uses the desktop app when there is no login", () => {
    assert.deepEqual(playRoutes(st({ desktopInstalled: true })), ["desktop"]);
    assert.deepEqual(playRoutes(st()), []);
  });

  it("plays in Velox with a working app login and falls back to the desktop app", () => {
    const s = st({ loggedIn: true, webMode: true, desktopInstalled: true });
    assert.deepEqual(playRoutes(s), ["velox", "desktop"]);
    assert.deepEqual(playRoutes({ ...s, desktopInstalled: false }), ["velox"]);
    assert.deepEqual(playRoutes(s, true), ["desktop", "velox"]);
  });

  it("goes straight to the desktop app when Spotify refused the saved login", () => {
    const s = st({ loggedIn: true, webMode: true, reconnect: true, desktopInstalled: true });
    assert.deepEqual(playRoutes(s), ["desktop"]);
  });

  it("keeps librespot as the last resort only", () => {
    const s = st({ loggedIn: true, desktopInstalled: true });
    assert.deepEqual(playRoutes(s), ["desktop", "librespot"]);
    assert.deepEqual(playRoutes({ ...s, desktopInstalled: false }), ["librespot"]);
  });

  it("tells apart live, closed and missing desktop app", () => {
    assert.equal(desktopStep(st({ desktopDetected: true })), "live");
    assert.equal(desktopStep(st({ desktopInstalled: true })), "open");
    assert.equal(desktopStep(st()), "missing");
  });
});

describe("Spotify state shown to the user", () => {
  const backend = st({
    loggedIn: true,
    webMode: true,
    source: "smtc",
    sourceName: "Spotify Desktop",
    desktopDetected: true,
    track,
    playing: true,
  });
  const web = { ready: true, track: { ...track, name: "Web" }, playing: true, positionMs: 5, positionAt: 6, shuffle: false };

  it("shows the desktop session while the Velox player is not loaded", () => {
    const s = mergeWebPlayer(backend, null, false);
    assert.equal(s.source, "smtc");
    assert.equal(s.track?.name, "B");
    assert.equal(s.connected, false);
    assert.equal(s.connecting, false);
  });

  it("shows the Velox player once it has a track", () => {
    const s = mergeWebPlayer(backend, web, false);
    assert.equal(s.source, "web");
    assert.equal(s.track?.name, "Web");
  });

  it("follows the desktop app when the Velox track is paused and the desktop plays", () => {
    const paused = { ...web, playing: false };
    assert.equal(mergeWebPlayer(backend, paused, false).source, "smtc");
    assert.equal(mergeWebPlayer({ ...backend, playing: false }, paused, false).source, "web");
  });
});

describe("Spotify errors", () => {
  it("maps backend codes, and never shows raw text", () => {
    assert.deepEqual(problemOf("Invalid input: spotify:session_expired"), { code: "session_expired" });
    assert.deepEqual(problemOf("spotify:rate_limited:42"), { code: "rate_limited", seconds: 42 });
    assert.deepEqual(problemOf("Spotify respondió HTTP 500"), { code: "unknown" });
    assert.deepEqual(problemOf("spotify:made_up"), { code: "unknown" });
  });

  it("clears an error once the thing works again, not on unrelated updates", () => {
    const idle = st();
    const playing = st({ playing: true, track });
    assert.equal(errorAfterState("spotify:offline", idle, playing), null);
    assert.equal(errorAfterState("spotify:offline", idle, idle), "spotify:offline");
    assert.equal(errorAfterState("spotify:offline", playing, playing), "spotify:offline");
    assert.equal(errorAfterState("spotify:session_expired", idle, st({ reconnect: true })), null);
    const next = st({ playing: true, track: { ...track, uri: "smtc:A:Z" } });
    assert.equal(errorAfterState("spotify:offline", playing, next), null);
    assert.equal(
      errorAfterState("spotify:session_expired", st({ reconnect: true }), st({ loggedIn: true })),
      null,
    );
  });
});

describe("Spotify links without an account", () => {
  it("reads links and URIs, and rejects everything else", () => {
    const id = "4uLU6hMCjMI75M1A2tKUQC";
    assert.equal(parseSpotifyLink(`spotify:track:${id}`), `spotify:track:${id}`);
    assert.equal(
      parseSpotifyLink(` https://open.spotify.com/intl-es/playlist/${id}?si=abc `),
      `spotify:playlist:${id}`,
    );
    assert.equal(parseSpotifyLink(`https://evil.com/track/${id}`), null);
    assert.equal(parseSpotifyLink("spotify:track:../x"), null);
    assert.equal(parseSpotifyLink("daft punk"), null);
  });

  it("builds a search URI", () => {
    assert.equal(searchUri(" bad bunny ñ "), "spotify:search:bad%20bunny%20%C3%B1");
    assert.equal(searchUri("  "), null);
  });
});

/** Fake SDK: `behave` decides what the n-th created player does on connect. */
function fakeSdk(
  behave: (n: number, fire: (event: string, arg?: unknown) => void, askToken: () => void) => boolean,
) {
  const created: { disconnected: boolean }[] = [];
  class Player {
    handlers = new Map<string, (arg: never) => void>();
    record = { disconnected: false };
    opts: { getOAuthToken: (cb: (t: string) => void) => void };
    constructor(opts: { getOAuthToken: (cb: (t: string) => void) => void }) {
      this.opts = opts;
      created.push(this.record);
    }
    addListener(event: string, cb: (arg: never) => void) {
      this.handlers.set(event, cb);
      return true;
    }
    connect() {
      return Promise.resolve(
        behave(
          created.length,
          (event, arg) => this.handlers.get(event)?.(arg as never),
          () => this.opts.getOAuthToken(() => {}),
        ),
      );
    }
    disconnect() {
      this.record.disconnected = true;
    }
  }
  return { created, sdk: { Player } as unknown as SdkNamespace };
}

describe("Web Playback player lifecycle", () => {
  const deps = (sdk: SdkNamespace, extra = {}) => ({
    loadSdk: () => Promise.resolve(sdk),
    getToken: () => Promise.resolve("t"),
    setDevice: () => Promise.resolve(),
    onState: () => {},
    onProblem: () => {},
    readyTimeoutMs: 20,
    ...extra,
  });

  it("throws away a player that never becomes ready and builds a new one next time", async () => {
    const { created, sdk } = fakeSdk((n, fire) => {
      if (n > 1) fire("ready", { device_id: "d2" });
      return true;
    });
    const m = createPlayerManager(deps(sdk));
    await assert.rejects(m.ensure(0.5), (e) => e === "spotify:player_failed");
    assert.equal(created[0].disconnected, true);
    await m.ensure(0.5);
    assert.equal(created.length, 2);
    assert.equal(m.ready(), true);
  });

  it("fails at once, with the reason, when Spotify rejects the login, plan or DRM", async () => {
    for (const [event, code] of [
      ["authentication_error", "spotify:session_rejected"],
      ["initialization_error", "spotify:drm"],
      ["account_error", "spotify:premium"],
    ]) {
      const { created, sdk } = fakeSdk((_n, fire) => {
        fire(event, { message: "x" });
        return true;
      });
      const m = createPlayerManager(deps(sdk, { readyTimeoutMs: 5000 }));
      await assert.rejects(m.ensure(0.5), (e) => e === code);
      assert.equal(m.ready(), false);
      assert.equal(created[0].disconnected, true);
    }
  });

  it("fails at once when there is no token instead of waiting for the timeout", async () => {
    const { sdk } = fakeSdk((_n, _fire, askToken) => {
      askToken();
      return true;
    });
    const m = createPlayerManager(
      deps(sdk, { readyTimeoutMs: 5000, getToken: () => Promise.reject("spotify:session_expired") }),
    );
    await assert.rejects(m.ensure(0.5), (e) => e === "spotify:session_expired");
  });

  it("shares one start between callers and reuses a ready player", async () => {
    const { created, sdk } = fakeSdk((_n, fire) => {
      fire("ready", { device_id: "d" });
      return true;
    });
    const m = createPlayerManager(deps(sdk));
    await Promise.all([m.ensure(0.5), m.ensure(0.5)]);
    await m.ensure(0.5);
    assert.equal(created.length, 1);
  });

  it("starts over when a ready player lost its connection", async () => {
    let drop: () => void = () => {};
    const { created, sdk } = fakeSdk((_n, fire) => {
      fire("ready", { device_id: "d" });
      drop = () => fire("not_ready", { device_id: "d" });
      return true;
    });
    const m = createPlayerManager(deps(sdk));
    await m.ensure(0.5);
    drop();
    assert.equal(m.ready(), false);
    await m.ensure(0.5);
    assert.equal(created.length, 2);
  });
});

describe("useSpotify wiring", () => {
  const hook = readFileSync(new URL("../src/hooks/useSpotify.ts", import.meta.url), "utf8");
  const panel = readFileSync(new URL("../src/components/SpotifyPanel.tsx", import.meta.url), "utf8");

  it("does not load the SDK from a state update or from opening the panel", () => {
    const setBackend = hook.slice(hook.indexOf("function setBackend"), hook.indexOf("function setError"));
    assert.ok(setBackend.length > 0);
    assert.doesNotMatch(setBackend, /ensureWebPlayer|startWeb/);
    assert.doesNotMatch(panel, /spotifyConnect\(/);
  });
});
