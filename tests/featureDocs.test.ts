// docs/features must name everything Velox exposes, so nobody rebuilds a feature that exists.
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";

const root = new URL("../", import.meta.url);
const read = (path: string) => readFileSync(new URL(path, root), "utf8").replace(/\r\n/g, "\n");

const docNames = readdirSync(new URL("docs/features/", root)).filter((f) => f.endsWith(".md"));
const areaNames = docNames.filter((f) => f !== "README.md");
const areas = areaNames.map((f) => read(`docs/features/${f}`)).join("\n");

const documented = new Set<string>();
for (const [, code] of areas.matchAll(/`([^`\n]+)`/g)) {
  for (const word of code.match(/[\w-]+/g) ?? []) documented.add(word);
}

function assertDocumented(what: string, names: string[], atLeast: number) {
  // A parser that stops matching the source would otherwise pass with nothing to check.
  assert.ok(names.length >= atLeast, `only ${names.length} ${what} found in the source`);
  const missing = [...new Set(names)].filter((n) => !documented.has(n));
  assert.deepEqual(missing, [], `${what} missing from docs/features`);
}

const all = (source: string, pattern: RegExp) => [...source.matchAll(pattern)].map((m) => m[1]);

test("every Tauri command is documented", () => {
  const handler = read("src-tauri/src/lib.rs").match(/generate_handler!\[([\s\S]*?)\n\s*\]\)/);
  assert.ok(handler);
  assertDocumented("Tauri commands", all(handler[1], /^\s*(?:\w+::)+(\w+),?/gm), 100);
});

test("every velox-team MCP tool is documented", () => {
  const source = read("src-tauri/src/team/mcp.rs");
  assertDocumented("MCP tools", all(source, /"name": "(\w+)",\s*"description"/g), 14);
});

test("every velox CLI command is documented", () => {
  const help = read("src-tauri/src/session/bootstrap.rs");
  const commands = all(help, /^ {2}velox ([a-z]+) /gm);
  assertDocumented("CLI commands", commands, 10);
  for (const command of new Set(commands)) {
    assert.ok(areas.includes(`velox ${command}`), `\`velox ${command}\` missing from docs/features`);
  }
});

test("every config key is documented", () => {
  const source = read("src-tauri/src/domain/config.rs");
  const structs = all(source, /pub struct \w+ \{\n([\s\S]*?)\n\}/g);
  const keys = structs
    .flatMap((body) => all(body, /^ {4}pub (\w+):/gm))
    .map((key) => key.replace(/_(\w)/g, (_, c: string) => c.toUpperCase()));
  assertDocumented("config keys", keys, 40);
});

test("the index links every area file", () => {
  const index = read("docs/features/README.md");
  for (const name of areaNames) assert.ok(index.includes(`](${name})`), `${name} is not in the index`);
});

test("the source paths named in the docs exist", () => {
  const paths = all(areas, /`((?:src|src-tauri|tests|scripts|landing|docs|\.github)\/[\w./-]+)`/g);
  const missing = [...new Set(paths)].filter((p) => !existsSync(new URL(p, root)));
  assert.deepEqual(missing, []);
});
