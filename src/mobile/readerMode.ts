import type { SessionStatus } from "./protocol.ts";

export type SessionViewMode = "reader" | "terminal";

export interface RawBufferLine {
  text: string;
  isWrapped: boolean;
}

// CSI sequences (\x1b[...), OSC sequences (\x1b]...BEL/ST), and 2-byte ESC sequences.
const ANSI_PATTERN =
  // eslint-disable-next-line no-control-regex
  /\x1b(?:\[[0-?]*[ -/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\)|[@-Z\\-_])/g;

// Pure horizontal box-drawing dividers, e.g. "┌──────┐", "└──────┘", "──────".
const PURE_BORDER_LINE = /^[\s┌┐└┘├┤┬┴┼─═━╭╮╰╯]+$/;

// Labeled top box border, e.g. "┌─ Permission required ─────────┐".
const LABELED_BORDER_LINE = /^[\s┌╭├]+[─━═]+\s*([^─━═┐╮┤]+?)\s*[─━═]+[┐╮┤\s]*$/;

// Side-framed box content, e.g. "│  [1] Yes, run once   │".
const SIDE_FRAMED_LINE = /^\s*[│┃║]\s?(.*?)\s?[│┃║]\s*$/;

/** Removes ANSI escape codes and stray carriage returns from a raw terminal string. */
export function stripAnsi(input: string): string {
  return input.replace(ANSI_PATTERN, "").replace(/\r/g, "");
}

/**
 * Default viewing mode for a session on a phone:
 * opens in legible wrapped Reader Mode when the agent is waiting for user input (`blocked`),
 * and in Terminal Mirror otherwise.
 */
export function defaultSessionViewMode(status: SessionStatus): SessionViewMode {
  return status === "blocked" ? "reader" : "terminal";
}

function cleanSingleLine(line: string): string | null {
  const plain = stripAnsi(line).trimEnd();
  if (!plain.trim()) return "";

  const labeled = plain.match(LABELED_BORDER_LINE);
  if (labeled) {
    return labeled[1].trim();
  }

  if (PURE_BORDER_LINE.test(plain)) {
    return null;
  }

  const framed = plain.match(SIDE_FRAMED_LINE);
  if (framed) {
    return framed[1].trimEnd();
  }

  return plain;
}

/**
 * Converts xterm buffer lines into clean, ANSI-free logical lines suitable for 15px wrapped
 * mobile reading:
 * - joins soft-wrapped lines back into logical lines so they re-wrap to the phone width
 * - strips box-drawing chrome while keeping labeled headers and inner text
 * - collapses excessive blank lines and returns at most the latest `maxLines` lines
 */
export function formatReaderLines(
  rawLines: readonly RawBufferLine[],
  maxLines = 160,
): string[] {
  const joined: string[] = [];
  for (const item of rawLines) {
    if (item.isWrapped && joined.length > 0) {
      joined[joined.length - 1] += item.text;
    } else {
      joined.push(item.text);
    }
  }

  const cleaned: string[] = [];
  let prevBlank = false;

  for (const raw of joined) {
    const line = cleanSingleLine(raw);
    if (line === null) continue;
    const isBlank = line.trim().length === 0;
    if (isBlank) {
      if (cleaned.length === 0 || prevBlank) continue;
      prevBlank = true;
      cleaned.push("");
    } else {
      prevBlank = false;
      cleaned.push(line);
    }
  }

  while (cleaned.length > 0 && cleaned[cleaned.length - 1] === "") {
    cleaned.pop();
  }

  if (cleaned.length > maxLines) {
    return cleaned.slice(cleaned.length - maxLines);
  }
  return cleaned;
}
