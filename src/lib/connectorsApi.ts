/** Connector IPC (lane K) plus the browser-dev mock, spread into `veloxApi` by `tauri.ts`. */
import { invoke } from "@tauri-apps/api/core";
import { commandLineOf } from "./connectors.ts";
import type {
  ConnectorField,
  ConnectorInfo,
  ConnectorTestResult,
  ConnectorsOverview,
  CustomConnectorDef,
  DisableConnectorResult,
  EnableConnectorResult,
  ImportCandidate,
} from "./connectorsTypes.ts";

export const connectorsTauriApi = {
  listConnectors: () => invoke<ConnectorsOverview>("list_connectors"),
  /** `fields` holds typed values; secrets left empty keep the stored ones. */
  enableConnector: (id: string, fields: Record<string, string>, targets: string[]) =>
    invoke<EnableConnectorResult>("enable_connector", { id, fields, targets }),
  disableConnector: (id: string, removeSecrets: boolean) =>
    invoke<DisableConnectorResult>("disable_connector", { id, removeSecrets }),
  /** With `fields`: a throwaway run with those values; without: through the gateway. */
  testConnector: (id: string, fields: Record<string, string> | null) =>
    invoke<ConnectorTestResult>("test_connector", { id, fields }),
  /** `link`: "docs" or a field key (its "where do I get it?" page). */
  openConnectorLink: (id: string, link: string) =>
    invoke<void>("open_connector_link", { id, link }),
  /** Phase 2: returns the new connector's id. */
  addCustomConnector: (def: CustomConnectorDef) =>
    invoke<string>("add_custom_connector", { def }),
  removeCustomConnector: (id: string) =>
    invoke<ConnectorsOverview>("remove_custom_connector", { id }),
  listImportCandidates: () => invoke<ImportCandidate[]>("list_import_candidates"),
  /** Returns the new connector's id. */
  importClaudeMcp: (configPath: string, name: string) =>
    invoke<string>("import_claude_mcp", { configPath, name }),
};

const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));

type CatalogJsonEntry = Omit<
  ConnectorInfo,
  "custom" | "state" | "error" | "installedIn" | "fieldValues" | "storedSecrets" | "commandLine" | "url" | "runtime"
>;

function asInfo(e: CatalogJsonEntry, custom: boolean): ConnectorInfo {
  return {
    ...e,
    custom,
    state: "off",
    installedIn: [],
    fieldValues: {},
    storedSecrets: [],
    commandLine: commandLineOf(e.command, e.args, e.fields),
    url: `http://127.0.0.1:43111/mcp/${e.id}`,
    runtime: { running: false, memoryMb: 0 },
  };
}

function customEntry(id: string, name: string, description: string, command: string, args: string[], fields: ConnectorField[]): ConnectorInfo {
  return asInfo(
    {
      id,
      name,
      category: "custom",
      description: { en: description, es: description },
      icon: { letter: name.slice(0, 2).toUpperCase(), color: "#6366f1" },
      auth: args.includes("mcp-remote") ? "oauth" : fields.some((f) => f.kind === "secret") ? "token" : "none",
      command,
      args,
      env: Object.fromEntries(fields.map((f) => [f.key, `{${f.key}}`])),
      fields,
    },
    true,
  );
}

/** In-memory connectors for `pnpm dev` in a browser, built from the real `catalog.json`. */
export function createConnectorsMock() {
  let overview: ConnectorsOverview | null = null;

  const load = async (): Promise<ConnectorsOverview> => {
    if (overview) return overview;
    // Dev-only: the browser preview shows the real catalog (names, descriptions, commands).
    const raw = (await import("../../src-tauri/src/connectors/catalog.json?raw")).default;
    const connectors = (JSON.parse(raw) as { connectors: CatalogJsonEntry[] }).connectors.map((e) =>
      asInfo(e, false),
    );
    const patch = (id: string, p: Partial<ConnectorInfo>) => {
      const i = connectors.findIndex((c) => c.id === id);
      if (i >= 0) connectors[i] = { ...connectors[i], ...p };
    };
    patch("github", {
      state: "on",
      installedIn: ["claude", "claude:trabajo", "antigravity"],
      storedSecrets: ["token"],
      runtime: { running: true, memoryMb: 61.4 },
    });
    patch("postgres", {
      state: "error",
      error: "Secret 'databaseUri' is missing from the Credential Manager",
      installedIn: ["claude"],
    });
    overview = {
      gatewayPort: 43111,
      targets: [
        { id: "claude", kind: "claude", paths: ["C:\\Users\\dev\\.claude.json"] },
        {
          id: "claude:trabajo",
          kind: "claude",
          profile: "trabajo",
          paths: ["C:\\Users\\dev\\.claude-trabajo\\.claude.json"],
        },
        {
          id: "antigravity",
          kind: "antigravity",
          paths: ["C:\\Users\\dev\\.gemini\\config\\mcp_config.json"],
        },
        { id: "codex", kind: "codex", paths: ["C:\\Users\\dev\\.codex\\config.toml"] },
      ],
      connectors,
    };
    return overview;
  };

  const setConnectors = async (fn: (list: ConnectorInfo[]) => ConnectorInfo[]) => {
    const current = await load();
    overview = { ...current, connectors: fn(current.connectors) };
    return overview;
  };
  const update = (id: string, patch: Partial<ConnectorInfo>) =>
    setConnectors((list) => list.map((c) => (c.id === id ? { ...c, ...patch } : c)));

  return {
    listConnectors: async (): Promise<ConnectorsOverview> => {
      await delay(200);
      return load();
    },
    enableConnector: async (
      id: string,
      fields: Record<string, string>,
      targets: string[],
    ): Promise<EnableConnectorResult> => {
      await delay(600);
      const entry = (await load()).connectors.find((c) => c.id === id);
      const secrets = (entry?.fields ?? [])
        .filter((f) => f.kind === "secret" && (fields[f.key] ?? "").trim() !== "")
        .map((f) => f.key);
      const next = await update(id, {
        state: "on",
        error: undefined,
        installedIn: targets,
        storedSecrets: [...new Set([...(entry?.storedSecrets ?? []), ...secrets])],
      });
      return {
        outcome: {
          backend: id,
          url: `http://127.0.0.1:43111/mcp/${id}`,
          targets: targets.map((target) => ({ target, ok: true })),
        },
        overview: next,
      };
    },
    disableConnector: async (id: string, removeSecrets: boolean): Promise<DisableConnectorResult> => {
      await delay(400);
      const next = await update(id, {
        state: "off",
        error: undefined,
        installedIn: [],
        ...(removeSecrets ? { storedSecrets: [] } : {}),
      });
      return { outcome: { skipped: [] }, overview: next };
    },
    openConnectorLink: async (id: string, link: string): Promise<void> => {
      console.info("[connectors mock] open link", id, link);
    },
    testConnector: async (id: string): Promise<ConnectorTestResult> => {
      await delay(900);
      if (id === "postgres") throw new Error("MCP backend 'postgres-test': connection refused");
      return { toolCount: 23, tools: Array.from({ length: 23 }, (_, i) => `tool_${i + 1}`) };
    },
    addCustomConnector: async (def: CustomConnectorDef): Promise<string> => {
      await delay(300);
      const id = def.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "custom";
      const url = def.url?.trim();
      const command = url ? "npx" : (def.command ?? "");
      const args = url ? ["-y", "mcp-remote", url] : def.args;
      const fields: ConnectorField[] = def.env.map((v) => ({
        key: v.name,
        label: { en: v.name, es: v.name },
        kind: v.secret ? "secret" : "text",
        required: v.secret,
      }));
      await setConnectors((list) => [
        ...list,
        customEntry(id, def.name, def.description || url || command, command, args, fields),
      ]);
      return id;
    },
    removeCustomConnector: async (id: string): Promise<ConnectorsOverview> => {
      await delay(200);
      return setConnectors((list) => list.filter((c) => c.id !== id));
    },
    listImportCandidates: async (): Promise<ImportCandidate[]> => {
      await delay(250);
      const ids = (await load()).connectors.map((c) => c.id);
      return [
        {
          name: "jira",
          configPath: "C:\\Users\\dev\\.claude.json",
          profile: null,
          summary: "npx -y jira-mcp",
          envNames: ["JIRA_TOKEN"],
          alreadyImported: ids.includes("jira"),
        },
        {
          name: "docs",
          configPath: "C:\\Users\\dev\\.claude-trabajo\\.claude.json",
          profile: "trabajo",
          summary: "https://docs.example.com/mcp",
          envNames: [],
          alreadyImported: ids.includes("docs"),
        },
      ];
    },
    importClaudeMcp: async (_configPath: string, name: string): Promise<string> => {
      await delay(300);
      const remote = name === "docs";
      const args = remote ? ["-y", "mcp-remote", "https://docs.example.com/mcp"] : ["-y", `${name}-mcp`];
      const fields: ConnectorField[] = remote
        ? []
        : [{ key: "JIRA_TOKEN", label: { en: "JIRA_TOKEN", es: "JIRA_TOKEN" }, kind: "secret", required: true }];
      await setConnectors((list) => [
        ...list,
        { ...customEntry(name, name, "Imported from Claude Code", "npx", args, fields), storedSecrets: remote ? [] : ["JIRA_TOKEN"] },
      ]);
      return name;
    },
  };
}
