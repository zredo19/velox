/**
 * Pure LRC lyrics parser and binary-search line locator.
 * Zero DOM or Tauri dependencies so it runs directly under `node --test`.
 */

export interface LyricLine {
  timeMs: number;
  text: string;
}

const OFFSET_RE = /^\s*\[\s*offset\s*:\s*([+-]?\s*\d+)\s*\]\s*$/i;
const TIMESTAMP_RE = /\[(\d{1,3}):(\d{2})(?:[.:](\d{1,3}))?\]/g;
const INLINE_WORD_TIME_RE = /<\d{1,3}:\d{2}(?:[.:]\d{1,3})?>/g;

function parseFractionMs(raw: string | undefined): number {
  if (!raw) return 0;
  if (raw.length === 1) return Number(raw) * 100;
  if (raw.length === 2) return Number(raw) * 10;
  return Number(raw.slice(0, 3));
}

/**
 * Parse LRC-formatted synchronized lyrics into sorted `{ timeMs, text }` entries.
 * Supports `[mm:ss.xx]`, `[mm:ss.xxx]`, `[mm:ss:xx]`, `[mm:ss]`, multiple timestamps per
 * line, and `[offset:+/-ms]`, while ignoring metadata tags such as `[ar:]` or `[ti:]`.
 */
export function parseLrc(input: string): LyricLine[] {
  if (!input) return [];

  const rawLines = input.replace(/^\uFEFF/, "").split(/\r\n|\n|\r/);
  let offsetMs = 0;
  const entries: LyricLine[] = [];

  for (const rawLine of rawLines) {
    const offsetMatch = OFFSET_RE.exec(rawLine);
    if (offsetMatch) {
      const parsed = Number.parseInt(offsetMatch[1].replace(/\s+/g, ""), 10);
      if (Number.isFinite(parsed)) offsetMs = parsed;
      continue;
    }

    TIMESTAMP_RE.lastIndex = 0;
    const times: number[] = [];
    let match: RegExpExecArray | null;
    while ((match = TIMESTAMP_RE.exec(rawLine)) !== null) {
      const minutes = Number(match[1]);
      const seconds = Number(match[2]);
      if (seconds >= 60) continue;
      const ms = parseFractionMs(match[3]);
      times.push(minutes * 60_000 + seconds * 1000 + ms);
    }

    if (times.length === 0) continue;

    const text = rawLine
      .replace(TIMESTAMP_RE, "")
      .replace(INLINE_WORD_TIME_RE, "")
      .trim();

    for (const timeMs of times) {
      entries.push({ timeMs, text });
    }
  }

  if (offsetMs !== 0) {
    // Per the LRC spec, positive offset shifts lyrics earlier (subtracted from timestamp)
    // and negative offset delays them (added to timestamp).
    for (const entry of entries) {
      entry.timeMs = Math.max(0, entry.timeMs - offsetMs);
    }
  }

  entries.sort((a, b) => a.timeMs - b.timeMs);
  return entries;
}

/**
 * Binary search for the active lyric line at `positionMs`.
 * Returns the largest index with `lines[i].timeMs <= positionMs`, or `-1` before the first line.
 */
export function activeLineIndex(lines: readonly LyricLine[], positionMs: number): number {
  if (lines.length === 0 || !Number.isFinite(positionMs) || positionMs < lines[0].timeMs) {
    return -1;
  }

  let lo = 0;
  let hi = lines.length - 1;
  let ans = 0;

  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    if (lines[mid].timeMs <= positionMs) {
      ans = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }

  return ans;
}

export interface PlaybackClock {
  playing: boolean;
  positionMs: number;
  /** Epoch ms when `positionMs` was measured (0 when unknown). */
  positionAt: number;
  durationMs?: number;
}

/**
 * Extrapolates the current playback position at `now`, clamped to `[0, durationMs]`.
 * Guards against uninitialized `positionAt <= 0` so playback never jumps to the end.
 */
export function interpolatedPositionMs(clock: PlaybackClock, now: number): number {
  const elapsed =
    clock.playing && clock.positionAt > 0 && Number.isFinite(now)
      ? Math.max(0, now - clock.positionAt)
      : 0;
  const raw = Math.max(0, clock.positionMs + elapsed);
  const duration = clock.durationMs ?? 0;
  return duration > 0 ? Math.min(raw, duration) : raw;
}

/** Returns the active lyric line index for a live playback clock at `now`. */
export function activeLineAtTime(
  lines: readonly LyricLine[],
  clock: PlaybackClock,
  now: number,
): number {
  return activeLineIndex(lines, interpolatedPositionMs(clock, now));
}

export interface ScrollCenterMetrics {
  /** Viewport Y of the scroll container's top edge (`container.getBoundingClientRect().top`). */
  containerTop: number;
  /** Visible height of the scroll container (`container.clientHeight`). */
  containerHeight: number;
  /** Current vertical scroll offset (`container.scrollTop`). */
  scrollTop: number;
  /** Total scrollable content height (`container.scrollHeight`). */
  scrollHeight: number;
  /** Viewport Y of the target row's top edge (`row.getBoundingClientRect().top`). */
  rowTop: number;
  /** Rendered height of the target row (`row.getBoundingClientRect().height`). */
  rowHeight: number;
}

/**
 * Computes the clamped `scrollTop` that vertically centers a lyric row inside its scroll container.
 * Uses bounding rects instead of `offsetTop` so intermediate wrappers cannot skew alignment.
 */
export function computeCenteredScrollTop(m: ScrollCenterMetrics): number {
  const maxScroll = Math.max(0, m.scrollHeight - m.containerHeight);
  if (maxScroll === 0) return 0;
  const rowTopInContent = m.scrollTop + (m.rowTop - m.containerTop);
  const centered = rowTopInContent - (m.containerHeight - m.rowHeight) / 2;
  return Math.max(0, Math.min(maxScroll, Math.round(centered)));
}
