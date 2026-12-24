/**
 * ToolCodePanel (Round 2): displays recent tool calls (`HudSession.recentTools`, falling back to
 * `lastAction`) as syntax-highlighted pseudo-code lines with a live typing reveal driven by the
 * shared rAF loop (zero per-frame React re-renders).
 */
import { memo, useEffect, useRef, type CSSProperties } from "react";
import type { HudSession } from "../data/types";
import { subscribeFrame } from "../shell/frameLoop";
import { collectRecentTools, formatToolCallSignature, truncateText } from "./format";
import { PanelTitle } from "./Primitives";

export interface ToolCodePanelProps {
  sessions: readonly HudSession[];
  nowMs: number;
  pulsed?: boolean;
}

function toolTone(name: string, isBlocked: boolean): "edit" | "read" | "exec" | "warn" {
  if (isBlocked) return "warn";
  const lower = name.toLowerCase();
  if (lower.includes("edit") || lower.includes("write") || lower.includes("patch")) return "edit";
  if (lower.includes("bash") || lower.includes("run") || lower.includes("exec") || lower.includes("cargo")) {
    return "exec";
  }
  return "read";
}

export const ToolCodePanel = memo(function ToolCodePanel({
  sessions,
  nowMs,
  pulsed,
}: ToolCodePanelProps) {
  const rows = collectRecentTools(sessions, 13, nowMs);
  const activeBranch =
    sessions.find((s) => s.isActive && s.branch)?.branch ??
    sessions.find((s) => s.branch)?.branch ??
    "LIVE";

  const newest = rows[0] ?? null;
  const newestKey = newest ? `${newest.id}:${newest.name}:${newest.target}` : "";
  const fullSig = newest ? formatToolCallSignature(newest) : "";
  const sigRef = useRef(fullSig);
  const typedTextRef = useRef<HTMLSpanElement | null>(null);
  const progressRef = useRef(0);
  const prevKeyRef = useRef(newestKey);

  sigRef.current = fullSig;
  if (newestKey !== prevKeyRef.current) {
    prevKeyRef.current = newestKey;
    progressRef.current = 0;
  }

  useEffect(() => {
    return subscribeFrame((_now, dt) => {
      const el = typedTextRef.current;
      const target = sigRef.current;
      if (!el || !target) return;
      if (progressRef.current >= target.length) return;
      // Reveal ~42 chars/sec so each incoming tool call snaps visibly into view.
      progressRef.current = Math.min(target.length, progressRef.current + dt * 42);
      const next = target.slice(0, Math.ceil(progressRef.current));
      if (el.textContent !== next) el.textContent = next;
    });
  }, []);

  return (
    <section
      className="hud-panel hud-toolcode hud-reveal"
      data-hud-pulse={pulsed ? "" : undefined}
      style={{ "--i": 3 } as CSSProperties}
    >
      <PanelTitle title="TOOL STREAM" meta={truncateText(activeBranch, 16)} />
      <div className="hud-code-body">
        {rows.length === 0 ? (
          <div className="hud-empty">AWAITING TOOL CALLS</div>
        ) : (
          rows.map((r, i) => {
            const lineNum = String(rows.length - i).padStart(2, "0");
            const tone = toolTone(r.name, r.isBlocked);
            const isHead = i === 0;
            const sig = truncateText(r.target, 22);
            return (
              <div
                key={r.id}
                className="hud-code-line"
                data-head={isHead ? "" : undefined}
                data-tone={tone}
              >
                <span className="hud-code-ln">{lineNum}</span>
                {isHead ? (
                  <span className="hud-code-expr hud-ellipsis">
                    <span className="hud-code-kw">await </span>
                    <span ref={typedTextRef} className="hud-code-typed">
                      {formatToolCallSignature(r)}
                    </span>
                    <span className="hud-code-cursor" aria-hidden="true" />
                  </span>
                ) : (
                  <span className="hud-code-expr hud-ellipsis">
                    <span className="hud-code-fn">{r.name}</span>
                    <span className="hud-code-punct">(</span>
                    <span className="hud-code-str">&quot;{sig}&quot;</span>
                    <span className="hud-code-punct">)</span>
                  </span>
                )}
                <span className="hud-code-actor hud-ellipsis">// {r.actor}</span>
              </div>
            );
          })
        )}
      </div>
    </section>
  );
});
