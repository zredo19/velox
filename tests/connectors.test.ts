import assert from "node:assert/strict";
import test from "node:test";
import {
  categoryChips,
  commandLineOf,
  inCategory,
  isDarkColor,
  splitArgs,
  connectedCount,
  defaultTargets,
  downloadsPackage,
  filterConnectors,
  groupByCategory,
  isConnectorsShortcut,
  missingRequired,
  previewCommand,
  typedValues,
} from "../src/lib/connectors.ts";
import type { ConnectorInfo, ConnectorTarget } from "../src/lib/connectorsTypes.ts";

const connector = (over: Partial<ConnectorInfo>): ConnectorInfo => ({
  id: "x",
  name: "X",
  category: "code",
  description: { en: "Something", es: "Algo" },
  icon: { letter: "X", color: "#000" },
  auth: "none",
  command: "npx",
  args: [],
  env: {},
  fields: [],
  custom: false,
  state: "off",
  installedIn: [],
  fieldValues: {},
  storedSecrets: [],
  commandLine: "npx -y x",
  url: "http://127.0.0.1:43111/mcp/x",
  runtime: { running: false, memoryMb: 0 },
  ...over,
});

const targets: ConnectorTarget[] = [
  { id: "claude", kind: "claude", paths: [] },
  { id: "claude:trabajo", kind: "claude", profile: "trabajo", paths: [] },
  { id: "codex", kind: "codex", paths: [] },
];

test("filter matches name, category label and Spanish description, accent-insensitive", () => {
  const list = [
    connector({ id: "github", name: "GitHub", category: "code" }),
    connector({ id: "notion", name: "Notion", category: "docs", description: { en: "Pages", es: "Páginas y bases" } }),
  ];
  assert.deepEqual(filterConnectors(list, "").length, 2);
  assert.deepEqual(filterConnectors(list, "git").map((c) => c.id), ["github"]);
  assert.deepEqual(filterConnectors(list, "paginas").map((c) => c.id), ["notion"]);
  assert.deepEqual(
    filterConnectors(list, "documentos", (c) => (c === "docs" ? "Documentos" : c)).map((c) => c.id),
    ["notion"],
  );
  assert.deepEqual(filterConnectors(list, "git pages"), []);
});

test("groups follow the category order and keep catalog order", () => {
  const list = [
    connector({ id: "a", category: "web" }),
    connector({ id: "b", category: "code" }),
    connector({ id: "c", category: "weird" }),
    connector({ id: "d", category: "code" }),
  ];
  assert.deepEqual(
    groupByCategory(list).map((g) => [g.category, g.items.map((i) => i.id)]),
    [["code", ["b", "d"]], ["web", ["a"]], ["weird", ["c"]]],
  );
});

test("default targets: every agent for a new connector, current ones when connected", () => {
  assert.deepEqual(defaultTargets(connector({}), targets), ["claude", "claude:trabajo", "codex"]);
  assert.deepEqual(
    defaultTargets(connector({ state: "on", installedIn: ["codex", "gone"] }), targets),
    ["codex"],
  );
});

test("required fields accept a stored secret, values are trimmed", () => {
  const c = connector({
    fields: [
      { key: "token", label: { en: "", es: "" }, kind: "secret", required: true },
      { key: "folder", label: { en: "", es: "" }, kind: "folder", required: true },
    ],
  });
  assert.deepEqual(missingRequired(c, {}), ["token", "folder"]);
  assert.deepEqual(missingRequired({ ...c, storedSecrets: ["token"] }, { folder: " C:\\x " }), []);
  assert.deepEqual(typedValues({ a: " v ", b: "  " }), { a: "v" });
});

test("command preview fills folders and never shows secrets", () => {
  const c = connector({
    commandLine: "npx -y @modelcontextprotocol/server-filesystem {folder}",
    fields: [
      { key: "folder", label: { en: "", es: "" }, kind: "folder", required: true },
      { key: "token", label: { en: "", es: "" }, kind: "secret", required: false },
    ],
  });
  assert.equal(previewCommand(c, {}), "npx -y @modelcontextprotocol/server-filesystem <folder>");
  assert.equal(
    previewCommand(c, { folder: "C:\\My Projects", token: "s3cret" }),
    'npx -y @modelcontextprotocol/server-filesystem "C:\\My Projects"',
  );
});

test("chips list only categories with connectors; 'all' keeps category order", () => {
  const list = [
    connector({ id: "a", category: "web" }),
    connector({ id: "b", category: "code" }),
    connector({ id: "c", category: "custom" }),
  ];
  assert.deepEqual(categoryChips(list), ["all", "code", "web", "custom"]);
  assert.deepEqual(inCategory(list, "all").map((c) => c.id), ["b", "a", "c"]);
  assert.deepEqual(inCategory(list, "web").map((c) => c.id), ["a"]);
});

test("near-black brand colors are detected (GitHub, Notion), others are not", () => {
  assert.equal(isDarkColor("#181717"), true);
  assert.equal(isDarkColor("#000000"), true);
  assert.equal(isDarkColor("#5E6AD2"), false);
  assert.equal(isDarkColor("#3FCF8E"), false);
  assert.equal(isDarkColor("not a color"), false);
});

test("argument splitting and command line quoting", () => {
  assert.deepEqual(splitArgs(`-y  "my pkg" 'a b' --flag=1`), ["-y", "my pkg", "a b", "--flag=1"]);
  assert.deepEqual(splitArgs("   "), []);
  assert.equal(commandLineOf("npx", ["-y", "my pkg"]), 'npx -y "my pkg"');
});

test("misc", () => {
  assert.equal(downloadsPackage({ command: "npx" }), true);
  assert.equal(downloadsPackage({ command: "C:\\bin\\uvx.exe" }), true);
  assert.equal(downloadsPackage({ command: "node" }), false);
  assert.equal(connectedCount([connector({ state: "on" }), connector({ state: "error" }), connector({})]), 2);
  const ev = { ctrlKey: true, shiftKey: true, altKey: false, metaKey: false, key: "K" };
  assert.equal(isConnectorsShortcut(ev), true);
  assert.equal(isConnectorsShortcut({ ...ev, shiftKey: false }), false);
});
