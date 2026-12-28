import { memo, useId } from "react";
import { ANTIGRAVITY_PATH, ANTIGRAVITY_RAMPS } from "../../themes/agy/logo";
import { OPENAI_BLOSSOM_PATH } from "../../themes/codex/logo";
import { OPENCODE_INNER_BLOCK_PATH, OPENCODE_OUTER_PATH } from "../../themes/opencode/logo";
import type { AgentKind } from "../../types/ipc";

/* Official Claude mark. */
const CLAUDE_PATH =
  "M4.709 15.955l4.72-2.647.08-.23-.08-.128H9.2l-.79-.048-2.698-.073-2.339-.097-2.266-.122-.571-.121L0 11.784l.055-.352.48-.321.686.06 1.52.103 2.278.158 1.652.097 2.449.255h.389l.055-.157-.134-.098-.103-.097-2.358-1.596-2.552-1.688-1.336-.972-.724-.491-.364-.462-.158-1.008.656-.722.881.06.225.061.893.686 1.908 1.476 2.491 1.833.365.304.145-.103.019-.073-.164-.274-1.355-2.446-1.446-2.49-.644-1.032-.17-.619a2.97 2.97 0 01-.104-.729L6.283.134 6.696 0l.996.134.42.364.62 1.414 1.002 2.229 1.555 3.03.456.898.243.832.091.255h.158V9.01l.128-1.706.237-2.095.23-2.695.08-.76.376-.91.747-.492.584.28.48.685-.067.444-.286 1.851-.559 2.903-.364 1.942h.212l.243-.242.985-1.306 1.652-2.064.73-.82.85-.904.547-.431h1.033l.76 1.129-.34 1.166-1.064 1.347-.881 1.142-1.264 1.7-.79 1.36.073.11.188-.02 2.856-.606 1.543-.28 1.841-.315.833.388.091.395-.328.807-1.969.486-2.309.462-3.439.813-.042.03.049.061 1.549.146.662.036h1.622l3.02.225.79.522.474.638-.079.485-1.215.62-1.64-.389-3.829-.91-1.312-.329h-.182v.11l1.093 1.068 2.006 1.81 2.509 2.33.127.578-.322.455-.34-.049-2.205-1.657-.851-.747-1.926-1.62h-.128v.17l.444.649 2.345 3.521.122 1.08-.17.353-.608.213-.668-.122-1.374-1.925-1.415-2.167-1.143-1.943-.14.08-.674 7.254-.316.37-.729.28-.607-.461-.322-.747.322-1.476.389-1.924.315-1.53.286-1.9.17-.632-.012-.042-.14.018-1.434 1.967-2.18 2.945-1.726 1.845-.414.164-.717-.37.067-.662.401-.589 2.388-3.036 1.44-1.882.93-1.086-.006-.158h-.055L4.132 18.56l-1.13.146-.487-.456.061-.746.231-.243 1.908-1.312-.006.006z";

const BLOCKED_COLOR = "#FF3B3B";

/* A soft halo behind active agent marks so they read crisply against dark surfaces. */
const GLOW = {
  claude: "rgba(240, 143, 105, 0.45)",
  agy: "rgba(120, 170, 255, 0.40)",
  codex: "rgba(25, 195, 125, 0.42)",
  opencode: "rgba(244, 242, 240, 0.25)",
} as const;

const ACTIVE_COLORS: Record<AgentKind, string> = {
  claude: "var(--velox-agent-claude)",
  agy: "var(--velox-agent-agy)",
  codex: "var(--velox-agent-codex)",
  opencode: "var(--velox-agent-opencode)",
  shell: "var(--velox-agent-shell)",
};

const makeRampStops = (colors: readonly string[]) =>
  colors.map((color, i) => (
    <stop key={color} offset={i / (colors.length - 1)} stopColor={color} />
  ));

const ANTIGRAVITY_LEFT_STOPS = makeRampStops(ANTIGRAVITY_RAMPS.left);
const ANTIGRAVITY_RIGHT_STOPS = makeRampStops(ANTIGRAVITY_RAMPS.right);
const ANTIGRAVITY_MASK_STOPS = (
  <>
    <stop offset="0.36" stopColor="#000" />
    <stop offset="0.64" stopColor="#fff" />
  </>
);

/** The Antigravity arch painted like its CLI does: two vertical ramps blended left to right. */
function AntigravityMark({ className, active, blocked }: MarkProps) {
  // Ids are per instance: a gradient defined inside a hidden icon would not paint others.
  const id = useId().replace(/[^a-zA-Z0-9]/g, "");
  const asleepClass = !active && !blocked ? " velox-agent-asleep velox-agent-asleep-agy" : "";

  return (
    <svg
      viewBox="0 0 24 24"
      className={`${className}${asleepClass}`}
      aria-hidden="true"
      style={
        blocked
          ? undefined
          : active
            ? { filter: `brightness(1.18) saturate(1.12) drop-shadow(0 0 3px ${GLOW.agy})` }
            : undefined
      }
    >
      {blocked ? (
        <path d={ANTIGRAVITY_PATH} fill={BLOCKED_COLOR} />
      ) : (
        <>
          <defs>
            <linearGradient id={`${id}l`} x1="0" y1="0" x2="0" y2="1">
              {ANTIGRAVITY_LEFT_STOPS}
            </linearGradient>
            <linearGradient id={`${id}r`} x1="0" y1="0" x2="0" y2="1">
              {ANTIGRAVITY_RIGHT_STOPS}
            </linearGradient>
            <linearGradient id={`${id}f`} x1="0" y1="0" x2="1" y2="0">
              {ANTIGRAVITY_MASK_STOPS}
            </linearGradient>
            <mask id={`${id}m`}>
              <rect width="24" height="24" fill={`url(#${id}f)`} />
            </mask>
          </defs>
          <path d={ANTIGRAVITY_PATH} fill={`url(#${id}l)`} />
          <path d={ANTIGRAVITY_PATH} fill={`url(#${id}r)`} mask={`url(#${id}m)`} />
        </>
      )}
    </svg>
  );
}

interface MarkProps {
  className: string;
  active: boolean;
  blocked: boolean;
}

export const AgentIcon = memo(function AgentIcon({
  kind,
  className = "w-4 h-4",
  active = true,
  blocked = false,
}: {
  kind: AgentKind;
  className?: string;
  active?: boolean;
  /** The agent is waiting for an answer: painted red. */
  blocked?: boolean;
}) {
  const isAsleep = !active && !blocked;
  const color = blocked ? BLOCKED_COLOR : ACTIVE_COLORS[kind];
  const asleepClass = isAsleep ? " velox-agent-asleep" : "";

  switch (kind) {
    case "claude":
      return (
        <svg
          viewBox="0 0 24 24"
          className={`${className}${asleepClass}`}
          aria-hidden="true"
          style={active && !blocked ? { filter: `drop-shadow(0 0 3px ${GLOW.claude})` } : undefined}
        >
          <path d={CLAUDE_PATH} fill={color} fillRule="evenodd" />
        </svg>
      );

    case "agy":
      return <AntigravityMark className={className} active={active} blocked={blocked} />;

    case "codex":
      return (
        <svg
          viewBox="0 0 24 24"
          className={`${className}${asleepClass}`}
          aria-hidden="true"
          style={active && !blocked ? { filter: `drop-shadow(0 0 3px ${GLOW.codex})` } : undefined}
        >
          <path d={OPENAI_BLOSSOM_PATH} fill={color} />
        </svg>
      );

    case "opencode":
      return (
        <svg
          viewBox="0 0 24 24"
          className={`${className}${asleepClass}`}
          aria-hidden="true"
          style={
            active && !blocked ? { filter: `drop-shadow(0 0 3px ${GLOW.opencode})` } : undefined
          }
        >
          {/* Inner lower counter block characteristic of the official OpenCode mark */}
          <path
            d={OPENCODE_INNER_BLOCK_PATH}
            fill={blocked ? BLOCKED_COLOR : active ? "var(--velox-agent-opencode-inner)" : "var(--velox-agent-opencode-muted)"}
            fillOpacity={blocked ? 0.35 : 0.85}
          />
          <path d={OPENCODE_OUTER_PATH} fill={color} fillRule="evenodd" />
        </svg>
      );

    case "shell":
      return (
        <svg
          viewBox="0 0 24 24"
          fill="none"
          className={`${className}${asleepClass}`}
          aria-hidden="true"
        >
          <path
            d="M5 7.5L10.5 12 5 16.5"
            stroke={color}
            strokeWidth="2.2"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <path
            d="M12.5 17H19"
            stroke={color}
            strokeWidth="2.2"
            strokeLinecap="round"
          />
        </svg>
      );
  }
});

/**
 * Velox mark inside the app: the fox of the app icon (design/icon/11j-chico.svg) without its
 * tile, in one flat color. White on dark themes, the theme's ink on light ones (`.velox-logo`).
 * Eyes and nose are holes, so it sits on any surface.
 */
export const VeloxLogo = memo(function VeloxLogo({ className = "w-4 h-4" }: { className?: string }) {
  return (
    <svg viewBox="16 20 480 480" fill="currentColor" aria-hidden="true" className={`velox-logo ${className}`}>
      <path
        fillRule="evenodd"
        d="M256 312C274 301 294 268 310 238C345 171 396 96 464 30C486 108 490 200 468 266C445 334 356 408 298 464C284 479 270 488 256 488C242 488 228 479 214 464C156 408 67 334 44 266C22 200 26 108 48 30C116 96 167 171 202 238C218 268 238 301 256 312ZM298 358C308 312 352 284 398 292C398 338 348 376 298 358ZM214 358C204 312 160 284 114 292C114 338 164 376 214 358ZM222 424C235.6 414 276.4 414 290 424C289 450 273 464 256 464C239 464 223 450 222 424Z"
      />
    </svg>
  );
});
