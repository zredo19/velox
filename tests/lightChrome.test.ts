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

  it("lets the shared sky show through the light sidebar with a 3-stop translucent veil", () => {
    const body = ruleBody('[data-color-mode="light"] [data-velox-scene] .velox-sidebar');
    assert.match(body, /background-color:\s*transparent/);
    const stops = [...body.matchAll(/var\(--velox-surface\)\s+(\d+)%/g)].map((m) => Number(m[1]));
    assert.equal(stops.length, 3, `expected 3 gradient stops, got ${stops.length}`);
    assert.ok(stops[0] <= 80 && stops[2] <= 40, `sidebar veil too opaque: ${stops.join(", ")}`);
  });

  it("keeps dark mode sidebar and empty-state veil unchanged", () => {
    const darkSidebar = ruleBody("[data-velox-scene] .velox-sidebar");
    assert.match(darkSidebar, /var\(--velox-surface\)\s+80%/);
    assert.match(darkSidebar, /var\(--velox-surface\)\s+66%/);
    assert.match(darkSidebar, /var\(--velox-surface\)\s+40%/);

    const darkVeil = ruleBody(".velox-empty-veil");
    assert.match(darkVeil, /mix-blend-mode:\s*screen/);
  });

  it("gives light mode translucent titlebar, crumb, active row, and framed terminal sheet", () => {
    const titlebar = ruleBody('[data-color-mode="light"] .velox-titlebar');
    assert.match(titlebar, /var\(--velox-surface\)/);
    assert.match(titlebar, /linear-gradient/);

    const crumb = ruleBody('[data-color-mode="light"] .velox-titlebar-crumb');
    assert.match(crumb, /var\(--velox-modal-bg\)/);
    assert.match(crumb, /linear-gradient/);

    const activeRow = ruleBody(
      '[data-color-mode="light"] .velox-row-active,\n[data-color-mode="light"] .velox-row-active:hover',
    );
    assert.match(activeRow, /var\(--velox-modal-bg\)/);
    assert.match(activeRow, /var\(--velox-accent\)/);

    const termFrame = ruleBody('[data-color-mode="light"] .velox-term-frame');
    assert.match(termFrame, /padding:/);
    const termSheet = ruleBody('[data-color-mode="light"] .velox-term-sheet');
    assert.match(termSheet, /var\(--velox-border\)/);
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
