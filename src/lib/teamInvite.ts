const HEX_ENDPOINT_ID_RE = /^[0-9a-fA-F]{64}$/;
const Z32_ENDPOINT_ID_RE = /^[ybndrfg8ejkmcpqxot1uwisza345h769]{52}$/i;
const INVITE_SCHEME = "velox://";

export interface ParsedPeerInvite {
  endpointId: string;
  suggestedName: string | null;
  fromInviteUri: boolean;
}

/**
 * Parses either a raw iroh EndpointId or a `velox://<endpointId>?name=<displayName>` invite URI.
 * Never throws; callers should check `isValidEndpointId(result.endpointId)`.
 */
export function parsePeerInviteInput(raw: string): ParsedPeerInvite {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { endpointId: "", suggestedName: null, fromInviteUri: false };
  }

  if (trimmed.toLowerCase().startsWith(INVITE_SCHEME)) {
    const rest = trimmed.slice(INVITE_SCHEME.length);
    const withoutFragment = rest.split("#", 1)[0] ?? "";
    const qIdx = withoutFragment.indexOf("?");
    const hostPart = (qIdx >= 0 ? withoutFragment.slice(0, qIdx) : withoutFragment)
      .trim()
      .replace(/\/+$/, "");
    const queryPart = qIdx >= 0 ? withoutFragment.slice(qIdx + 1) : "";

    let suggestedName: string | null = null;
    if (queryPart) {
      for (const pair of queryPart.split("&")) {
        const eqIdx = pair.indexOf("=");
        if (eqIdx < 0) continue;
        const key = pair.slice(0, eqIdx).trim().toLowerCase();
        if (key !== "name") continue;
        const rawVal = pair.slice(eqIdx + 1).replace(/\+/g, " ");
        try {
          const decoded = decodeURIComponent(rawVal).trim();
          if (decoded) {
            suggestedName = decoded;
            break;
          }
        } catch {
          const fallback = rawVal.trim();
          if (fallback) {
            suggestedName = fallback;
            break;
          }
        }
      }
    }

    return {
      endpointId: hostPart,
      suggestedName,
      fromInviteUri: true,
    };
  }

  return {
    endpointId: trimmed,
    suggestedName: null,
    fromInviteUri: false,
  };
}

export function isValidEndpointId(raw: string): boolean {
  const trimmed = raw.trim();
  return HEX_ENDPOINT_ID_RE.test(trimmed) || Z32_ENDPOINT_ID_RE.test(trimmed);
}

export function formatShortEndpointId(id: string): string {
  const trimmed = id.trim();
  if (trimmed.length <= 14) return trimmed;
  return `${trimmed.slice(0, 8)}…${trimmed.slice(-4)}`;
}

export function buildInviteCode(endpointId: string, displayName: string): string {
  const id = endpointId.trim();
  if (!id) return "";
  const name = displayName.trim();
  return name
    ? `${INVITE_SCHEME}${id}?name=${encodeURIComponent(name)}`
    : `${INVITE_SCHEME}${id}`;
}

export function isValidRelayUrl(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return true;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === "https:" || parsed.protocol === "http:";
  } catch {
    return false;
  }
}
