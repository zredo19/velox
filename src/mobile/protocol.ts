import type { AgentKind, SessionStatus } from "../types/ipc.ts";

export type { AgentKind, SessionStatus };

/** Wire protocol version from CONTRATO-RONDA3.md. */
export const PROTOCOL_VERSION = 1;
/** Maximum allowed WebSocket frame size (64 KB). */
export const MAX_FRAME_BYTES = 64 * 1024;
/** Maximum allowed `sendPrompt` text length (16 KB). */
export const MAX_PROMPT_BYTES = 16 * 1024;
/** First-frame auth deadline enforced by the server (5 s). */
export const AUTH_TIMEOUT_MS = 5_000;

export type AttentionKind = "needsInput" | "finished";

export interface MobileSession {
  id: string;
  title: string;
  agentKind: AgentKind;
  activeAgent: AgentKind | null;
  status: SessionStatus;
  /** Basename of the project folder (never the full path). */
  folder: string;
  summary: string | null;
  leaderId: string | null;
  worktreeBranch: string | null;
  cols: number;
  rows: number;
  lastActiveAt: string;
}

export interface MobilePreset {
  id: string;
  label: string;
  agentKind: AgentKind;
}

export interface MobileWorkspace {
  name: string;
  path: string;
}

export interface PairRequest {
  code: string;
  deviceName: string;
}

export interface PairResponse {
  token: string;
  machineName: string;
}

/** Parameters carried in the QR / pairing link fragment: `#pair=&pc=&relay=&name=`. */
export interface ParsedPairParams {
  code: string;
  pcEndpointId: string | null;
  relayUrl: string | null;
  machineName: string | null;
}

export type IrohPairErrorCode = "badCode" | "expired" | "rateLimited" | "noPairing";

export interface IrohPairRequest {
  type: "pair";
  code: string;
  deviceName: string;
}

export interface IrohPairedMessage {
  type: "paired";
  token: string;
  machineName: string;
}

export interface IrohPairErrorMessage {
  type: "pairError";
  code: IrohPairErrorCode;
  message: string;
}

export type IrohPairResponse = IrohPairedMessage | IrohPairErrorMessage;

/* ---- Client -> Server messages ------------------------------------------------------- */

export type ClientMessage =
  | { type: "auth"; token: string }
  | { type: "subscribe"; sessionId: string }
  | { type: "unsubscribe"; sessionId: string }
  | { type: "input"; sessionId: string; dataB64: string }
  | { type: "sendPrompt"; requestId: string; sessionId: string; text: string }
  | { type: "wake"; requestId: string; sessionId: string }
  | { type: "sleep"; requestId: string; sessionId: string }
  | {
      type: "createSession";
      requestId: string;
      presetId: string;
      workspacePath: string;
      title: string | null;
    };

/* ---- Server -> Client messages ------------------------------------------------------- */

export interface HelloMessage {
  type: "hello";
  protocol: number;
  machineName: string;
}

export interface SessionsMessage {
  type: "sessions";
  sessions: MobileSession[];
}

export interface LaunchOptionsMessage {
  type: "launchOptions";
  presets: MobilePreset[];
  workspaces: MobileWorkspace[];
}

export interface SnapshotMessage {
  type: "snapshot";
  sessionId: string;
  generation: number;
  endOffset: number;
  dataB64: string;
  cols: number;
  rows: number;
}

export interface OutputMessage {
  type: "output";
  sessionId: string;
  generation: number;
  endOffset: number;
  dataB64: string;
}

export interface ResizeMessage {
  type: "resize";
  sessionId: string;
  cols: number;
  rows: number;
}

export interface SessionGoneMessage {
  type: "sessionGone";
  sessionId: string;
}

export interface AttentionMessage {
  type: "attention";
  sessionId: string;
  kind: AttentionKind;
  title: string;
}

export interface ResultMessage {
  type: "result";
  requestId: string;
  ok: boolean;
  error: string | null;
  sessionId?: string | null;
}

export interface ErrorMessage {
  type: "error";
  message: string;
}

export type ServerMessage =
  | HelloMessage
  | SessionsMessage
  | LaunchOptionsMessage
  | SnapshotMessage
  | OutputMessage
  | ResizeMessage
  | SessionGoneMessage
  | AttentionMessage
  | ResultMessage
  | ErrorMessage;

/* ---- Base64 & byte helpers (browser + Node, zero Tauri deps) ------------------------- */

const utf8Encoder = new TextEncoder();

export function encodeBytesToBase64(bytes: Uint8Array): string {
  if (bytes.length === 0) return "";
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, Math.min(i + chunkSize, bytes.length));
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

export function encodeUtf8ToBase64(text: string): string {
  return encodeBytesToBase64(utf8Encoder.encode(text));
}

export function decodeBase64ToBytes(b64: string): Uint8Array {
  if (!b64) return new Uint8Array(0);
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

export function concatBytes(chunks: readonly Uint8Array[]): Uint8Array {
  if (chunks.length === 0) return new Uint8Array(0);
  if (chunks.length === 1) return chunks[0];
  let total = 0;
  for (const c of chunks) total += c.length;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.length;
  }
  return out;
}

export function utf8ByteLength(text: string): number {
  return utf8Encoder.encode(text).length;
}

/* ---- Parsing & URL helpers ----------------------------------------------------------- */

const KNOWN_SERVER_TYPES = new Set<ServerMessage["type"]>([
  "hello",
  "sessions",
  "launchOptions",
  "snapshot",
  "output",
  "resize",
  "sessionGone",
  "attention",
  "result",
  "error",
]);

export function parseServerMessage(raw: string): ServerMessage | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object") return null;
  const msg = parsed as Record<string, unknown>;
  if (typeof msg.type !== "string" || !KNOWN_SERVER_TYPES.has(msg.type as ServerMessage["type"])) {
    return null;
  }
  return msg as unknown as ServerMessage;
}

const KNOWN_IROH_PAIR_ERRORS = new Set<IrohPairErrorCode>([
  "badCode",
  "expired",
  "rateLimited",
  "noPairing",
]);

/** Parses the single response frame sent by the PC during iroh pairing (`paired` | `pairError`). */
export function parseIrohPairResponse(raw: string): IrohPairResponse | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object") return null;
  const msg = parsed as Record<string, unknown>;
  if (msg.type === "paired") {
    if (typeof msg.token !== "string" || !msg.token) return null;
    return {
      type: "paired",
      token: msg.token,
      machineName:
        typeof msg.machineName === "string" && msg.machineName.trim()
          ? msg.machineName
          : "Velox",
    };
  }
  if (msg.type === "pairError") {
    const code =
      typeof msg.code === "string" && KNOWN_IROH_PAIR_ERRORS.has(msg.code as IrohPairErrorCode)
        ? (msg.code as IrohPairErrorCode)
        : "badCode";
    return {
      type: "pairError",
      code,
      message: typeof msg.message === "string" ? msg.message : "",
    };
  }
  return null;
}

/** Normalizes user-typed or QR pairing codes (uppercase alphanumeric). */
export function normalizePairCode(raw: string): string {
  return raw.replace(/[^a-zA-Z0-9]/g, "").toUpperCase();
}

/**
 * Extracts `#pair=<CODE>&pc=<ENDPOINT_ID>&relay=<RELAY>&name=<MACHINE>` from either a URL hash
 * fragment or a full pairing link. Returns null when `pair` is absent or empty.
 */
export function parsePairParams(input: string): ParsedPairParams | null {
  const trimmed = input.trim();
  if (!trimmed) return null;
  const hashIdx = trimmed.indexOf("#");
  const fragment = hashIdx >= 0 ? trimmed.slice(hashIdx + 1) : trimmed;
  if (!fragment) return null;
  const params = new URLSearchParams(fragment);
  const rawCode = params.get("pair");
  if (!rawCode) return null;
  const code = normalizePairCode(rawCode);
  if (!code) return null;
  const pcEndpointId = params.get("pc")?.trim() || null;
  const relayUrl = params.get("relay")?.trim() || null;
  const machineName = params.get("name")?.trim() || null;
  return { code, pcEndpointId, relayUrl, machineName };
}

/** Extracts `#pair=<CODE>` from a URL hash string. Returns null when absent or empty. */
export function parsePairHash(hash: string): string | null {
  return parsePairParams(hash)?.code ?? null;
}

export function buildWsUrl(loc: { protocol: string; host: string }): string {
  const wsProto = loc.protocol === "https:" ? "wss:" : "ws:";
  return `${wsProto}//${loc.host}/api/mobile/ws`;
}

export function defaultDeviceName(ua?: string): string {
  const agent = ua ?? (typeof navigator !== "undefined" ? navigator.userAgent : "");
  if (/iPhone/i.test(agent)) return "iPhone";
  if (/iPad/i.test(agent)) return "iPad";
  if (/Android/i.test(agent)) return "Android";
  if (/Mobile/i.test(agent)) return "Phone";
  return "Velox Mobile";
}
