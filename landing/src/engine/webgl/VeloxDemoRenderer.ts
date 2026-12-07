import type { ModuleVisualKind } from "../contracts";

const DEMO_WIDTH = 1280;
const DEMO_HEIGHT = 720;
const TARGET_FPS = 12;
const FRAME_INTERVAL = 1 / TARGET_FPS;

const FONT_SANS = '"DM Sans", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
const FONT_MONO = '"IBM Plex Mono", ui-monospace, SFMono-Regular, Consolas, monospace';

/* -------------------------------------------------------------------------- */
/* Drawing primitives                                                         */
/* -------------------------------------------------------------------------- */

function roundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  const radius = Math.min(r, w * 0.5, h * 0.5);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

function drawVeloxMark(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  size: number,
  blink: number,
): void {
  ctx.save();
  ctx.translate(x, y);
  const s = size / 24;
  ctx.scale(s, s);

  const bgGrad = ctx.createLinearGradient(0, 0, 0, 24);
  bgGrad.addColorStop(0, "#1B2233");
  bgGrad.addColorStop(1, "#0B0F18");
  roundedRect(ctx, 1.25, 1.25, 21.5, 21.5, 5.5);
  ctx.fillStyle = bgGrad;
  ctx.fill();

  const rimGrad = ctx.createLinearGradient(0, 0, 24, 24);
  rimGrad.addColorStop(0, "#F08F69");
  rimGrad.addColorStop(0.5, "#7AA8FF");
  rimGrad.addColorStop(1, "#19C37D");
  ctx.strokeStyle = rimGrad;
  ctx.globalAlpha = 0.85;
  ctx.lineWidth = 1.25;
  ctx.stroke();
  ctx.globalAlpha = 1;

  ctx.beginPath();
  ctx.moveTo(5.6, 8.2);
  ctx.lineTo(8.9, 12);
  ctx.lineTo(5.6, 15.8);
  ctx.strokeStyle = "#F2F5FB";
  ctx.lineWidth = 2.15;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.stroke();

  const lanes: readonly [number, number, string][] = [
    [8.2, 18.4, "#F08F69"],
    [12, 16.6, "#7AA8FF"],
    [15.8, 13.6, "#19C37D"],
  ];
  for (const [ly, lx2, color] of lanes) {
    ctx.beginPath();
    ctx.moveTo(11.6, ly);
    ctx.lineTo(lx2, ly);
    ctx.strokeStyle = color;
    ctx.lineWidth = 2.1;
    ctx.lineCap = "round";
    ctx.stroke();
  }

  ctx.fillStyle = `rgba(242, 245, 251, ${(0.35 + 0.6 * blink).toFixed(2)})`;
  roundedRect(ctx, 15.2, 14.6, 2.3, 2.4, 0.5);
  ctx.fill();

  ctx.restore();
}

function drawAgentGlyph(
  ctx: CanvasRenderingContext2D,
  kind: "claude" | "agy" | "codex" | "opencode",
  cx: number,
  cy: number,
  radius: number,
  alpha = 1,
): void {
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.translate(cx, cy);

  if (kind === "claude") {
    ctx.strokeStyle = "#F08F69";
    ctx.lineWidth = radius * 0.28;
    ctx.lineCap = "round";
    for (let i = 0; i < 8; i++) {
      const a = (i * Math.PI) / 4 + 0.15;
      const inner = radius * 0.22;
      const outer = i % 2 === 0 ? radius * 0.96 : radius * 0.72;
      ctx.beginPath();
      ctx.moveTo(Math.cos(a) * inner, Math.sin(a) * inner);
      ctx.lineTo(Math.cos(a) * outer, Math.sin(a) * outer);
      ctx.stroke();
    }
    ctx.fillStyle = "#F08F69";
    ctx.beginPath();
    ctx.arc(0, 0, radius * 0.24, 0, Math.PI * 2);
    ctx.fill();
  } else if (kind === "agy") {
    const grad = ctx.createLinearGradient(-radius, -radius, radius, radius);
    grad.addColorStop(0, "#7AA8FF");
    grad.addColorStop(0.55, "#4E7BFF");
    grad.addColorStop(1, "#A8C5FF");
    ctx.strokeStyle = grad;
    ctx.lineWidth = radius * 0.34;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.beginPath();
    ctx.moveTo(-radius * 0.72, radius * 0.68);
    ctx.quadraticCurveTo(0, -radius * 1.15, radius * 0.72, radius * 0.68);
    ctx.stroke();
  } else if (kind === "codex") {
    ctx.strokeStyle = "#19C37D";
    ctx.lineWidth = radius * 0.2;
    for (let i = 0; i < 6; i++) {
      const a = (i * Math.PI) / 3;
      ctx.beginPath();
      ctx.arc(
        Math.cos(a) * radius * 0.34,
        Math.sin(a) * radius * 0.34,
        radius * 0.44,
        a - 1.1,
        a + 1.1,
      );
      ctx.stroke();
    }
  } else {
    ctx.strokeStyle = "#E8E6E3";
    ctx.lineWidth = radius * 0.24;
    roundedRect(ctx, -radius * 0.72, -radius * 0.72, radius * 1.44, radius * 1.44, radius * 0.28);
    ctx.stroke();
    ctx.fillStyle = "rgba(232, 230, 227, 0.55)";
    roundedRect(ctx, -radius * 0.3, radius * 0.04, radius * 0.6, radius * 0.34, radius * 0.08);
    ctx.fill();
  }

  ctx.restore();
}

function drawSubtleGrid(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  step: number,
  color: string,
): void {
  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = 1;
  ctx.beginPath();
  for (let x = 0.5; x < w; x += step) {
    ctx.moveTo(x, 0);
    ctx.lineTo(x, h);
  }
  for (let y = 0.5; y < h; y += step) {
    ctx.moveTo(0, y);
    ctx.lineTo(w, y);
  }
  ctx.stroke();
  ctx.restore();
}

/* -------------------------------------------------------------------------- */
/* Live Velox Desktop UI Showcase Renderer (1280x720, cached chrome @ 12fps)  */
/* -------------------------------------------------------------------------- */

interface DemoSessionRow {
  id: string;
  agent: "claude" | "agy" | "codex" | "opencode";
  name: string;
  role: string;
  state: "working" | "streaming" | "hibernated";
  ramLabel: string;
  accent: string;
  selected?: boolean;
}

const DEMO_SESSIONS: readonly DemoSessionRow[] = [
  {
    id: "187ad0c5",
    agent: "claude",
    name: "Velox Core",
    role: "Lead Orchestrator",
    state: "working",
    ramLabel: "19 MB",
    accent: "#F08F69",
    selected: true,
  },
  {
    id: "2a6f437d",
    agent: "agy",
    name: "WebGL Stage",
    role: "Shader Engine",
    state: "streaming",
    ramLabel: "14 MB",
    accent: "#7AA8FF",
  },
  {
    id: "9c4e120a",
    agent: "codex",
    name: "Cargo Tests",
    role: "Hibernated",
    state: "hibernated",
    ramLabel: "0 MB",
    accent: "#19C37D",
  },
  {
    id: "7f1b883d",
    agent: "opencode",
    name: "CLI Reference",
    role: "Hibernated",
    state: "hibernated",
    ramLabel: "0 MB",
    accent: "#E8E6E3",
  },
  {
    id: "4d0a619e",
    agent: "claude",
    name: "PR Triage",
    role: "Hibernated",
    state: "hibernated",
    ramLabel: "0 MB",
    accent: "#F08F69",
  },
];

const STREAM_COMMAND = 'velox msg "WebGL Stage" "sync 2D vector ribbon + liquid morph"';

const TITLE_H = 46;
const SIDE_W = 264;
const TAB_BAR_H = 36;

export class VeloxDemoRenderer {
  canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D | null;
  private staticCanvas: HTMLCanvasElement;
  private lastDrawTime = -Infinity;
  private _frameVersion = 0;
  private disposed = false;

  constructor(width = DEMO_WIDTH, height = DEMO_HEIGHT) {
    this.canvas = document.createElement("canvas");
    this.canvas.width = width;
    this.canvas.height = height;
    this.ctx = this.canvas.getContext("2d", { alpha: false });

    // Pre-render all static desktop chrome once onto an offscreen cache
    this.staticCanvas = document.createElement("canvas");
    this.staticCanvas.width = width;
    this.staticCanvas.height = height;
    const sctx = this.staticCanvas.getContext("2d", { alpha: false });
    if (sctx) {
      this.drawStaticChrome(sctx, width, height);
    }

    this.drawDynamicFrame(0, 0);
  }

  get frameVersion(): number {
    return this._frameVersion;
  }

  update(time: number, scrollProgress = 0): void {
    if (this.disposed || !this.ctx) return;
    if (this.lastDrawTime >= 0 && time - this.lastDrawTime < FRAME_INTERVAL) {
      return;
    }
    this.lastDrawTime = time;
    this.drawDynamicFrame(time, scrollProgress);
    this._frameVersion += 1;
  }

  dispose(): void {
    this.disposed = true;
    this.ctx = null;
    this.canvas.width = 1;
    this.canvas.height = 1;
    this.staticCanvas.width = 1;
    this.staticCanvas.height = 1;
  }

  private drawStaticChrome(ctx: CanvasRenderingContext2D, w: number, h: number): void {
    ctx.save();
    ctx.scale(w / DEMO_WIDTH, h / DEMO_HEIGHT);

    // Base dark canvas
    ctx.fillStyle = "#080B10";
    ctx.fillRect(0, 0, DEMO_WIDTH, DEMO_HEIGHT);

    // Subtle atmospheric radial lift in terminal area
    const bgGlow = ctx.createRadialGradient(820, 150, 32, 780, 340, 660);
    bgGlow.addColorStop(0, "rgba(26, 47, 251, 0.085)");
    bgGlow.addColorStop(0.55, "rgba(240, 143, 105, 0.032)");
    bgGlow.addColorStop(1, "rgba(8, 11, 16, 0)");
    ctx.fillStyle = bgGlow;
    ctx.fillRect(0, 0, DEMO_WIDTH, DEMO_HEIGHT);

    /* ---- TitleBar ---- */
    ctx.fillStyle = "#0D111A";
    ctx.fillRect(0, 0, DEMO_WIDTH, TITLE_H);
    ctx.fillStyle = "rgba(255, 255, 255, 0.075)";
    ctx.fillRect(0, TITLE_H - 1, DEMO_WIDTH, 1);

    ctx.font = `500 14px ${FONT_SANS}`;
    ctx.fillStyle = "#F2F5FB";
    ctx.textBaseline = "middle";
    ctx.fillText("Velox", 50, 23);

    // Workspace & branch pill
    roundedRect(ctx, 98, 12, 110, 22, 6);
    ctx.fillStyle = "rgba(255, 255, 255, 0.045)";
    ctx.fill();
    ctx.strokeStyle = "rgba(255, 255, 255, 0.08)";
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.fillStyle = "#19C37D";
    ctx.beginPath();
    ctx.arc(110, 23, 3, 0, Math.PI * 2);
    ctx.fill();
    ctx.font = `400 11px ${FONT_MONO}`;
    ctx.fillStyle = "#A9B4C7";
    ctx.fillText("velox · main", 119, 23.5);

    // Command palette pill
    const palW = 310;
    const palX = (DEMO_WIDTH - palW) * 0.5 - 24;
    roundedRect(ctx, palX, 10, palW, 26, 7);
    ctx.fillStyle = "#131926";
    ctx.fill();
    ctx.strokeStyle = "rgba(255, 255, 255, 0.08)";
    ctx.stroke();
    ctx.font = `400 11.5px ${FONT_SANS}`;
    ctx.fillStyle = "#6C778D";
    ctx.fillText("Search sessions, agents, commands...", palX + 12, 23.5);
    roundedRect(ctx, palX + palW - 54, 14, 46, 18, 4);
    ctx.fillStyle = "rgba(255, 255, 255, 0.06)";
    ctx.fill();
    ctx.font = `500 10px ${FONT_MONO}`;
    ctx.fillStyle = "#8C97AE";
    ctx.fillText("Ctrl+K", palX + palW - 48, 23.5);

    // Window controls
    ctx.strokeStyle = "#6E798E";
    ctx.lineWidth = 1.3;
    ctx.beginPath();
    ctx.moveTo(DEMO_WIDTH - 86, 23);
    ctx.lineTo(DEMO_WIDTH - 76, 23);
    ctx.stroke();
    ctx.strokeRect(DEMO_WIDTH - 58, 18.5, 9, 9);
    ctx.beginPath();
    ctx.moveTo(DEMO_WIDTH - 32, 18.5);
    ctx.lineTo(DEMO_WIDTH - 23, 27.5);
    ctx.moveTo(DEMO_WIDTH - 23, 18.5);
    ctx.lineTo(DEMO_WIDTH - 32, 27.5);
    ctx.stroke();

    // Right pills: FlowMusic shell, MCP 1/5, RAM 42 MB
    let rx = DEMO_WIDTH - 108;
    const flowW = 104;
    rx -= flowW + 8;
    roundedRect(ctx, rx, 11, flowW, 24, 6);
    ctx.fillStyle = "rgba(26, 47, 251, 0.14)";
    ctx.fill();
    ctx.strokeStyle = "rgba(122, 168, 255, 0.34)";
    ctx.stroke();
    ctx.font = `500 11px ${FONT_MONO}`;
    ctx.fillStyle = "#D4E0FF";
    ctx.fillText("FlowMusic", rx + 31, 23.5);

    const mcpW = 84;
    rx -= mcpW + 7;
    roundedRect(ctx, rx, 11, mcpW, 24, 6);
    ctx.fillStyle = "#131A26";
    ctx.fill();
    ctx.strokeStyle = "rgba(25, 195, 125, 0.32)";
    ctx.stroke();
    ctx.fillStyle = "#19C37D";
    ctx.beginPath();
    ctx.arc(rx + 12, 23, 3.2, 0, Math.PI * 2);
    ctx.fill();
    ctx.font = `500 11px ${FONT_MONO}`;
    ctx.fillStyle = "#D7E1F2";
    ctx.fillText("MCP 1/5", rx + 22, 23.5);

    const ramW = 86;
    rx -= ramW + 7;
    roundedRect(ctx, rx, 11, ramW, 24, 6);
    ctx.fillStyle = "#131A26";
    ctx.fill();
    ctx.strokeStyle = "rgba(255, 255, 255, 0.1)";
    ctx.stroke();
    ctx.strokeStyle = "#8C99B2";
    ctx.lineWidth = 1.15;
    ctx.strokeRect(rx + 9, 18.5, 9, 9);
    ctx.fillStyle = "#8C99B2";
    ctx.fillRect(rx + 11.5, 21, 4, 4);
    ctx.font = `500 11px ${FONT_MONO}`;
    ctx.fillStyle = "#EDF2FB";
    ctx.fillText("42 MB", rx + 25, 23.5);

    /* ---- Sidebar ---- */
    ctx.fillStyle = "#0B0F17";
    ctx.fillRect(0, TITLE_H, SIDE_W, DEMO_HEIGHT - TITLE_H);
    ctx.fillStyle = "rgba(255, 255, 255, 0.07)";
    ctx.fillRect(SIDE_W - 1, TITLE_H, 1, DEMO_HEIGHT - TITLE_H);

    ctx.font = `500 10px ${FONT_MONO}`;
    ctx.fillStyle = "#626E84";
    ctx.fillText("WORKSPACES", 18, TITLE_H + 24);

    roundedRect(ctx, SIDE_W - 64, TITLE_H + 14, 48, 20, 5);
    ctx.fillStyle = "rgba(255, 255, 255, 0.055)";
    ctx.fill();
    ctx.strokeStyle = "rgba(255, 255, 255, 0.09)";
    ctx.stroke();
    ctx.font = `500 10.5px ${FONT_SANS}`;
    ctx.fillStyle = "#C6D0E3";
    ctx.fillText("+ New", SIDE_W - 54, TITLE_H + 24.5);

    ctx.font = `500 12px ${FONT_SANS}`;
    ctx.fillStyle = "#DCE3F0";
    ctx.fillText("▾  velox", 16, TITLE_H + 52);
    ctx.font = `400 10px ${FONT_MONO}`;
    ctx.fillStyle = "#5F6B82";
    ctx.fillText("2 live · 3 sleep", SIDE_W - 104, TITLE_H + 52.5);

    // Session rows
    let rowY = TITLE_H + 72;
    for (const row of DEMO_SESSIONS) {
      const rowH = 52;
      const isAsleep = row.state === "hibernated";

      roundedRect(ctx, 10, rowY, SIDE_W - 20, rowH, 9);
      if (row.selected) {
        ctx.fillStyle = "#151D2C";
        ctx.fill();
        ctx.strokeStyle = "rgba(240, 143, 105, 0.28)";
        ctx.lineWidth = 1;
        ctx.stroke();

        roundedRect(ctx, 10, rowY + 10, 3, rowH - 20, 2);
        ctx.fillStyle = row.accent;
        ctx.fill();
      } else {
        ctx.fillStyle = isAsleep ? "rgba(255, 255, 255, 0.015)" : "rgba(255, 255, 255, 0.032)";
        ctx.fill();
      }

      drawAgentGlyph(ctx, row.agent, 32, rowY + 26, 8.5, isAsleep ? 0.42 : 1);

      ctx.font = `500 12.5px ${FONT_SANS}`;
      ctx.fillStyle = isAsleep ? "#778296" : "#EFF3FA";
      ctx.fillText(row.name, 50, rowY + 19);

      ctx.font = `400 10.5px ${FONT_MONO}`;
      ctx.fillStyle = isAsleep ? "#4E586C" : "#8A96AD";
      ctx.fillText(row.role, 50, rowY + 35);

      const chipW = 48;
      const chipX = SIDE_W - 18 - chipW;
      roundedRect(ctx, chipX, rowY + 11, chipW, 18, 5);
      ctx.fillStyle = isAsleep ? "rgba(26, 47, 251, 0.14)" : "rgba(255, 255, 255, 0.06)";
      ctx.fill();
      ctx.font = `500 10px ${FONT_MONO}`;
      ctx.fillStyle = isAsleep ? "#7AA8FF" : "#CBD5E6";
      ctx.textAlign = "right";
      ctx.fillText(row.ramLabel, chipX + chipW - 6, rowY + 20.5);

      if (isAsleep) {
        ctx.font = `400 9.5px ${FONT_MONO}`;
        ctx.fillStyle = "#54637F";
        ctx.fillText("sleep", chipX + chipW - 2, rowY + 36);
      } else {
        ctx.font = `400 9px ${FONT_MONO}`;
        ctx.fillStyle = row.accent;
        ctx.fillText(row.state, chipX + chipW - 13, rowY + 36);
      }
      ctx.textAlign = "left";
      rowY += rowH + 6;
    }

    // Secondary collapsed workspaces
    rowY += 10;
    ctx.fillStyle = "rgba(255, 255, 255, 0.06)";
    ctx.fillRect(16, rowY, SIDE_W - 32, 1);
    rowY += 18;
    ctx.font = `500 11.5px ${FONT_SANS}`;
    ctx.fillStyle = "#8C98AF";
    ctx.fillText("▸  cloud-worker", 16, rowY);
    ctx.font = `400 10px ${FONT_MONO}`;
    ctx.fillStyle = "#5E6B84";
    ctx.fillText("3 · 0 MB", SIDE_W - 64, rowY + 0.5);

    rowY += 26;
    ctx.font = `500 11.5px ${FONT_SANS}`;
    ctx.fillStyle = "#8C98AF";
    ctx.fillText("▸  docs-site", 16, rowY);
    ctx.font = `400 10px ${FONT_MONO}`;
    ctx.fillStyle = "#5E6B84";
    ctx.fillText("2 · 0 MB", SIDE_W - 64, rowY + 0.5);

    // Bottom RAM hibernation savings card shell
    const cardY = DEMO_HEIGHT - 102;
    roundedRect(ctx, 12, cardY, SIDE_W - 24, 86, 11);
    ctx.fillStyle = "#111723";
    ctx.fill();
    ctx.strokeStyle = "rgba(255, 255, 255, 0.075)";
    ctx.stroke();

    ctx.font = `500 9.5px ${FONT_MONO}`;
    ctx.fillStyle = "#7D8AA3";
    ctx.fillText("MEMORY FOOTPRINT", 24, cardY + 20);
    ctx.fillStyle = "#19C37D";
    ctx.textAlign = "right";
    ctx.fillText("-98.1%", SIDE_W - 24, cardY + 20);
    ctx.textAlign = "left";

    ctx.font = `500 19px ${FONT_SANS}`;
    ctx.fillStyle = "#F4F7FC";
    ctx.fillText("42 MB", 24, cardY + 44);
    ctx.font = `400 10.5px ${FONT_MONO}`;
    ctx.fillStyle = "#62708A";
    ctx.fillText("/ 2.2 GB saved", 84, cardY + 45);

    roundedRect(ctx, 24, cardY + 64, SIDE_W - 48, 7, 3.5);
    ctx.fillStyle = "rgba(255, 255, 255, 0.06)";
    ctx.fill();

    /* ---- Main WebGL Terminal Header & Static Output ---- */
    const termW = DEMO_WIDTH - SIDE_W;

    ctx.fillStyle = "#0A0D14";
    ctx.fillRect(SIDE_W, TITLE_H, termW, TAB_BAR_H);
    ctx.fillStyle = "rgba(255, 255, 255, 0.065)";
    ctx.fillRect(SIDE_W, TITLE_H + TAB_BAR_H - 1, termW, 1);

    drawAgentGlyph(ctx, "claude", SIDE_W + 22, TITLE_H + 18, 6.8, 1);
    ctx.font = `500 12px ${FONT_SANS}`;
    ctx.fillStyle = "#ECF1FA";
    ctx.fillText("Velox Core", SIDE_W + 36, TITLE_H + 18.5);
    ctx.font = `400 11px ${FONT_MONO}`;
    ctx.fillStyle = "#5F6C84";
    ctx.fillText("D:\\Workspace\\velox", SIDE_W + 110, TITLE_H + 18.5);

    ctx.textAlign = "right";
    ctx.fillStyle = "#7D8BA5";
    ctx.font = `400 10.5px ${FONT_MONO}`;
    ctx.fillText("Job Object #4821   ·   ConPTY   ·   WebGL2 120 Hz", DEMO_WIDTH - 20, TITLE_H + 18.5);
    ctx.textAlign = "left";

    const contentX = SIDE_W + 28;
    let cy = TITLE_H + TAB_BAR_H + 30;
    const lh = 22;

    ctx.font = `400 12px ${FONT_MONO}`;
    ctx.fillStyle = "#4D5B75";
    ctx.fillText("velox-daemon v0.4.2 · native rust/tauri · zero orphan guarantee", contentX, cy);
    cy += lh * 1.3;

    ctx.fillStyle = "#19C37D";
    ctx.fillText("❯", contentX, cy);
    ctx.fillStyle = "#F4F7FC";
    ctx.font = `500 12.5px ${FONT_MONO}`;
    ctx.fillText("velox list", contentX + 16, cy);
    cy += lh * 1.1;

    ctx.font = `500 11px ${FONT_MONO}`;
    ctx.fillStyle = "#5B6A86";
    ctx.fillText(
      "SESSION    AGENT         TITLE              STATE        PID      RAM",
      contentX,
      cy,
    );
    cy += lh * 0.68;
    ctx.fillStyle = "rgba(255, 255, 255, 0.08)";
    ctx.fillRect(contentX, cy - 5, 620, 1);
    cy += lh * 0.55;

    const tableRows: readonly [string, string, string, string, string, string, string][] = [
      ["187ad0c5", "claude", "Velox Core", "working", "4821", "19 MB", "#F08F69"],
      ["2a6f437d", "antigravity", "WebGL Stage", "streaming", "5104", "14 MB", "#7AA8FF"],
      ["9c4e120a", "codex", "Cargo Tests", "hibernated", "—", "0 MB", "#56637D"],
      ["7f1b883d", "opencode", "CLI Reference", "hibernated", "—", "0 MB", "#56637D"],
      ["4d0a619e", "claude", "PR Triage", "hibernated", "—", "0 MB", "#56637D"],
    ];

    ctx.font = `400 12px ${FONT_MONO}`;
    for (const [sid, agent, title, stateLabel, pid, ram, col] of tableRows) {
      const asleep = stateLabel === "hibernated";
      ctx.fillStyle = asleep ? "#4F5C73" : "#9BA8C0";
      ctx.fillText(sid, contentX, cy);
      ctx.fillStyle = col;
      ctx.fillText(agent.padEnd(13), contentX + 78, cy);
      ctx.fillStyle = asleep ? "#5E6A80" : "#E8EEF8";
      ctx.fillText(title.padEnd(18), contentX + 178, cy);
      ctx.fillStyle = asleep ? "#536996" : stateLabel === "working" ? "#19C37D" : "#7AA8FF";
      ctx.fillText(stateLabel.padEnd(12), contentX + 312, cy);
      ctx.fillStyle = asleep ? "#485368" : "#8D9AB3";
      ctx.fillText(pid.padEnd(8), contentX + 408, cy);
      ctx.fillStyle = asleep ? "#7AA8FF" : "#F0F4FC";
      ctx.fillText(ram, contentX + 468, cy);
      cy += lh;
    }

    cy += lh * 0.5;
    ctx.fillStyle = "#5B6A86";
    ctx.font = `400 11.5px ${FONT_MONO}`;
    ctx.fillText("total: 5 sessions (2 active, 3 hibernated) · shared app+mcp+pty = 42 MB", contentX, cy);

    // Static diff panel shell
    const panelY = 398;
    roundedRect(ctx, contentX - 6, panelY, termW - 56, 134, 11);
    ctx.fillStyle = "rgba(18, 25, 39, 0.8)";
    ctx.fill();
    ctx.strokeStyle = "rgba(122, 168, 255, 0.16)";
    ctx.lineWidth = 1;
    ctx.stroke();

    ctx.textAlign = "right";
    ctx.font = `500 12px ${FONT_MONO}`;
    ctx.fillStyle = "#19C37D";
    ctx.fillText("+314", DEMO_WIDTH - 86, panelY + 22);
    ctx.fillStyle = "#F08F69";
    ctx.fillText("-18", DEMO_WIDTH - 48, panelY + 22);
    ctx.textAlign = "left";

    const logLines: readonly [string, string, string][] = [
      ["✓", "ribbon.glsl.ts", "flat 2D fwidth vector stroke + HSV cobalt sweep"],
      ["✓", "curvedPlane.glsl.ts", "vertex-staggered liquid morph + duotone bloom"],
      ["✓", "moduleCard.glsl.ts", "GPU spring zoom + 2.5D parallax + 18px SDF"],
      ["▸", "portalTunnel.glsl.ts", "40 instanced frames + rounded aperture open"],
    ];

    let ly = panelY + 50;
    ctx.font = `400 11.5px ${FONT_MONO}`;
    for (const [icon, file, detail] of logLines) {
      ctx.fillStyle = icon === "✓" ? "#19C37D" : "#7AA8FF";
      ctx.fillText(icon, contentX + 14, ly);
      ctx.fillStyle = "#ECF1FA";
      ctx.fillText(file.padEnd(22), contentX + 34, ly);
      ctx.fillStyle = "#7D8BA5";
      ctx.fillText(detail, contentX + 206, ly);
      ly += 21;
    }

    // Bottom-right telemetry sparkline card shell
    const spW = 260;
    const spH = 82;
    const spX = DEMO_WIDTH - spW - 22;
    const spY = DEMO_HEIGHT - spH - 18;
    roundedRect(ctx, spX, spY, spW, spH, 11);
    ctx.fillStyle = "rgba(13, 18, 29, 0.92)";
    ctx.fill();
    ctx.strokeStyle = "rgba(255, 255, 255, 0.09)";
    ctx.stroke();

    ctx.font = `500 9.5px ${FONT_MONO}`;
    ctx.fillStyle = "#75839D";
    ctx.fillText("LIVE WORKING SET", spX + 12, spY + 16);
    ctx.textAlign = "right";
    ctx.fillStyle = "#19C37D";
    ctx.fillText("42.1 MB FLAT", spX + spW - 12, spY + 16);
    ctx.textAlign = "left";

    ctx.setLineDash([4, 4]);
    ctx.strokeStyle = "rgba(240, 143, 105, 0.35)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(spX + 12, spY + 32);
    ctx.lineTo(spX + spW - 12, spY + 32);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.font = `400 8.5px ${FONT_MONO}`;
    ctx.fillStyle = "rgba(240, 143, 105, 0.65)";
    ctx.fillText("typical multi-tab IDE ~2.2 GB", spX + 14, spY + 27);

    // Subtle crisp glass top sheen
    const topEdge = ctx.createLinearGradient(0, 0, DEMO_WIDTH, 0);
    topEdge.addColorStop(0, "rgba(255,255,255,0.03)");
    topEdge.addColorStop(0.5, "rgba(255,255,255,0.16)");
    topEdge.addColorStop(1, "rgba(255,255,255,0.03)");
    ctx.fillStyle = topEdge;
    ctx.fillRect(0, 0, DEMO_WIDTH, 1.5);

    ctx.restore();
  }

  private drawDynamicFrame(t: number, _scrollProgress: number): void {
    const ctx = this.ctx;
    if (!ctx) return;

    const w = this.canvas.width;
    const h = this.canvas.height;

    // Fast hardware-accelerated blit of pre-rendered static desktop chrome
    ctx.drawImage(this.staticCanvas, 0, 0, w, h);

    ctx.save();
    ctx.scale(w / DEMO_WIDTH, h / DEMO_HEIGHT);
    ctx.textBaseline = "middle";

    const blink = Math.sin(t * 3.8) > 0 ? 1 : 0;
    const pulse = 0.5 + 0.5 * Math.sin(t * 2.6);

    // 1. VeloxLogo with live cursor blink
    drawVeloxMark(ctx, 18, 11, 24, blink);

    // 2. FlowMusic equalizer bars
    const flowX = DEMO_WIDTH - 108 - 104 - 8;
    for (let i = 0; i < 4; i++) {
      const barH = 3.5 + Math.abs(Math.sin(t * 4.2 + i * 1.15)) * 9;
      ctx.fillStyle = i % 2 === 0 ? "#7AA8FF" : "#5A7BFF";
      roundedRect(ctx, flowX + 9 + i * 4.2, 23 - barH * 0.5, 2.2, barH, 1.1);
      ctx.fill();
    }

    // 3. Pulsing active session dots in sidebar
    let rowY = TITLE_H + 72;
    for (const row of DEMO_SESSIONS) {
      if (row.state !== "hibernated") {
        const dotX = SIDE_W - 23;
        ctx.beginPath();
        ctx.arc(dotX, rowY + 35.5, 3, 0, Math.PI * 2);
        ctx.fillStyle = row.accent;
        ctx.globalAlpha = 0.55 + 0.45 * pulse;
        ctx.fill();
        ctx.globalAlpha = 1;
      }
      rowY += 58;
    }

    // 4. Breathing memory bar in sidebar
    const cardY = DEMO_HEIGHT - 102;
    const fillGrad = ctx.createLinearGradient(24, 0, 76, 0);
    fillGrad.addColorStop(0, "#1A2FFB");
    fillGrad.addColorStop(1, "#19C37D");
    roundedRect(ctx, 24, cardY + 64, 42 + Math.sin(t * 1.4) * 2.5, 7, 3.5);
    ctx.fillStyle = fillGrad;
    ctx.fill();

    // 5. Typing command & bus replies
    const contentX = SIDE_W + 28;
    const cmdY = 320;
    const typePhase = (t * 20) % (STREAM_COMMAND.length + 42);
    const visibleChars = Math.min(STREAM_COMMAND.length, Math.floor(typePhase));
    const typedText = STREAM_COMMAND.slice(0, visibleChars);

    ctx.font = `500 12.5px ${FONT_MONO}`;
    ctx.fillStyle = "#19C37D";
    ctx.fillText("❯", contentX, cmdY);
    ctx.fillStyle = "#F4F7FC";
    ctx.fillText(typedText, contentX + 16, cmdY);

    if (visibleChars < STREAM_COMMAND.length) {
      const tw = ctx.measureText(typedText).width;
      ctx.fillStyle = "#7AA8FF";
      ctx.fillRect(contentX + 18 + tw, cmdY - 7, 7.5, 15);
    }

    if (visibleChars >= STREAM_COMMAND.length * 0.68) {
      ctx.font = `400 12px ${FONT_MONO}`;
      ctx.fillStyle = "#7AA8FF";
      ctx.fillText("[velox-bus]", contentX, cmdY + 24);
      ctx.fillStyle = "#B6C2D8";
      ctx.fillText("delivered -> 2a6f437d (0.4 ms · local named pipe)", contentX + 90, cmdY + 24);
    }

    ctx.font = `400 12px ${FONT_MONO}`;
    ctx.fillStyle = "#19C37D";
    ctx.fillText("[mcp-proxy]", contentX, cmdY + 46);
    ctx.fillStyle = "#A9B6CC";
    ctx.fillText("1 warm backend (codegraph · 9 MB), 4 dormant · 0 duplicates", contentX + 90, cmdY + 46);

    // 6. Live spinner in diff header
    const spinnerFrames = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];
    const spin = spinnerFrames[Math.floor(t * 9) % spinnerFrames.length];
    ctx.font = `500 12px ${FONT_MONO}`;
    ctx.fillStyle = "#F08F69";
    ctx.fillText(`${spin} Claude · diff applied across 4 shaders`, contentX + 12, 420);

    // 7. Bottom active prompt cursor
    const promptY = 560;
    ctx.font = `500 12.5px ${FONT_MONO}`;
    ctx.fillStyle = "#19C37D";
    ctx.fillText("❯", contentX, promptY);
    if (visibleChars >= STREAM_COMMAND.length) {
      ctx.fillStyle = `rgba(242, 245, 251, ${(0.25 + 0.75 * blink).toFixed(2)})`;
      ctx.fillRect(contentX + 16, promptY - 7, 7.5, 15);
    }

    // 8. Live working-set sparkline wave
    const spW = 260;
    const spH = 82;
    const spX = DEMO_WIDTH - spW - 22;
    const spY = DEMO_HEIGHT - spH - 18;
    ctx.beginPath();
    const pts = 28;
    for (let i = 0; i <= pts; i++) {
      const px = spX + 12 + (i / pts) * (spW - 24);
      const wave = Math.sin(i * 0.45 + t * 2.1) * 2.2 + Math.cos(i * 0.9 - t * 1.4) * 1.3;
      const py = spY + 52 + wave;
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.strokeStyle = "#3B5BFF";
    ctx.lineWidth = 1.8;
    ctx.stroke();

    ctx.lineTo(spX + spW - 12, spY + spH - 10);
    ctx.lineTo(spX + 12, spY + spH - 10);
    ctx.closePath();
    const sparkFill = ctx.createLinearGradient(0, spY + 38, 0, spY + spH - 10);
    sparkFill.addColorStop(0, "rgba(59, 91, 255, 0.28)");
    sparkFill.addColorStop(1, "rgba(59, 91, 255, 0)");
    ctx.fillStyle = sparkFill;
    ctx.fill();

    ctx.restore();
  }
}

/* -------------------------------------------------------------------------- */
/* Module Card High-Resolution Visual Generators (6 bespoke scenes)           */
/* -------------------------------------------------------------------------- */

function drawHibernationVisual(ctx: CanvasRenderingContext2D, w: number, h: number, t: number): void {
  const bg = ctx.createLinearGradient(0, 0, w, h);
  bg.addColorStop(0, "#090D18");
  bg.addColorStop(0.55, "#0F162A");
  bg.addColorStop(1, "#0B1020");
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, w, h);

  drawSubtleGrid(ctx, w, h, 48, "rgba(122, 168, 255, 0.045)");

  const halo = ctx.createRadialGradient(w * 0.28, h * 0.46, 20, w * 0.28, h * 0.46, w * 0.38);
  halo.addColorStop(0, "rgba(26, 47, 251, 0.34)");
  halo.addColorStop(0.5, "rgba(59, 91, 255, 0.11)");
  halo.addColorStop(1, "rgba(9, 13, 24, 0)");
  ctx.fillStyle = halo;
  ctx.fillRect(0, 0, w, h);

  for (let i = 0; i < 4; i++) {
    const r = 110 + i * 54 + Math.sin(t * 1.4 - i * 0.6) * 8;
    ctx.beginPath();
    ctx.arc(w * 0.28, h * 0.46, r, 0, Math.PI * 2);
    ctx.strokeStyle = `rgba(122, 168, 255, ${(0.16 - i * 0.032).toFixed(3)})`;
    ctx.lineWidth = 1.2;
    ctx.stroke();
  }

  ctx.textBaseline = "alphabetic";
  ctx.font = `500 15px ${FONT_MONO}`;
  ctx.fillStyle = "#7AA8FF";
  ctx.fillText("SUSPENDED SESSION RSS", w * 0.08, h * 0.33);

  ctx.font = `500 132px ${FONT_SANS}`;
  ctx.fillStyle = "#F4F7FF";
  ctx.fillText("0 MB", w * 0.075, h * 0.51);

  ctx.font = `400 18px ${FONT_MONO}`;
  ctx.fillStyle = "#8D9BB6";
  ctx.fillText("scrollback snapshot · instant wake", w * 0.08, h * 0.58);

  roundedRect(ctx, w * 0.08, h * 0.65, 252, 40, 20);
  ctx.fillStyle = "rgba(25, 195, 125, 0.14)";
  ctx.fill();
  ctx.strokeStyle = "rgba(25, 195, 125, 0.4)";
  ctx.lineWidth = 1.2;
  ctx.stroke();
  ctx.textBaseline = "middle";
  ctx.font = `500 14px ${FONT_MONO}`;
  ctx.fillStyle = "#19C37D";
  ctx.fillText("↓ 2.4 GB → 42 MB (-98.2%)", w * 0.08 + 20, h * 0.65 + 20);

  const stackX = w * 0.54;
  const stackW = w * 0.38;
  const cards: readonly {
    name: string;
    agent: "claude" | "agy" | "codex" | "opencode";
    ram: string;
    active: boolean;
    color: string;
  }[] = [
    { name: "claude · core-api", agent: "claude", ram: "19 MB", active: true, color: "#F08F69" },
    { name: "antigravity · ui", agent: "agy", ram: "14 MB", active: true, color: "#7AA8FF" },
    { name: "codex · e2e-runner", agent: "codex", ram: "0 MB", active: false, color: "#19C37D" },
    { name: "opencode · docs", agent: "opencode", ram: "0 MB", active: false, color: "#E8E6E3" },
    { name: "claude · migrations", agent: "claude", ram: "0 MB", active: false, color: "#F08F69" },
  ];

  let y = h * 0.15;
  cards.forEach((c, idx) => {
    const ch = c.active ? 86 : 64;
    const floatX = c.active ? 0 : Math.sin(t * 1.1 + idx) * 3;
    roundedRect(ctx, stackX + floatX, y, stackW, ch, 14);
    ctx.fillStyle = c.active ? "rgba(24, 33, 56, 0.92)" : "rgba(15, 22, 40, 0.62)";
    ctx.fill();
    ctx.strokeStyle = c.active ? "rgba(122, 168, 255, 0.35)" : "rgba(122, 168, 255, 0.14)";
    ctx.lineWidth = 1.25;
    ctx.stroke();

    drawAgentGlyph(ctx, c.agent, stackX + floatX + 34, y + ch * 0.5, c.active ? 12 : 9, c.active ? 1 : 0.4);

    ctx.font = `500 ${c.active ? 18 : 15}px ${FONT_SANS}`;
    ctx.fillStyle = c.active ? "#F2F5FB" : "#7D8BA7";
    ctx.fillText(c.name, stackX + floatX + 60, y + ch * 0.5 - (c.active ? 8 : 0));

    if (c.active) {
      ctx.font = `400 12px ${FONT_MONO}`;
      ctx.fillStyle = c.color;
      ctx.fillText("LIVE PTY · ATTACHED", stackX + floatX + 60, y + ch * 0.5 + 14);
    }

    const pillW = 78;
    const px = stackX + floatX + stackW - pillW - 18;
    roundedRect(ctx, px, y + ch * 0.5 - 14, pillW, 28, 8);
    ctx.fillStyle = c.active ? "rgba(255, 255, 255, 0.08)" : "rgba(26, 47, 251, 0.26)";
    ctx.fill();
    ctx.font = `500 13px ${FONT_MONO}`;
    ctx.fillStyle = c.active ? "#F2F5FB" : "#97B8FF";
    ctx.textAlign = "center";
    ctx.fillText(c.ram, px + pillW * 0.5, y + ch * 0.5 + 0.5);
    ctx.textAlign = "left";

    y += ch + 16;
  });
}

function drawJobObjectsVisual(ctx: CanvasRenderingContext2D, w: number, h: number, t: number): void {
  const bg = ctx.createLinearGradient(0, 0, w, h);
  bg.addColorStop(0, "#0C0E12");
  bg.addColorStop(1, "#131720");
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, w, h);

  drawSubtleGrid(ctx, w, h, 40, "rgba(255, 255, 255, 0.032)");

  const glow = ctx.createRadialGradient(w * 0.5, h * 0.5, 40, w * 0.5, h * 0.5, w * 0.44);
  glow.addColorStop(0, "rgba(25, 195, 125, 0.16)");
  glow.addColorStop(1, "rgba(12, 14, 18, 0)");
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, w, h);

  const bx = w * 0.11;
  const by = h * 0.14;
  const bw = w * 0.78;
  const bh = h * 0.72;

  roundedRect(ctx, bx, by, bw, bh, 22);
  ctx.fillStyle = "rgba(16, 21, 30, 0.85)";
  ctx.fill();
  ctx.setLineDash([10, 7]);
  ctx.lineDashOffset = -t * 14;
  ctx.strokeStyle = "rgba(25, 195, 125, 0.52)";
  ctx.lineWidth = 2;
  ctx.stroke();
  ctx.setLineDash([]);

  ctx.textBaseline = "middle";
  ctx.font = `500 13px ${FONT_MONO}`;
  ctx.fillStyle = "#19C37D";
  ctx.fillText("WIN32 KERNEL · JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE", bx + 28, by + 32);

  roundedRect(ctx, bx + bw - 156, by + 16, 130, 32, 8);
  ctx.fillStyle = "rgba(25, 195, 125, 0.16)";
  ctx.fill();
  ctx.fillStyle = "#36E099";
  ctx.textAlign = "center";
  ctx.fillText("0 ORPHANS", bx + bw - 91, by + 32.5);
  ctx.textAlign = "left";

  const rootW = 248;
  const rootH = 82;
  const rootX = w * 0.5 - rootW * 0.5;
  const rootY = by + 76;
  roundedRect(ctx, rootX, rootY, rootW, rootH, 14);
  ctx.fillStyle = "#1A2232";
  ctx.fill();
  ctx.strokeStyle = "rgba(255, 255, 255, 0.22)";
  ctx.lineWidth = 1.5;
  ctx.stroke();
  drawVeloxMark(ctx, rootX + 20, rootY + 23, 36, 1);
  ctx.font = `500 18px ${FONT_SANS}`;
  ctx.fillStyle = "#F4F7FC";
  ctx.fillText("velox.exe", rootX + 68, rootY + 32);
  ctx.font = `400 12.5px ${FONT_MONO}`;
  ctx.fillStyle = "#8C9BB5";
  ctx.fillText("HANDLE 0x4821", rootX + 68, rootY + 54);

  const children: readonly { label: string; pid: string; color: string; sub: string }[] = [
    { label: "conpty-host", pid: "PID 5102", color: "#F08F69", sub: "claude-code" },
    { label: "node-worker", pid: "PID 5148", color: "#7AA8FF", sub: "vite / tsserver" },
    { label: "cargo-check", pid: "PID 5190", color: "#19C37D", sub: "rustc gnu" },
    { label: "mcp-stdio", pid: "PID 5214", color: "#A78BFA", sub: "codegraph" },
  ];

  const colGap = 24;
  const childW = (bw - 88 - colGap * 3) / 4;
  const childH = 128;
  const childY = rootY + 184;
  const busY = rootY + rootH + 54;

  ctx.strokeStyle = "rgba(255, 255, 255, 0.16)";
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(w * 0.5, rootY + rootH);
  ctx.lineTo(w * 0.5, busY);
  ctx.stroke();

  const firstCenter = bx + 44 + childW * 0.5;
  const lastCenter = bx + bw - 44 - childW * 0.5;
  ctx.beginPath();
  ctx.moveTo(firstCenter, busY);
  ctx.lineTo(lastCenter, busY);
  ctx.stroke();

  children.forEach((child, i) => {
    const cx = bx + 44 + i * (childW + colGap);
    const midX = cx + childW * 0.5;

    ctx.strokeStyle = "rgba(255, 255, 255, 0.16)";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(midX, busY);
    ctx.lineTo(midX, childY);
    ctx.stroke();

    const p = (0.35 + t * 0.9 + i * 0.24) % 1;
    ctx.beginPath();
    ctx.arc(midX, busY + p * (childY - busY), 4, 0, Math.PI * 2);
    ctx.fillStyle = child.color;
    ctx.fill();

    roundedRect(ctx, cx, childY, childW, childH, 14);
    ctx.fillStyle = "#131924";
    ctx.fill();
    ctx.strokeStyle = `${child.color}66`;
    ctx.lineWidth = 1.4;
    ctx.stroke();

    ctx.fillStyle = child.color;
    ctx.beginPath();
    ctx.arc(cx + 22, childY + 28, 5, 0, Math.PI * 2);
    ctx.fill();

    ctx.font = `500 15px ${FONT_MONO}`;
    ctx.fillStyle = "#EEF2FA";
    ctx.fillText(child.label, cx + 18, childY + 62);
    ctx.font = `400 12.5px ${FONT_SANS}`;
    ctx.fillStyle = "#8896AE";
    ctx.fillText(child.sub, cx + 18, childY + 84);
    ctx.font = `400 11.5px ${FONT_MONO}`;
    ctx.fillStyle = "#5B6982";
    ctx.fillText(child.pid, cx + 18, childY + 108);
  });

  ctx.font = `400 13px ${FONT_MONO}`;
  ctx.fillStyle = "#7B8A9E";
  ctx.fillText("Close tab / kill app → atomic tree teardown in < 2 ms", bx + 28, by + bh - 28);
}

function drawMcpGatewayVisual(ctx: CanvasRenderingContext2D, w: number, h: number, t: number): void {
  const bg = ctx.createLinearGradient(0, 0, w, h);
  bg.addColorStop(0, "#070B22");
  bg.addColorStop(0.5, "#0B133D");
  bg.addColorStop(1, "#070A1D");
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, w, h);

  drawSubtleGrid(ctx, w, h, 46, "rgba(90, 123, 255, 0.06)");

  const hubX = w * 0.5;
  const hubY = h * 0.5;

  const halo = ctx.createRadialGradient(hubX, hubY, 20, hubX, hubY, w * 0.34);
  halo.addColorStop(0, "rgba(26, 47, 251, 0.55)");
  halo.addColorStop(0.5, "rgba(59, 91, 255, 0.18)");
  halo.addColorStop(1, "rgba(7, 11, 34, 0)");
  ctx.fillStyle = halo;
  ctx.fillRect(0, 0, w, h);

  const agents: readonly {
    name: string;
    kind: "claude" | "agy" | "codex" | "opencode";
    color: string;
  }[] = [
    { name: "Claude Code", kind: "claude", color: "#F08F69" },
    { name: "Antigravity", kind: "agy", color: "#7AA8FF" },
    { name: "Codex CLI", kind: "codex", color: "#19C37D" },
    { name: "OpenCode", kind: "opencode", color: "#E8E6E3" },
  ];

  const backends: readonly { name: string; warm: boolean; ram: string }[] = [
    { name: "codegraph", warm: true, ram: "9 MB" },
    { name: "chrome-cdp", warm: false, ram: "0 MB" },
    { name: "stitch-ui", warm: false, ram: "0 MB" },
    { name: "postgres", warm: false, ram: "0 MB" },
    { name: "github-api", warm: false, ram: "0 MB" },
  ];

  ctx.textBaseline = "middle";

  const leftX = w * 0.08;
  const pillW = 216;
  const pillH = 58;
  agents.forEach((a, i) => {
    const py = h * 0.2 + i * (h * 0.18) - pillH * 0.5;
    const sx = leftX + pillW;
    const sy = py + pillH * 0.5;

    ctx.beginPath();
    ctx.moveTo(sx, sy);
    ctx.bezierCurveTo(sx + 120, sy, hubX - 140, hubY, hubX - 88, hubY);
    ctx.strokeStyle = `${a.color}66`;
    ctx.lineWidth = 2.2;
    ctx.stroke();

    const u = (0.3 + t * 0.55 + i * 0.27) % 1;
    const inv = 1 - u;
    const px =
      inv * inv * inv * sx +
      3 * inv * inv * u * (sx + 120) +
      3 * inv * u * u * (hubX - 140) +
      u * u * u * (hubX - 88);
    const pyDot =
      inv * inv * inv * sy +
      3 * inv * inv * u * sy +
      3 * inv * u * u * hubY +
      u * u * u * hubY;
    ctx.beginPath();
    ctx.arc(px, pyDot, 4.5, 0, Math.PI * 2);
    ctx.fillStyle = a.color;
    ctx.fill();

    roundedRect(ctx, leftX, py, pillW, pillH, 13);
    ctx.fillStyle = "rgba(15, 22, 52, 0.9)";
    ctx.fill();
    ctx.strokeStyle = `${a.color}55`;
    ctx.lineWidth = 1.25;
    ctx.stroke();

    drawAgentGlyph(ctx, a.kind, leftX + 28, sy, 10, 1);
    ctx.font = `500 15px ${FONT_SANS}`;
    ctx.fillStyle = "#F0F4FF";
    ctx.fillText(a.name, leftX + 52, sy);
  });

  const rightX = w - w * 0.08 - pillW;
  const backH = 50;
  backends.forEach((b, i) => {
    const py = h * 0.16 + i * (h * 0.165) - backH * 0.5;
    const ey = py + backH * 0.5;

    ctx.beginPath();
    ctx.moveTo(hubX + 88, hubY);
    ctx.bezierCurveTo(hubX + 145, hubY, rightX - 115, ey, rightX, ey);
    ctx.strokeStyle = b.warm ? "rgba(25, 195, 125, 0.85)" : "rgba(122, 168, 255, 0.16)";
    ctx.lineWidth = b.warm ? 2.8 : 1.5;
    if (!b.warm) ctx.setLineDash([6, 6]);
    ctx.stroke();
    ctx.setLineDash([]);

    if (b.warm) {
      const u = (0.45 + t * 0.85) % 1;
      const inv = 1 - u;
      const px =
        inv * inv * inv * (hubX + 88) +
        3 * inv * inv * u * (hubX + 145) +
        3 * inv * u * u * (rightX - 115) +
        u * u * u * rightX;
      const pyDot =
        inv * inv * inv * hubY +
        3 * inv * inv * u * hubY +
        3 * inv * u * u * ey +
        u * u * u * ey;
      ctx.beginPath();
      ctx.arc(px, pyDot, 5.2, 0, Math.PI * 2);
      ctx.fillStyle = "#36E099";
      ctx.fill();
    }

    roundedRect(ctx, rightX, py, pillW, backH, 12);
    ctx.fillStyle = b.warm ? "rgba(16, 42, 48, 0.92)" : "rgba(13, 19, 44, 0.55)";
    ctx.fill();
    ctx.strokeStyle = b.warm ? "rgba(25, 195, 125, 0.65)" : "rgba(122, 168, 255, 0.16)";
    ctx.lineWidth = 1.25;
    ctx.stroke();

    ctx.fillStyle = b.warm ? "#19C37D" : "#44527A";
    ctx.beginPath();
    ctx.arc(rightX + 20, ey, 4.2, 0, Math.PI * 2);
    ctx.fill();

    ctx.font = `500 13.5px ${FONT_MONO}`;
    ctx.fillStyle = b.warm ? "#ECFDF5" : "#6F7FA8";
    ctx.fillText(b.name, rightX + 34, ey);

    ctx.textAlign = "right";
    ctx.font = `400 11.5px ${FONT_MONO}`;
    ctx.fillStyle = b.warm ? "#36E099" : "#51608A";
    ctx.fillText(b.ram, rightX + pillW - 14, ey);
    ctx.textAlign = "left";
  });

  const ringR = 104 + Math.sin(t * 2) * 4;
  ctx.beginPath();
  ctx.arc(hubX, hubY, ringR, 0, Math.PI * 2);
  ctx.strokeStyle = "rgba(92, 124, 255, 0.28)";
  ctx.lineWidth = 1.5;
  ctx.stroke();

  const hubGrad = ctx.createLinearGradient(hubX - 88, hubY - 88, hubX + 88, hubY + 88);
  hubGrad.addColorStop(0, "#1A2FFB");
  hubGrad.addColorStop(1, "#071BDF");
  roundedRect(ctx, hubX - 88, hubY - 88, 176, 176, 36);
  ctx.fillStyle = hubGrad;
  ctx.fill();
  ctx.strokeStyle = "rgba(255, 255, 255, 0.35)";
  ctx.lineWidth = 1.6;
  ctx.stroke();

  ctx.textAlign = "center";
  ctx.font = `500 11.5px ${FONT_MONO}`;
  ctx.fillStyle = "rgba(232, 238, 255, 0.82)";
  ctx.fillText("SHARED HUB", hubX, hubY - 26);
  ctx.font = `500 28px ${FONT_SANS}`;
  ctx.fillStyle = "#FFFFFF";
  ctx.fillText("MCP", hubX, hubY + 4);
  ctx.font = `500 13px ${FONT_MONO}`;
  ctx.fillStyle = "#A8FFDB";
  ctx.fillText("1 / 5 WARM", hubX, hubY + 34);
  ctx.textAlign = "left";
}

function drawVeloxOnlineVisual(ctx: CanvasRenderingContext2D, w: number, h: number, t: number): void {
  const bg = ctx.createLinearGradient(0, 0, w, h);
  bg.addColorStop(0, "#0F1117");
  bg.addColorStop(1, "#181B24");
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, w, h);

  drawSubtleGrid(ctx, w, h, 44, "rgba(255, 255, 255, 0.03)");

  const g1 = ctx.createRadialGradient(w * 0.32, h * 0.5, 10, w * 0.32, h * 0.5, 360);
  g1.addColorStop(0, "rgba(240, 143, 105, 0.2)");
  g1.addColorStop(1, "rgba(15, 17, 23, 0)");
  ctx.fillStyle = g1;
  ctx.fillRect(0, 0, w, h);

  const g2 = ctx.createRadialGradient(w * 0.76, h * 0.52, 10, w * 0.76, h * 0.52, 320);
  g2.addColorStop(0, "rgba(59, 91, 255, 0.26)");
  g2.addColorStop(1, "rgba(15, 17, 23, 0)");
  ctx.fillStyle = g2;
  ctx.fillRect(0, 0, w, h);

  for (let i = 0; i < 3; i++) {
    const bend = -120 - i * 44;
    ctx.beginPath();
    ctx.moveTo(w * 0.48, h * 0.46 + i * 16);
    ctx.quadraticCurveTo(w * 0.58, h * 0.46 + bend, w * 0.68, h * 0.42 + i * 16);
    ctx.strokeStyle =
      i === 0
        ? "rgba(240, 143, 105, 0.65)"
        : i === 1
          ? "rgba(122, 168, 255, 0.65)"
          : "rgba(25, 195, 125, 0.55)";
    ctx.lineWidth = 2;
    ctx.setLineDash([8, 8]);
    ctx.lineDashOffset = -t * (28 + i * 10);
    ctx.stroke();
  }
  ctx.setLineDash([]);

  roundedRect(ctx, w * 0.5 - 78, h * 0.16, 156, 34, 17);
  ctx.fillStyle = "rgba(20, 26, 40, 0.92)";
  ctx.fill();
  ctx.strokeStyle = "rgba(122, 168, 255, 0.35)";
  ctx.lineWidth = 1.2;
  ctx.stroke();
  ctx.textBaseline = "middle";
  ctx.textAlign = "center";
  ctx.font = `500 12px ${FONT_MONO}`;
  ctx.fillStyle = "#DCE7FF";
  ctx.fillText("E2E RELAY · 18ms", w * 0.5, h * 0.16 + 17.5);
  ctx.textAlign = "left";

  const dx = w * 0.08;
  const dy = h * 0.25;
  const dw = w * 0.44;
  const dh = h * 0.54;
  roundedRect(ctx, dx, dy, dw, dh, 18);
  ctx.fillStyle = "#0B0E14";
  ctx.fill();
  ctx.strokeStyle = "rgba(255, 255, 255, 0.14)";
  ctx.lineWidth = 1.5;
  ctx.stroke();

  drawVeloxMark(ctx, dx + 18, dy + 14, 22, 1);
  ctx.font = `500 13px ${FONT_MONO}`;
  ctx.fillStyle = "#A4B1C8";
  ctx.fillText("WORKSTATION · WINDOWS 11", dx + 48, dy + 25.5);

  const lines: readonly [string, string][] = [
    ["#19C37D", "❯ velox online --pair"],
    ["#7AA8FF", "[relay] tunnel established (x25519)"],
    ["#F08F69", "claude  · waiting approval on auth.rs"],
    ["#A3B1CA", "  +42 -8 lines · cargo test passed"],
    ["#19C37D", "✓ approved remotely from phone"],
  ];
  ctx.font = `400 13.5px ${FONT_MONO}`;
  lines.forEach(([col, text], i) => {
    ctx.fillStyle = col;
    ctx.fillText(text, dx + 26, dy + 92 + i * 42);
  });

  const mx = w * 0.66;
  const my = h * 0.15;
  const mw = w * 0.24;
  const mh = h * 0.72;
  roundedRect(ctx, mx, my, mw, mh, 34);
  ctx.fillStyle = "#0A0D13";
  ctx.fill();
  ctx.strokeStyle = "rgba(255, 255, 255, 0.22)";
  ctx.lineWidth = 2.4;
  ctx.stroke();

  roundedRect(ctx, mx + mw * 0.5 - 38, my + 14, 76, 16, 8);
  ctx.fillStyle = "#171D29";
  ctx.fill();

  ctx.font = `500 14px ${FONT_SANS}`;
  ctx.fillStyle = "#F4F7FC";
  ctx.fillText("Velox Online", mx + 24, my + 62);
  ctx.fillStyle = "#19C37D";
  ctx.beginPath();
  ctx.arc(mx + mw - 28, my + 62, 5, 0, Math.PI * 2);
  ctx.fill();

  roundedRect(ctx, mx + 18, my + 98, mw - 36, 178, 16);
  ctx.fillStyle = "#141A26";
  ctx.fill();
  ctx.strokeStyle = "rgba(240, 143, 105, 0.4)";
  ctx.lineWidth = 1.2;
  ctx.stroke();
  drawAgentGlyph(ctx, "claude", mx + 40, my + 126, 8.5, 1);
  ctx.font = `500 13px ${FONT_SANS}`;
  ctx.fillStyle = "#F4F7FC";
  ctx.fillText("Claude · Auth PR", mx + 58, my + 126);
  ctx.font = `400 11.5px ${FONT_MONO}`;
  ctx.fillStyle = "#9BA8BF";
  ctx.fillText("Apply patch to", mx + 32, my + 162);
  ctx.fillText("src/auth/token.rs?", mx + 32, my + 182);

  roundedRect(ctx, mx + 32, my + 214, mw - 64, 42, 11);
  ctx.fillStyle = "#1A2FFB";
  ctx.fill();
  ctx.textAlign = "center";
  ctx.font = `500 13px ${FONT_SANS}`;
  ctx.fillStyle = "#FFFFFF";
  ctx.fillText("Approve & Resume", mx + mw * 0.5, my + 235.5);
  ctx.textAlign = "left";

  const rows: readonly [string, string][] = [
    ["Antigravity · streaming", "#7AA8FF"],
    ["Codex · 0 MB sleep", "#5E6B85"],
    ["OpenCode · 0 MB sleep", "#5E6B85"],
  ];
  rows.forEach(([txt, col], i) => {
    roundedRect(ctx, mx + 18, my + 300 + i * 52, mw - 36, 40, 10);
    ctx.fillStyle = "rgba(255,255,255,0.035)";
    ctx.fill();
    ctx.font = `400 11.5px ${FONT_MONO}`;
    ctx.fillStyle = col;
    ctx.fillText(txt, mx + 32, my + 320 + i * 52);
  });
}

function drawWebglThemesVisual(ctx: CanvasRenderingContext2D, w: number, h: number, t: number): void {
  const bg = ctx.createLinearGradient(0, 0, w, h);
  bg.addColorStop(0, "#101219");
  bg.addColorStop(1, "#181C28");
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, w, h);

  drawSubtleGrid(ctx, w, h, 36, "rgba(255, 255, 255, 0.035)");

  const themes: readonly {
    name: string;
    bg: string;
    bar: string;
    ink: string;
    accent: string;
    accent2: string;
    border: string;
    angle: number;
    ox: number;
    oy: number;
  }[] = [
    {
      name: "Ember Mono",
      bg: "#181210",
      bar: "#241B18",
      ink: "#F6EAE4",
      accent: "#F08F69",
      accent2: "#E7B96D",
      border: "rgba(240, 143, 105, 0.35)",
      angle: -0.14,
      ox: -195,
      oy: 48,
    },
    {
      name: "Cobalt Studio",
      bg: "#0B1233",
      bar: "#121D52",
      ink: "#EAF0FF",
      accent: "#3B5BFF",
      accent2: "#7AA8FF",
      border: "rgba(122, 168, 255, 0.4)",
      angle: -0.05,
      ox: -65,
      oy: 8,
    },
    {
      name: "Paper Light",
      bg: "#F4F5F8",
      bar: "#E6E9F0",
      ink: "#11141C",
      accent: "#1A2FFB",
      accent2: "#0E9F6E",
      border: "rgba(17, 20, 28, 0.14)",
      angle: 0.04,
      ox: 68,
      oy: -12,
    },
    {
      name: "Obsidian GPU",
      bg: "#0B0E14",
      bar: "#131924",
      ink: "#F2F5FB",
      accent: "#19C37D",
      accent2: "#7AA8FF",
      border: "rgba(255, 255, 255, 0.18)",
      angle: 0.13,
      ox: 198,
      oy: 32,
    },
  ];

  const cardW = 340;
  const cardH = 410;
  ctx.textBaseline = "middle";

  themes.forEach((th, idx) => {
    ctx.save();
    const bob = Math.sin(t * 1.3 + idx * 0.9) * 8;
    ctx.translate(w * 0.5 + th.ox, h * 0.52 + th.oy + bob);
    ctx.rotate(th.angle + Math.sin(t * 0.7 + idx) * 0.012);

    ctx.shadowColor = "rgba(0, 0, 0, 0.45)";
    ctx.shadowBlur = 36;
    ctx.shadowOffsetY = 20;

    roundedRect(ctx, -cardW * 0.5, -cardH * 0.5, cardW, cardH, 20);
    ctx.fillStyle = th.bg;
    ctx.fill();
    ctx.shadowBlur = 0;
    ctx.shadowOffsetY = 0;
    ctx.strokeStyle = th.border;
    ctx.lineWidth = 1.6;
    ctx.stroke();

    roundedRect(ctx, -cardW * 0.5, -cardH * 0.5, cardW, 44, 20);
    ctx.fillStyle = th.bar;
    ctx.fill();
    ctx.fillRect(-cardW * 0.5, -cardH * 0.5 + 24, cardW, 20);

    ctx.fillStyle = th.accent;
    ctx.beginPath();
    ctx.arc(-cardW * 0.5 + 24, -cardH * 0.5 + 22, 5.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = th.accent2;
    ctx.beginPath();
    ctx.arc(-cardW * 0.5 + 42, -cardH * 0.5 + 22, 5.5, 0, Math.PI * 2);
    ctx.fill();

    ctx.font = `500 13px ${FONT_MONO}`;
    ctx.fillStyle = th.ink;
    ctx.fillText(th.name, -cardW * 0.5 + 64, -cardH * 0.5 + 22.5);

    const rows = [
      [0.32, th.accent],
      [0.68, th.ink],
      [0.54, th.accent2],
      [0.78, th.ink],
      [0.44, th.accent],
      [0.71, th.ink],
      [0.6, th.accent2],
      [0.48, th.ink],
    ] as const;

    rows.forEach(([ratio, col], r) => {
      const ly = -cardH * 0.5 + 78 + r * 30;
      ctx.globalAlpha = col === th.ink ? 0.5 : 0.9;
      roundedRect(ctx, -cardW * 0.5 + 26, ly, (cardW - 52) * ratio, 10, 5);
      ctx.fillStyle = col;
      ctx.fill();
    });
    ctx.globalAlpha = 1;

    const chipCols = [th.accent, th.accent2, th.ink, th.bar];
    chipCols.forEach((c, ci) => {
      roundedRect(ctx, -cardW * 0.5 + 26 + ci * 72, cardH * 0.5 - 64, 62, 36, 9);
      ctx.fillStyle = c;
      ctx.fill();
      ctx.strokeStyle = th.border;
      ctx.lineWidth = 1;
      ctx.stroke();
    });

    ctx.restore();
  });

  roundedRect(ctx, 42, 38, 250, 36, 18);
  ctx.fillStyle = "rgba(10, 14, 24, 0.78)";
  ctx.fill();
  ctx.strokeStyle = "rgba(255, 255, 255, 0.14)";
  ctx.lineWidth = 1.2;
  ctx.stroke();
  ctx.font = `500 12.5px ${FONT_MONO}`;
  ctx.fillStyle = "#E8EEF9";
  ctx.fillText("XTERM WEBGL2 · 120 FPS", 64, 56.5);
}

function drawFlowQuotasVisual(ctx: CanvasRenderingContext2D, w: number, h: number, t: number): void {
  const bg = ctx.createLinearGradient(0, 0, w, h);
  bg.addColorStop(0, "#0C0F1A");
  bg.addColorStop(0.55, "#111629");
  bg.addColorStop(1, "#0B0E17");
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, w, h);

  drawSubtleGrid(ctx, w, h, 48, "rgba(122, 168, 255, 0.04)");

  const meters: readonly { label: string; sub: string; pct: number; color: string; cx: number }[] = [
    { label: "CLAUDE 5H", sub: "reset 2h 14m", pct: 0.34, color: "#F08F69", cx: w * 0.23 },
    { label: "ANTIGRAVITY", sub: "reset 4h 40m", pct: 0.61, color: "#7AA8FF", cx: w * 0.5 },
    { label: "CODEX CLI", sub: "reset 18h 05m", pct: 0.19, color: "#19C37D", cx: w * 0.77 },
  ];

  const my = h * 0.34;
  const r = 92;
  const startAngle = Math.PI * 0.78;
  const sweep = Math.PI * 1.44;
  ctx.textBaseline = "middle";

  meters.forEach((m, idx) => {
    const animatedPct = m.pct + Math.sin(t * 0.8 + idx * 1.4) * 0.025;

    const mg = ctx.createRadialGradient(m.cx, my, 10, m.cx, my, 130);
    mg.addColorStop(0, `${m.color}22`);
    mg.addColorStop(1, "rgba(0,0,0,0)");
    ctx.fillStyle = mg;
    ctx.beginPath();
    ctx.arc(m.cx, my, 130, 0, Math.PI * 2);
    ctx.fill();

    ctx.beginPath();
    ctx.arc(m.cx, my, r, startAngle, startAngle + sweep);
    ctx.strokeStyle = "rgba(255, 255, 255, 0.09)";
    ctx.lineWidth = 12;
    ctx.lineCap = "round";
    ctx.stroke();

    const endAngle = startAngle + sweep * animatedPct;
    ctx.beginPath();
    ctx.arc(m.cx, my, r, startAngle, endAngle);
    ctx.strokeStyle = m.color;
    ctx.lineWidth = 12;
    ctx.lineCap = "round";
    ctx.stroke();

    ctx.beginPath();
    ctx.arc(m.cx + Math.cos(endAngle) * r, my + Math.sin(endAngle) * r, 5, 0, Math.PI * 2);
    ctx.fillStyle = "#FFFFFF";
    ctx.fill();

    ctx.textAlign = "center";
    ctx.font = `500 38px ${FONT_SANS}`;
    ctx.fillStyle = "#F4F7FF";
    ctx.fillText(`${Math.round(animatedPct * 100)}%`, m.cx, my - 4);

    ctx.font = `500 12px ${FONT_MONO}`;
    ctx.fillStyle = m.color;
    ctx.fillText(m.label, m.cx, my + 28);

    ctx.font = `400 11px ${FONT_MONO}`;
    ctx.fillStyle = "#6F7E9B";
    ctx.fillText(m.sub, m.cx, my + 84);
  });

  const waveY = h * 0.77;
  const waves: readonly { amp: number; freq: number; speed: number; color: string; width: number }[] = [
    { amp: 46, freq: 0.0085, speed: 1.6, color: "rgba(26, 47, 251, 0.65)", width: 3.2 },
    { amp: 34, freq: 0.012, speed: -1.1, color: "rgba(122, 168, 255, 0.55)", width: 2.2 },
    { amp: 24, freq: 0.017, speed: 2.2, color: "rgba(25, 195, 125, 0.48)", width: 1.8 },
    { amp: 18, freq: 0.021, speed: -1.9, color: "rgba(240, 143, 105, 0.42)", width: 1.5 },
  ];

  for (const wv of waves) {
    ctx.beginPath();
    for (let x = 0; x <= w; x += 8) {
      const env = Math.sin((x / w) * Math.PI);
      const y =
        waveY +
        Math.sin(x * wv.freq + t * wv.speed) * wv.amp * env +
        Math.cos(x * wv.freq * 1.9 - t * wv.speed * 0.7) * (wv.amp * 0.35) * env;
      if (x === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.strokeStyle = wv.color;
    ctx.lineWidth = wv.width;
    ctx.stroke();
  }

  ctx.textAlign = "left";
  ctx.font = `500 12.5px ${FONT_MONO}`;
  ctx.fillStyle = "#8DA2C8";
  ctx.fillText("FLOW MUSIC · WEB AUDIO SYNTH · AMBIENT / LO-FI · 0 KB NETWORK", 46, h - 42);
}

export function renderModuleVisual(
  canvas: HTMLCanvasElement,
  kind: ModuleVisualKind,
  time = 0,
): void {
  if (canvas.width < 2 || canvas.height < 2) {
    canvas.width = 1200;
    canvas.height = 800;
  }
  const ctx = canvas.getContext("2d", { alpha: false });
  if (!ctx) return;

  const targetW = 1200;
  const targetH = 800;
  ctx.save();
  ctx.scale(canvas.width / targetW, canvas.height / targetH);

  switch (kind) {
    case "hibernation":
      drawHibernationVisual(ctx, targetW, targetH, time);
      break;
    case "job-objects":
      drawJobObjectsVisual(ctx, targetW, targetH, time);
      break;
    case "mcp-gateway":
      drawMcpGatewayVisual(ctx, targetW, targetH, time);
      break;
    case "velox-online":
      drawVeloxOnlineVisual(ctx, targetW, targetH, time);
      break;
    case "webgl-themes":
      drawWebglThemesVisual(ctx, targetW, targetH, time);
      break;
    case "flow-quotas":
      drawFlowQuotasVisual(ctx, targetW, targetH, time);
      break;
  }

  const vig = ctx.createRadialGradient(
    targetW * 0.5,
    targetH * 0.5,
    targetW * 0.28,
    targetW * 0.5,
    targetH * 0.5,
    targetW * 0.72,
  );
  vig.addColorStop(0, "rgba(0,0,0,0)");
  vig.addColorStop(1, "rgba(0,0,0,0.34)");
  ctx.fillStyle = vig;
  ctx.fillRect(0, 0, targetW, targetH);

  ctx.restore();
}
