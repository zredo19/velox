/**
 * What an agent is doing right now, read from its terminal screen and window title.
 * The Claude and Antigravity rules are ported from herdr's detection manifests
 * (src/detect/manifests/*.toml, Apache-2.0).
 */
import type { AgentKind } from "../types/ipc";

export type AgentActivity = "working" | "blocked" | "idle";

const CLAUDE_BUSY_TITLE = /^[⠀-⣿◐-◓] /;
const CLAUDE_IDLE_TITLE = /^✳ /;
const CLAUDE_INTERRUPT_LINE = /^\s*[⏸⏵].*esc to interrupt(?:\s|·|$)/;
const CLAUDE_SPINNER_LINE = /^\s*[*·✢✶✻✽]\s+\S.*…(?:\s+\(\d+[smh](?:\s|·)|\s*$)/;
const CLAUDE_BG_SHELLS = /^\s*[⏸⏵].*·\s+[1-9]\d*\s+shells?\s+(?:·|$)/;
const CLAUDE_BG_AGENTS = /^\s*[*·✢✶✻✽]\s+Waiting for [1-9]\d* background agents? to finish\s*$/;
const HORIZONTAL_RULE = /^\s*[─━]{8,}/;

const AGY_BUSY_TITLE = /^[\u2801-\u28ff◐-◓]\s/u;
// Any non-blank braille spinner glyph followed by whitespace and non-whitespace text.
// Covers tool calls ("⣟  Running command..."), thinking summaries ("⢿  Let me check..."),
// and non-"-ing" status labels in Antigravity CLI.
const AGY_SPINNER_LINE = /^\s*[\u2801-\u28ff]+\s+\S/u;
const AGY_BG_TASKS_BOTTOM =
  /·\s*[1-9]\d*\s+(?:running\s+)?(?:background\s+)?(?:tasks?(?:\(s\))?|subagents?(?:\(s\))?|agents?(?:\(s\))?|shells?(?:\(s\))?)/i;
const AGY_BG_TASKS_FOOTER =
  /\b[1-9]\d*\s+(?:running\s+)?(?:background\s+)?(?:tasks?(?:\(s\))?|subagents?(?:\(s\))?|agents?(?:\(s\))?|shells?(?:\(s\))?)/i;
const AGY_RUNNING_TASK_ROW = /^\s*[●○◉◎◐-◓]\s+\[\d{2}:\d{2}:\d{2}\].*\brunning\b/i;
const AGY_WAITING_BG =
  /\bwaiting for [1-9]\d*\s+(?:background\s+)?(?:tasks?|subagents?|agents?|shells?)\b/i;
const AGY_NAV_CONFIRM = /navigate.*enter\s+(?:to\s+)?(?:confirm|select)/;
const AGY_PROCEED_CHOICE = /^\s*[>❯]?\s*\d+\.\s*(?:yes|no|allow|deny)\b/im;
const AGY_PROMPT_LINE = /^\s*>/;
const AGY_PERMISSION_PROMPT = /requesting permission for:/i;
const AGY_PROCEED_PROMPT = /do you want to proceed\?/i;

const lower = (lines: string[]) => lines.join("\n").toLowerCase();
const has = (text: string, ...needles: string[]) => needles.some((n) => text.includes(n));

function findHorizontalRules(lines: string[]): number[] {
  const rules: number[] = [];
  for (let i = 0; i < lines.length; i += 1) {
    if (HORIZONTAL_RULE.test(lines[i])) rules.push(i);
  }
  return rules;
}

function detectClaude(title: string, lines: string[]): AgentActivity | null {
  const filled = lines.filter((l) => l.trim());

  // The transcript viewer says nothing about the live turn.
  if (lower(filled.slice(-3)).includes("showing detailed transcript")) return null;

  const rules = findHorizontalRules(lines);
  const footer = lower(rules.length ? lines.slice(rules[rules.length - 1] + 1) : lines);

  // A question or confirmation form. Checked first: its footer is unambiguous.
  if (
    footer.includes("esc to cancel") &&
    (footer.includes("enter to confirm") ||
      (footer.includes("enter to select") &&
        has(footer, "arrow keys", "arrows to navigate", "↑/↓ to navigate", "↑↓ to navigate")))
  ) {
    return "blocked";
  }

  if (CLAUDE_BUSY_TITLE.test(title)) return "working";
  const recent = filled.slice(-12);
  if (recent.some((l) => CLAUDE_INTERRUPT_LINE.test(l) || CLAUDE_SPINNER_LINE.test(l))) {
    return "working";
  }
  if (filled.slice(-5).some((l) => CLAUDE_BG_SHELLS.test(l))) return "working";
  if (recent.some((l) => CLAUDE_BG_AGENTS.test(l))) return "working";

  // The input box is on screen, between the last two horizontal rules.
  if (rules.length >= 2) {
    const box = lines.slice(rules[rules.length - 2] + 1, rules[rules.length - 1]);
    if (box.some((l) => /^\s*[❯>]/.test(l))) return "idle";
  }

  const screen = lower(lines);
  if (screen.includes("do you want to proceed?") && /^\s*❯?\s*\d\.\s*(yes|no)\b/im.test(screen)) {
    return "blocked";
  }
  if (
    !lines.some((l) => /^\s*❯\s*$/.test(l)) &&
    (has(
      screen,
      "waiting for permission",
      "do you want to allow this connection?",
      "tab to amend",
      "ctrl+e to explain",
      "review your answers",
      "skip interview and plan immediately",
    ) ||
      (has(screen, "do you want to", "would you like to") && has(screen, "yes", "❯")))
  ) {
    return "blocked";
  }
  return CLAUDE_IDLE_TITLE.test(title) ? "idle" : null;
}

function detectAgy(title: string, lines: string[]): AgentActivity | null {
  const filled = lines.filter((l) => l.trim());
  const rules = findHorizontalRules(lines);
  const footerLines = rules.length ? lines.slice(rules[rules.length - 1] + 1) : filled.slice(-4);
  const footer = lower(footerLines);
  const bottom = filled.slice(-5);
  const bottomLower = lower(bottom);

  // Permission / selection / confirmation dialogs take priority over busy cues.
  if (AGY_NAV_CONFIRM.test(bottomLower) || AGY_NAV_CONFIRM.test(footer)) return "blocked";
  if (
    footer.includes("esc to cancel") &&
    has(footer, "enter to confirm", "enter to select", "tab to amend", "space to toggle")
  ) {
    return "blocked";
  }

  let cachedScreen: string | null = null;
  const getScreen = () => (cachedScreen ??= lower(lines));

  if (lines.some((l) => AGY_PERMISSION_PROMPT.test(l))) {
    const screen = getScreen();
    if (
      screen.includes("requesting permission for:") &&
      has(screen, "do you want to proceed?", "tab amend", "edit command")
    ) {
      return "blocked";
    }
  }
  if (lines.some((l) => AGY_PROCEED_PROMPT.test(l))) {
    const screen = getScreen();
    if (screen.includes("do you want to proceed?") && AGY_PROCEED_CHOICE.test(screen)) {
      return "blocked";
    }
  }

  // Unambiguous working signals: busy OSC title, active footer ("esc to cancel"),
  // background tasks/subagents, running task panel rows, or live braille spinner.
  if (AGY_BUSY_TITLE.test(title)) return "working";
  if (
    has(
      footer,
      "esc to cancel",
      "esc to interrupt",
      "esc cancel",
      "esc interrupt",
      "ctrl+c to cancel",
    )
  ) {
    return "working";
  }
  if (AGY_BG_TASKS_FOOTER.test(footer) || bottom.some((l) => AGY_BG_TASKS_BOTTOM.test(l))) {
    return "working";
  }

  // Lazily locate the ">" input box between consecutive horizontal rules (scanning from the
  // bottom so an extra task-panel rule below the input box does not mask it).
  let promptBoxTopRule = -1;
  for (let r = rules.length - 2; r >= 0; r -= 1) {
    const between = lines.slice(rules[r] + 1, rules[r + 1]);
    if (between.some((l) => AGY_PROMPT_LINE.test(l))) {
      promptBoxTopRule = rules[r];
      break;
    }
  }

  const taskPanelLines =
    promptBoxTopRule >= 0 ? lines.slice(promptBoxTopRule + 1) : bottom;
  if (taskPanelLines.some((l) => AGY_RUNNING_TASK_ROW.test(l))) {
    return "working";
  }

  // Check only the live region directly above the input box so stale braille glyphs quoted
  // earlier in chat history cannot hold a finished session in "working".
  const liveZone =
    promptBoxTopRule >= 0
      ? lines.slice(0, promptBoxTopRule).filter((l) => l.trim()).slice(-4)
      : filled.slice(-10);
  if (liveZone.some((l) => AGY_SPINNER_LINE.test(l) || AGY_WAITING_BG.test(l))) {
    return "working";
  }

  // Only declare idle when the mounted ">" input box is visible with zero active cues.
  // Mid-redraw / partial / expanded-output frames return null so callers keep the prior state.
  return promptBoxTopRule >= 0 ? "idle" : null;
}

/** Returns `null` when the screen gives no answer; callers keep the previous state. */
export function detectActivity(
  kind: AgentKind,
  title: string,
  lines: string[],
): AgentActivity | null {
  if (kind === "claude") return detectClaude(title, lines);
  if (kind === "agy") return detectAgy(title, lines);
  if (kind === "shell") return "idle";

  const bottom = lower(lines.filter((l) => l.trim()).slice(-8));
  if (has(bottom, "permission required", "allow command?", "[y/n]")) return "blocked";
  return has(bottom, "esc interrupt", "esc to interrupt") ? "working" : "idle";
}

export interface ActivityStabilizer {
  /** Feed one sampled activity reading and return the stabilized state if it changed. */
  push(reading: AgentActivity | null, nowMs: number, lastWriteAtMs: number): AgentActivity | null;
  readonly current: AgentActivity | null;
}

/**
 * Debounces `working -> idle` transitions so transient TUI redraws, hook pauses, and
 * inter-tool / subagent-wakeup gaps never trigger false completion chimes or green rails.
 */
export function createActivityStabilizer(kind: AgentKind): ActivityStabilizer {
  // Antigravity runs synchronous PreInvocation/PostToolUse hooks and reactive subagent wakeups
  // that can leave the prompt momentarily quiet for ~1-1.5s between steps.
  const idleReadingsRequired = kind === "agy" ? 4 : 2;
  const quietAfterWriteMs = kind === "agy" ? 1500 : 0;

  let current: AgentActivity | null = null;
  let idleReadings = 0;

  return {
    get current() {
      return current;
    },
    push(reading, nowMs, lastWriteAtMs) {
      if (!reading) {
        // Indeterminate frame (redraw/scroll): require a fresh contiguous idle streak.
        idleReadings = 0;
        return null;
      }
      idleReadings = reading === "idle" ? idleReadings + 1 : 0;
      if (current === "working" && reading === "idle") {
        if (idleReadings < idleReadingsRequired) return null;
        if (quietAfterWriteMs > 0 && nowMs - lastWriteAtMs < quietAfterWriteMs) return null;
      }
      if (reading !== current) {
        current = reading;
        return current;
      }
      return null;
    },
  };
}
