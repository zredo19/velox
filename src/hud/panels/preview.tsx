/**
 * Dev-only full-shell preview for HudMode + all 8 panels + mock terminal slot.
 * Open at http://localhost:1520/hud-shell-preview.html (never added to vite.config.ts).
 */
import { StrictMode, useEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import type { HudEvent, HudSignals } from "../data/types";
import { HERO_SCENE_IDS, type HeroSceneId } from "../hero/types";
import type { AgentActivity } from "../../lib/agentActivity";
import type { SessionRecord } from "../../types/ipc";
import HudMode from "../HudMode";
import { createMockSignalsGenerator, type MockSignalsGenerator } from "../preview/mockSignals";
import { createRound2MockEnricher, type Round2MockEnricher } from "./mockRound2";

const LOG_LIMIT = 200;

function toMockSessionRecords(signals: HudSignals): SessionRecord[] {
  return signals.sessions.map((s, i) => ({
    id: s.id,
    title: s.title,
    cwd: "D:\\Workspace\\velox-wt\\hud",
    shell: "pwsh.exe",
    command: s.agent === "shell" ? null : s.agent,
    createdAt: signals.at - (i + 1) * 60_000,
    lastExitedCode: null,
    activeAgent: s.agent === "shell" || s.agent === "other" ? null : s.agent,
    agentKind: s.agent === "shell" || s.agent === "other" ? null : s.agent,
    status: s.state === "exited" ? "exited" : "running",
    unread: false,
    pinned: i === 0,
    worktree: null,
    presetId: null,
    groupId: null,
    lastCommand: s.lastAction,
    pid: 1000 + i,
  })) as unknown as SessionRecord[];
}

function seedInitialLog(gen: MockSignalsGenerator): HudEvent[] {
  const seedKinds: HudEvent["kind"][] = [
    "turn-start",
    "action",
    "message",
    "action",
    "spawn",
    "action",
    "message",
    "turn-complete",
    "action",
    "blocked",
    "message",
    "action",
    "turn-start",
    "action",
    "message",
    "action",
    "turn-complete",
    "action",
  ];
  const seeded: HudEvent[] = [];
  for (const kind of seedKinds) {
    gen.next(250);
    seeded.push(gen.makeEvent(kind));
  }
  return seeded;
}

const MOCK_TERM_LINES = [
  { kind: "prompt", text: "velox-wt/hud (feat/hud-mode) > npx tsc --noEmit -p ." },
  { kind: "dim", text: "checking 142 modules in strict mode..." },
  { kind: "ok", text: "✓ typecheck passed (0 errors, 1.84s)" },
  { kind: "prompt", text: "velox-wt/hud > node --test tests/hudMode.test.ts tests/hudPanels.test.ts" },
  { kind: "dim", text: "▶ hudPref · App HUD integration · hud.css scope · HUD shortcut" },
  { kind: "ok", text: "✔ tests 19 | pass 19 | fail 0 | duration 112ms" },
  { kind: "accent", text: "[velox #2 → velox #8] T6 panels wired — awaiting velox #7 useHudData()" },
  { kind: "dim", text: "hero worker: OffscreenCanvas WebGL2 · adaptive Q3 · postFx ACES" },
  { kind: "ok", text: "● LIVE  60 FPS · 4.2ms frame · 4 working · 1 blocked" },
  { kind: "cursor", text: "❯" },
];

function ShellPreview() {
  const genRef = useRef<MockSignalsGenerator | null>(null);
  const enrichRef = useRef<Round2MockEnricher | null>(null);
  const initialRef = useRef<{ signals: HudSignals; log: HudEvent[] } | null>(null);
  if (!genRef.current) {
    genRef.current = createMockSignalsGenerator(20261220);
    enrichRef.current = createRound2MockEnricher();
    const log = seedInitialLog(genRef.current);
    initialRef.current = { signals: enrichRef.current.enrich(genRef.current.snapshot()), log };
  }

  const [signals, setSignals] = useState<HudSignals>(() => initialRef.current!.signals);
  const [events, setEvents] = useState<HudEvent[]>(() => initialRef.current!.log.slice(-2));
  const [log, setLog] = useState<HudEvent[]>(() => initialRef.current!.log);
  const [closing, setClosing] = useState(false);

  const workingSinceRef = useRef<Record<string, number>>({});
  const activity = useMemo<Record<string, AgentActivity | null>>(() => ({}), []);
  const sessions = useMemo(() => toMockSessionRecords(signals), [signals.at]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const id = window.setInterval(() => {
      const tick = genRef.current!.next(250);
      setSignals(enrichRef.current!.enrich(tick.signals));
      if (tick.events.length > 0) {
        setEvents(tick.events);
        setLog((prev) => {
          const merged = prev.concat(tick.events);
          return merged.length > LOG_LIMIT ? merged.slice(merged.length - LOG_LIMIT) : merged;
        });
      }
    }, 250);
    return () => window.clearInterval(id);
  }, []);

  const data = useMemo(() => ({ signals, events, log }), [signals, events, log]);
  const previewParams = useMemo(() => {
    const qs = new URLSearchParams(window.location.search);
    const sceneParam = qs.get("scene");
    const pinnedScene =
      sceneParam && (HERO_SCENE_IDS as readonly string[]).includes(sceneParam)
        ? (sceneParam as HeroSceneId)
        : null;
    const initialCinema = qs.get("cinema") === "1";
    return { pinnedScene, initialCinema };
  }, []);

  return (
    <main
      data-hud-mode=""
      data-hud-closing={closing ? "" : undefined}
      style={{ position: "relative", width: "100%", height: "100%", overflow: "hidden" }}
    >
      <HudMode
        closing={closing}
        sessions={sessions}
        activeSessionId={sessions[0]?.id ?? null}
        activity={activity}
        workingSinceRef={workingSinceRef}
        team={null}
        usageSnapshot={null}
        data={data}
        pinnedScene={previewParams.pinnedScene}
        initialCinema={previewParams.initialCinema}
        onExit={() => {
          setClosing(true);
          window.setTimeout(() => setClosing(false), 600);
        }}
      />

      {/* Mock real terminal pane placed solely by hud.css [data-velox-split] rules. */}
      <div
        data-velox-split=""
        style={
          {
            "--velox-term-bg": "rgba(6, 7, 11, 0.88)",
            background: "var(--velox-term-bg)",
            padding: "10px 14px",
            display: "flex",
            flexDirection: "column",
            gap: "6px",
            overflow: "hidden",
            fontSize: "11px",
            lineHeight: "1.45",
            fontFamily: '"JetBrains Mono Variable", "JetBrains Mono", ui-monospace, monospace',
          } as React.CSSProperties
        }
      >
        {MOCK_TERM_LINES.map((line, i) => {
          const color =
            line.kind === "prompt"
              ? "#e6e9ef"
              : line.kind === "ok"
                ? "#7cf7a4"
                : line.kind === "accent"
                  ? "#c084fc"
                  : line.kind === "cursor"
                    ? "#7cf7d4"
                    : "rgba(230, 233, 239, 0.48)";
          return (
            <div key={i} style={{ color, whiteSpace: "pre", overflow: "hidden", textOverflow: "ellipsis" }}>
              {line.text}
              {line.kind === "cursor" && (
                <span
                  style={{
                    display: "inline-block",
                    width: "7px",
                    height: "13px",
                    marginLeft: "6px",
                    verticalAlign: "middle",
                    background: "#7cf7d4",
                    opacity: 0.8,
                  }}
                />
              )}
            </div>
          );
        })}
      </div>
    </main>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <ShellPreview />
  </StrictMode>,
);
