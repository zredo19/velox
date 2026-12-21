import { describe, it, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const store = new Map<string, string>();
let storageThrows = false;
(globalThis as { window?: unknown }).window = {
  localStorage: {
    getItem(key: string) {
      if (storageThrows) throw new Error("denied");
      return store.has(key) ? store.get(key)! : null;
    },
    setItem(key: string, value: string) {
      if (storageThrows) throw new Error("denied");
      store.set(key, value);
    },
  },
};

const { loadHudMode, saveHudMode, HUD_MODE_STORAGE_KEY } = await import("../src/hud/hudPref.ts");
const { isVeloxGlobalShortcut } = await import("../src/lib/shortcuts.ts");

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");

describe("hudPref", () => {
  beforeEach(() => {
    store.clear();
    storageThrows = false;
  });

  it("defaults to OFF", () => {
    assert.equal(HUD_MODE_STORAGE_KEY, "velox.hudMode");
    assert.equal(loadHudMode(), false);
  });

  it("round-trips ON and OFF through localStorage", () => {
    saveHudMode(true);
    assert.equal(store.get("velox.hudMode"), "1");
    assert.equal(loadHudMode(), true);
    saveHudMode(false);
    assert.equal(loadHudMode(), false);
  });

  it("ignores garbage and storage errors", () => {
    store.set("velox.hudMode", "yes");
    assert.equal(loadHudMode(), false);
    storageThrows = true;
    assert.equal(loadHudMode(), false);
    assert.doesNotThrow(() => saveHudMode(true));
  });
});

describe("App HUD integration", () => {
  const app = read("../src/App.tsx");

  it("loads HudMode lazily", () => {
    assert.match(app, /const HudMode = lazy\(\(\) => import\("\.\/hud\/HudMode"\)\)/);
    assert.doesNotMatch(app, /import\s+HudMode\s+from/);
  });

  it("mounts HudMode only while hudOn", () => {
    assert.match(app, /\{hudOn && \(\s*<Suspense fallback=\{null\}>\s*<HudMode/);
    assert.match(app, /data-hud-mode=\{hudOn \? "" : undefined\}/);
  });

  it("hides the theme background while the HUD is on", () => {
    assert.match(app, /\{showBackground && !hudOn && <ThemeBackground/);
  });

  it("marks the split root so the HUD can place it with CSS only", () => {
    assert.match(read("../src/components/SplitView.tsx"), /data-velox-split/);
  });

  it("exits the HUD via handleToggleHud when opening the graph or selecting a remote session", () => {
    const graphMatch = app.match(/const handleToggleGraph = useCallback\(\(\) => \{[\s\S]*?\}, \[[^\]]*\]\);/);
    assert.ok(graphMatch, "handleToggleGraph should exist");
    assert.match(graphMatch[0], /!graphOpen && hudStateRef\.current === "on"\) handleToggleHud\(\)/);

    const remoteMatch = app.match(/const handleSelectRemoteTarget = useCallback\([\s\S]*?\}, \[[^\]]*\]\);/);
    assert.ok(remoteMatch, "handleSelectRemoteTarget should exist");
    assert.match(remoteMatch[0], /hudStateRef\.current === "on"\) handleToggleHud\(\)/);
  });
});

describe("hud.css scope", () => {
  it("scopes every selector under [data-hud-mode]", () => {
    const css = read("../src/hud/hud.css")
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/@keyframes[^{]+\{(?:[^{}]*\{[^{}]*\})*[^{}]*\}/g, "");
    const preludes: string[] = [];
    // Collect every rule prelude (text before "{"), skipping at-rules like @media / @supports.
    for (const m of css.matchAll(/([^{}]+)\{/g)) {
      const prelude = m[1].trim();
      if (!prelude || prelude.startsWith("@")) continue;
      preludes.push(prelude);
    }
    assert.ok(preludes.length > 10, "hud.css should have rules");
    for (const prelude of preludes) {
      for (const sel of prelude.split(",")) {
        assert.match(sel.trim(), /\[data-hud-mode\]/, `unscoped selector: ${sel.trim()}`);
      }
    }
  });

  it("is imported only by HudMode", () => {
    assert.match(read("../src/hud/HudMode.tsx"), /import "\.\/hud\.css"/);
    assert.doesNotMatch(read("../src/App.tsx"), /hud\.css/);
  });
});

describe("HUD round 3 full-bleed & cinema (S15)", () => {
  const hudMode = read("../src/hud/HudMode.tsx");
  const topStrip = read("../src/hud/panels/TopStrip.tsx");
  const css = read("../src/hud/hud.css");

  it("keeps leader hudChrome.css import intact in HudMode", () => {
    assert.match(hudMode, /import "\.\/hudChrome\.css";/);
  });

  it("renders hero in a full-bleed stage behind transparent floating window frame", () => {
    assert.match(hudMode, /className="hud-hero-stage"/);
    assert.match(hudMode, /viewRect=\{viewRect\}/);
    assert.match(css, /\.hud-hero-stage\s*\{[^}]*inset:\s*0;[^}]*z-index:\s*0;/);
    assert.match(css, /\.hud-hero-slot\s*\{[^}]*pointer-events:\s*none;/);
  });

  it("wires CINEMA button and hides SplitView visually without unmounting", () => {
    assert.match(topStrip, /CINEMA/);
    assert.match(hudMode, /data-hud-cinema=\{cinema \? "" : undefined\}/);
    assert.match(css, /\[data-hud-cinema\]\)\s*\[data-velox-split\]\s*\{[^}]*opacity:\s*0;[^}]*pointer-events:\s*none;/);
    assert.doesNotMatch(css, /\[data-hud-cinema\]\)\s*\[data-velox-split\]\s*\{[^}]*display:\s*none/);
  });
});

describe("HUD shortcut", () => {
  const key = (k: string, shift = true) =>
    ({ ctrlKey: true, shiftKey: shift, altKey: false, metaKey: false, key: k }) as KeyboardEvent;

  it("Ctrl+Shift+E is a Velox shortcut, plain Ctrl+E stays with the terminal", () => {
    assert.equal(isVeloxGlobalShortcut(key("E")), true);
    assert.equal(isVeloxGlobalShortcut(key("e", false)), false);
  });

  it("previous Ctrl+Shift shortcuts still hold", () => {
    assert.equal(isVeloxGlobalShortcut(key("G")), true);
    assert.equal(isVeloxGlobalShortcut(key("Y")), true);
  });
});
