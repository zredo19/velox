import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("../src/index.css", import.meta.url), "utf8");
const rowSrc = readFileSync(
  new URL("../src/components/sidebar/SidebarSessionRow.tsx", import.meta.url),
  "utf8",
);

function ruleBody(selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\n/g, "\\r?\\n");
  const re = new RegExp(`${escaped}\\s*\\{([\\s\\S]*?)\\}`, "m");
  const m = css.match(re);
  assert.ok(m, `Expected CSS rule for ${selector}`);
  return m[1];
}

describe("light chrome parity", () => {
  it("never introduces backdrop-filter over live canvases", () => {
    assert.doesNotMatch(css, /backdrop-filter\s*:/);
  });

  it("floats the sidebar as its own panel and lets the shared sky show through it", () => {
    const panel = ruleBody("\n.velox-sidebar");
    assert.match(panel, /border-radius:/);
    assert.match(panel, /height:\s*calc\(100% - 8px\)/);

    const veil = (selector: string) =>
      Number(ruleBody(selector).match(/var\(--velox-surface\)\s+(\d+)%, transparent/)?.[1] ?? 100);
    const dark = veil("\n[data-velox-scene] .velox-sidebar");
    const light = veil('[data-color-mode="light"] [data-velox-scene] .velox-sidebar');
    assert.ok(dark >= 15 && dark <= 40, `dark veil: clear like glass, but still a panel: ${dark}`);
    assert.ok(light >= 15 && light <= 40, `light veil: clear like glass, but still a panel: ${light}`);
    assert.match(ruleBody("\n.velox-sidebar,\n.velox-glass"), /background-image:/, "the sheen");
    assert.match(ruleBody("\n.velox-sidebar::before,\n.velox-glass::before"), /pointer-events: none/, "the rim never takes a click");
  });

  it("keeps the dark empty-state veil unchanged", () => {
    assert.match(ruleBody(".velox-empty-veil"), /mix-blend-mode:\s*screen/);
  });

  it("marks the open session with one sliding pill of the theme's own colors, never a solid one", () => {
    const tint = css.match(/\n\.velox-selection-pill,\r?\n\.velox-row-solid,[^{]*\{([^}]*)\}/)?.[1] ?? "";
    assert.match(tint, /background-color: color-mix\(.*var\(--velox-accent\).*, transparent\)/);
    assert.match(ruleBody("\n.velox-primary-pill"), /background-color: color-mix\(.*, transparent\)/);
    assert.doesNotMatch(css, /--velox-pill-solid|\.velox-row-selected[^>{]*\{\s*--velox-ink/);
    assert.match(ruleBody(".velox-selection-pill[data-slide]"), /transform \d+ms/);
    const reduced = css.slice(css.indexOf("@media (prefers-reduced-motion: reduce)"));
    assert.doesNotMatch(
      reduced,
      /velox-selection-pill|velox-sidebar-shell/,
      'Windows "Best performance" sets reduced motion for everyone: these short slides stay',
    );
  });

  it("shows the actions of a session just opened only once the pill has arrived", () => {
    const delay = ruleBody(".velox-row-selected > .velox-row-actions").match(/(\d+)ms backwards/)?.[1];
    assert.ok(Number(delay) >= 340, `actions come after the 380ms slide, got ${delay}`);
    assert.match(css, /@keyframes velox-row-actions-in \{\s*from \{[^}]*visibility: hidden/);
  });

  it("keeps the light title bar crumb translucent and the lit row of Settings", () => {
    assert.match(ruleBody('[data-color-mode="light"] .velox-titlebar-crumb'), /var\(--velox-modal-bg\)/);
    const activeRow = ruleBody(
      '[data-color-mode="light"] .velox-row-active,\n[data-color-mode="light"] .velox-row-active:hover',
    );
    assert.match(activeRow, /var\(--velox-modal-bg\)/);
    assert.match(activeRow, /var\(--velox-accent\)/);
  });

  it("runs the sky edge to edge behind the terminal, with no light-only frame", () => {
    assert.doesNotMatch(css, /\.velox-term-(frame|sheet)|"light"\] \.xterm \{/);
  });

  it("keeps the EmptyState nebula plate and light card shadows in light mode", () => {
    const veil = ruleBody('[data-color-mode="light"] .velox-empty-veil');
    assert.doesNotMatch(veil, /display:\s*none/);
    assert.match(veil, /mix-blend-mode:\s*multiply/);

    const card = ruleBody('[data-color-mode="light"] .velox-empty-card');
    assert.match(card, /box-shadow:/);
    const cardHover = ruleBody('[data-color-mode="light"] .velox-empty-card:hover');
    assert.match(cardHover, /box-shadow:/);
  });

  it("keeps sleeping session rows and icons legible in light mode", () => {
    assert.match(rowSrc, /velox-row-asleep/);
    const asleepRow = ruleBody('[data-color-mode="light"] .velox-row-asleep');
    const rowOpacity = Number(asleepRow.match(/opacity:\s*([0-9.]+)/)?.[1] ?? 0);
    assert.ok(rowOpacity >= 0.8, `expected light sleeping row opacity >= 0.8, got ${rowOpacity}`);

    const asleepIcon = ruleBody('[data-color-mode="light"] .velox-agent-asleep');
    const iconOpacity = Number(asleepIcon.match(/opacity:\s*([0-9.]+)/)?.[1] ?? 0);
    assert.ok(iconOpacity >= 0.7, `expected light sleeping icon opacity >= 0.7, got ${iconOpacity}`);
  });
});
