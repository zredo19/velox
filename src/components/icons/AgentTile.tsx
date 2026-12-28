import { memo } from "react";
import type { AgentKind } from "../../types/ipc";

/**
 * The agents in the language of the Velox fox: a flat white head on a coloured tile, with the
 * eyes cut in the tile's darkest shade. Each head keeps the outline of its agent's own mark.
 * Colours live in `src/index.css` (`.velox-tile`): colour means awake, a grey tile is asleep.
 */

function Head({ kind }: { kind: AgentKind }) {
  switch (kind) {
    case "claude":
      return (
        <>
          <path
            fill="currentColor"
            d="M256 190C306 190 350 202 384 226C418 204 432 160 420 96C474 124 504 188 490 250C482 286 462 312 438 326C438 372 414 404 378 424L378 452C378 470 364 482 348 482C332 482 318 470 318 452L318 444C278 450 234 450 194 444L194 452C194 470 180 482 164 482C148 482 134 470 134 452L134 424C98 404 74 372 74 326C50 312 30 286 22 250C8 188 38 124 92 96C80 160 94 204 128 226C162 202 206 190 256 190Z"
          />
          <g className="velox-crew-eyes" fill="var(--tile-eye)">
            <ellipse cx="176" cy="312" rx="28" ry="40" />
            <ellipse cx="336" cy="312" rx="28" ry="40" />
          </g>
        </>
      );
    case "agy":
      return (
        <>
          <path
            fill="currentColor"
            d="M256 34C350 34 380 122 402 218C420 300 448 372 488 432C506 462 474 492 442 474C386 440 344 384 256 384C168 384 126 440 70 474C38 492 6 462 24 432C64 372 92 300 110 218C132 122 162 34 256 34Z"
          />
          <g className="velox-crew-eyes" fill="var(--tile-eye)">
            <path d="M282 258C290 210 326 184 366 190C368 238 330 276 282 258Z" />
            <path d="M230 258C222 210 186 184 146 190C144 238 182 276 230 258Z" />
          </g>
        </>
      );
    case "codex":
      return (
        <>
          <g fill="currentColor">
            <circle cx="256" cy="132" r="104" />
            <circle cx="363" cy="194" r="104" />
            <circle cx="363" cy="318" r="104" />
            <circle cx="256" cy="380" r="104" />
            <circle cx="149" cy="318" r="104" />
            <circle cx="149" cy="194" r="104" />
          </g>
          <g className="velox-crew-eyes" fill="var(--tile-eye)">
            <ellipse cx="186" cy="244" rx="28" ry="40" />
            <ellipse cx="326" cy="244" rx="28" ry="40" />
          </g>
          <path fill="var(--tile-eye)" d="M212 326C234 340 278 340 300 326C298 358 278 374 256 374C234 374 214 358 212 326Z" />
        </>
      );
    case "opencode":
      return (
        <>
          <rect x="66" y="42" width="380" height="428" rx="96" fill="currentColor" />
          <rect x="138" y="124" width="236" height="176" rx="44" fill="var(--tile-eye)" />
          <g className="velox-crew-eyes" fill="currentColor">
            <rect x="182" y="172" width="44" height="80" rx="22" />
            <rect x="286" y="172" width="44" height="80" rx="22" />
          </g>
        </>
      );
    case "shell":
      return (
        <path
          d="M118 146L228 256L118 366M276 376H396"
          fill="none"
          stroke="currentColor"
          strokeWidth="58"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      );
  }
}

export const AgentTile = memo(function AgentTile({
  kind,
  className = "w-7 h-7",
  active = true,
  blocked = false,
}: {
  kind: AgentKind;
  /** Sets the tile's size; the head and the corners follow it. */
  className?: string;
  active?: boolean;
  /** The agent is waiting for an answer: painted red. */
  blocked?: boolean;
}) {
  return (
    <span
      aria-hidden="true"
      data-kind={kind}
      data-state={blocked ? "blocked" : active ? "awake" : "asleep"}
      className={`velox-tile ${className}`}
    >
      <svg viewBox="0 0 512 512">
        <Head kind={kind} />
      </svg>
    </span>
  );
});
