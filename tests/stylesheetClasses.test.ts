import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

/** `.velox-*` classes a stylesheet styles. */
function veloxClasses(path: string): Set<string> {
  const css = readFileSync(new URL(`../${path}`, import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
  return new Set(css.match(/\.velox-[a-zA-Z0-9_-]+/g) ?? []);
}

// These load the first time their view opens and stay loaded, so a shared name would restyle the
// rest of the app from then on: the graph's message comet used to hide the sidebar's working ring.
for (const lazySheet of ["src/components/graph/graph.css", "src/hud/hud.css", "src/hud/hudChrome.css"]) {
  test(`${lazySheet} does not restyle classes of index.css`, () => {
    const base = veloxClasses("src/index.css");
    assert.ok(base.has(".velox-comet"));
    assert.deepEqual([...veloxClasses(lazySheet)].filter((c) => base.has(c)), []);
  });
}
