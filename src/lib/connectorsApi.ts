/** Connector IPC (lane K) plus the browser-dev mock, spread into `veloxApi` by `tauri.ts`. */
import { invoke } from "@tauri-apps/api/core";
import type {
  ConnectorInfo,
  ConnectorTestResult,
  ConnectorsOverview,
  DisableConnectorResult,
  EnableConnectorResult,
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
};

const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));

function mockEntry(
  partial: Pick<ConnectorInfo, "id" | "name" | "category" | "auth" | "commandLine"> &
    Partial<ConnectorInfo>,
): ConnectorInfo {
  return {
    description: {
      en: `${partial.name} tools for your agents.`,
      es: `Herramientas de ${partial.name} para tus agentes.`,
    },
    icon: { letter: partial.name.slice(0, 2), color: "#475569" },
    command: "npx",
    args: [],
    env: {},
    fields: [],
    custom: false,
    state: "off",
    installedIn: [],
    fieldValues: {},
    storedSecrets: [],
    url: `http://127.0.0.1:43111/mcp/${partial.id}`,
    runtime: { running: false, memoryMb: 0 },
    ...partial,
  };
}

/** In-memory connectors for `pnpm dev` in a browser. */
export function createConnectorsMock() {
  let overview: ConnectorsOverview = {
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
    connectors: [
      mockEntry({
        id: "github",
        name: "GitHub",
        category: "code",
        auth: "token",
        icon: { letter: "GH", color: "#24292f" },
        commandLine: "npx -y mcp-remote https://api.githubcopilot.com/mcp/ --header Authorization:${VELOX_GITHUB_AUTH_HEADER}",
        fields: [
          {
            key: "token",
            label: { en: "Personal access token", es: "Token de acceso personal" },
            kind: "secret",
            required: true,
            placeholder: "github_pat_…",
            helpUrl: "https://github.com/settings/personal-access-tokens/new",
          },
        ],
        state: "on",
        installedIn: ["claude", "claude:trabajo", "antigravity"],
        storedSecrets: ["token"],
        runtime: { running: true, memoryMb: 61.4 },
      }),
      mockEntry({
        id: "linear",
        name: "Linear",
        category: "projects",
        auth: "oauth",
        icon: { letter: "Li", color: "#5e6ad2" },
        commandLine: "npx -y mcp-remote https://mcp.linear.app/mcp",
      }),
      mockEntry({
        id: "notion",
        name: "Notion",
        category: "docs",
        auth: "oauth",
        icon: { letter: "N", color: "#37352f" },
        commandLine: "npx -y mcp-remote https://mcp.notion.com/mcp",
      }),
      mockEntry({
        id: "postgres",
        name: "Postgres",
        category: "data",
        auth: "token",
        icon: { letter: "Pg", color: "#336791" },
        commandLine: "uvx postgres-mcp --access-mode=restricted",
        fields: [
          {
            key: "databaseUri",
            label: { en: "Connection URI", es: "URI de conexión" },
            kind: "secret",
            required: true,
            placeholder: "postgresql://user:password@localhost:5432/db",
          },
        ],
        state: "error",
        error: "Secret 'databaseUri' is missing from the Credential Manager",
        installedIn: ["claude"],
      }),
      mockEntry({
        id: "playwright",
        name: "Playwright",
        category: "web",
        auth: "none",
        icon: { letter: "Pw", color: "#2ead33" },
        commandLine: "npx -y @playwright/mcp@latest",
      }),
      mockEntry({
        id: "filesystem",
        name: "Filesystem",
        category: "code",
        auth: "none",
        icon: { letter: "Fs", color: "#d97706" },
        commandLine: "npx -y @modelcontextprotocol/server-filesystem {folder}",
        fields: [
          {
            key: "folder",
            label: { en: "Allowed folder", es: "Carpeta permitida" },
            kind: "folder",
            required: true,
          },
        ],
      }),
    ],
  };

  const update = (id: string, patch: Partial<ConnectorInfo>) => {
    overview = {
      ...overview,
      connectors: overview.connectors.map((c) => (c.id === id ? { ...c, ...patch } : c)),
    };
  };

  return {
    listConnectors: async (): Promise<ConnectorsOverview> => {
      await delay(200);
      return overview;
    },
    enableConnector: async (
      id: string,
      fields: Record<string, string>,
      targets: string[],
    ): Promise<EnableConnectorResult> => {
      await delay(600);
      const entry = overview.connectors.find((c) => c.id === id);
      const secrets = (entry?.fields ?? [])
        .filter((f) => f.kind === "secret" && (fields[f.key] ?? "").trim() !== "")
        .map((f) => f.key);
      update(id, {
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
        overview,
      };
    },
    disableConnector: async (id: string, removeSecrets: boolean): Promise<DisableConnectorResult> => {
      await delay(400);
      update(id, {
        state: "off",
        error: undefined,
        installedIn: [],
        ...(removeSecrets ? { storedSecrets: [] } : {}),
      });
      return { outcome: { skipped: [] }, overview };
    },
    openConnectorLink: async (id: string, link: string): Promise<void> => {
      console.info("[connectors mock] open link", id, link);
    },
    testConnector: async (id: string): Promise<ConnectorTestResult> => {
      await delay(900);
      if (id === "postgres") throw new Error("MCP backend 'postgres-test': connection refused");
      return { toolCount: 23, tools: Array.from({ length: 23 }, (_, i) => `tool_${i + 1}`) };
    },
  };
}
