/**
 * Dev-only Round 2 mock extension layered on top of src/hud/preview/mockSignals.ts
 * (never edits velox #4's mock generator). Adds optional S14 fields so the shell preview
 * exercises every Round 2 panel (left stat stack, KPI row, tool-code panel, area chart, dual ticker).
 */
import { HUD_HISTORY_BUCKETS, type HudSession, type HudSignals, type HudToolCall } from "../data/types";

const TOOL_TARGETS: readonly { name: string; target: string }[] = [
  { name: "Edit", target: "src/hud/hud.css" },
  { name: "Read", target: "src/hud/HudMode.tsx" },
  { name: "Bash", target: "cargo test hud" },
  { name: "Grep", target: "PanelSprites" },
  { name: "Edit", target: "src/hud/panels/KpiRow.tsx" },
  { name: "Bash", target: "npx tsc --noEmit -p ." },
  { name: "Write", target: "src/hud/panels/ToolCodePanel.tsx" },
  { name: "Read", target: "odd/hud-briefs/round2.md" },
  { name: "Glob", target: "src/hud/hero/scenes/*.ts" },
  { name: "Edit", target: "src/hud/hero/engine/camera.ts" },
  { name: "Bash", target: "node --test tests/hudPanels.test.ts" },
  { name: "Read", target: "src/hud/data/useHudData.ts" },
];

const FILES_POOL: readonly string[] = [
  "src/hud/HudMode.tsx",
  "src/hud/hud.css",
  "src/hud/panels/LeftStatColumn.tsx",
  "src/hud/panels/KpiRow.tsx",
  "src/hud/panels/ToolCodePanel.tsx",
  "src/hud/panels/QuotaGauges.tsx",
  "src/hud/panels/EvidenceMatrix.tsx",
  "src/hud/panels/Ticker.tsx",
  "src/hud/hero/engine/camera.ts",
  "src/hud/hero/scenes/torus.ts",
  "src/hud/hero/scenes/pipeline.ts",
  "src/hud/hero/scenes/city.ts",
  "src/hud/hero/scenes/sphere.ts",
  "src-tauri/src/hud/metrics.rs",
];

const BRANCH_BY_SESSION: Record<string, string> = {
  "sess-v2": "feat/hud-mode",
  "sess-v4": "feat/hud-mode",
  "sess-v5": "feat/hud-mode",
  "sess-v6": "feat/hud-mode",
  "sess-api": "chore/ipc-framing",
  "sess-codex": "audit/contracts",
  "sess-oc": "docs/readme",
  "sess-sh": "main",
};

export interface Round2MockEnricher {
  enrich(signals: HudSignals): HudSignals;
}

export function createRound2MockEnricher(): Round2MockEnricher {
  const toolLogs = new Map<string, HudToolCall[]>();
  const lastToolAt = new Map<string, number>();
  let seq = 0;

  return {
    enrich(signals: HudSignals): HudSignals {
      const now = signals.at;
      const sessions: HudSession[] = signals.sessions.map((s, idx) => {
        let log = toolLogs.get(s.id);
        if (!log) {
          log = [];
          const seedCount = s.state === "working" ? 5 : s.state === "blocked" ? 3 : 2;
          for (let k = seedCount; k > 0; k--) {
            const pick = TOOL_TARGETS[(idx * 3 + k) % TOOL_TARGETS.length];
            log.push({ name: pick.name, target: pick.target, at: now - k * 2400 - idx * 350 });
          }
          toolLogs.set(s.id, log);
          lastToolAt.set(s.id, now - idx * 400);
        } else if (s.state === "working" && now - (lastToolAt.get(s.id) ?? 0) >= 1400 + (idx % 3) * 700) {
          seq++;
          const pick = TOOL_TARGETS[(seq + idx * 2) % TOOL_TARGETS.length];
          log.push({ name: pick.name, target: pick.target, at: now });
          if (log.length > 24) log.shift();
          lastToolAt.set(s.id, now);
        }

        const baseTok = s.tokensOutPerMin ?? (s.state === "working" ? 900 : 120);
        const tokensHistory: number[] = [];
        const src = s.history;
        for (let i = 0; i < HUD_HISTORY_BUCKETS; i++) {
          const v = src[i] ?? 0;
          tokensHistory.push(Math.round(v * (baseTok * 1.18 + idx * 140)));
        }

        const cacheBase =
          s.agent === "claude" ? 0.72 + ((idx * 7) % 18) / 100 : 0.58 + ((idx * 5) % 20) / 100;
        const cacheHitPct = Math.min(0.96, Number((cacheBase + Math.sin(now * 0.0005 + idx) * 0.04).toFixed(3)));
        const turnMs = [
          2400 + idx * 520,
          3900 + idx * 480,
          1800 + idx * 390,
          5200 + idx * 600,
          3100 + idx * 310,
        ];
        const filesTouched = FILES_POOL.slice(idx % 6, (idx % 6) + 5);

        return {
          ...s,
          recentTools: log.slice(),
          cacheHitPct,
          turnMs,
          filesTouched,
          branch: BRANCH_BY_SESSION[s.id] ?? "feat/hud-mode",
          tokensHistory,
        };
      });

      const cacheVals = sessions.map((s) => s.cacheHitPct ?? 0);
      const cacheAvg =
        cacheVals.length > 0 ? cacheVals.reduce((a, b) => a + b, 0) / cacheVals.length : null;
      const toolCallsPerMin = Math.max(
        1,
        Math.round(
          sessions.reduce((acc, s) => acc + (s.state === "working" ? 4.8 : s.state === "blocked" ? 1.2 : 0.3), 0) +
            Math.sin(now * 0.001) * 2.4,
        ),
      );

      return {
        ...signals,
        sessions,
        totals: {
          ...signals.totals,
          p50TurnMs: Math.round(3150 + Math.sin(now * 0.0007) * 480),
          cacheHitPct: cacheAvg !== null ? Number(cacheAvg.toFixed(3)) : null,
          toolCallsPerMin,
        },
      };
    },
  };
}
