import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { EMPTY_SPOTIFY_STATE, errorText, formatMs } from "../src/lib/spotify.ts";

describe("Spotify instant sync state defaults and helpers", () => {
  it("initializes EMPTY_SPOTIFY_STATE with SMTC-ready defaults", () => {
    assert.equal(EMPTY_SPOTIFY_STATE.source, "none");
    assert.equal(EMPTY_SPOTIFY_STATE.sourceName, null);
    assert.equal(EMPTY_SPOTIFY_STATE.desktopDetected, false);
    assert.equal(EMPTY_SPOTIFY_STATE.loggedIn, false);
    assert.equal(EMPTY_SPOTIFY_STATE.track, null);
  });

  it("formats durations and normalizes backend error messages", () => {
    assert.equal(formatMs(0), "0:00");
    assert.equal(formatMs(187_400), "3:07");
    assert.equal(formatMs(-500), "0:00");
    assert.equal(errorText("Invalid input: No active Spotify session"), "No active Spotify session");
    assert.equal(errorText(new Error("boom")), "boom");
  });
});

describe("TitleBar & SpotifyPanel instant-access invariants", () => {
  it("mounts SpotifyTitleBarButton unconditionally and keeps a single FlowPanel in TitleBar", () => {
    const titleBar = readFileSync(new URL("../src/components/TitleBar.tsx", import.meta.url), "utf8");
    assert.match(titleBar, /<SpotifyTitleBarButton\b/);
    assert.doesNotMatch(titleBar, /<FlowMusicButton\s+activeOnly/);
    const panelMounts = titleBar.match(/<FlowPanel\b/g) ?? [];
    assert.equal(panelMounts.length, 1, "TitleBar should mount exactly one FlowPanel");
  });

  it("routes SMTC sessions directly to NowPlaying and Lyrics without blocking behind a Client ID wizard", () => {
    const panel = readFileSync(new URL("../src/components/SpotifyPanel.tsx", import.meta.url), "utf8");
    assert.match(panel, /const hasLiveSession = sp\.loggedIn \|\| sp\.track !== null \|\| sp\.desktopDetected;/);
    assert.match(panel, /spotifyQuickLogin\(\)/);
    assert.match(panel, /spotifyOpenApp\(\)/);
    assert.match(panel, /function CustomAppDisclosure/);
  });

  it("does not hijack Escape from terminals when FlowPanel is pinned", () => {
    const flow = readFileSync(new URL("../src/components/FlowMusic.tsx", import.meta.url), "utf8");
    assert.match(flow, /if \(pinned && !ref\.current\?\.contains\(document\.activeElement\)\) return;/);
  });

  it("does not hijack Flow Play / Ctrl+Shift+F when SMTC Spotify is merely paused and not lastUsed", () => {
    const hook = readFileSync(new URL("../src/hooks/useSpotify.ts", import.meta.url), "utf8");
    assert.match(hook, /return sp\.playing \|\| \(wasLastUsed && sp\.track !== null\);/);
    assert.doesNotMatch(hook, /state\.source === "smtc" && state\.track !== null/);
  });
});
