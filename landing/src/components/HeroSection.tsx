import { useEffect, useRef, type CSSProperties, type KeyboardEvent } from "react";
import { webglRegistry } from "../engine/webgl/WebGLStage";

interface HeroSectionProps {
  sectionRef: (el: HTMLElement | null) => void;
  webglFallback: boolean;
  entered: boolean;
}

const HEADLINE_WORDS = [
  "Lightweight",
  "Rust",
  "desktop",
  "workspace",
  "built",
  "for",
  "parallel",
  "AI",
  "coding",
  "agents",
] as const;

export function HeroSection({ sectionRef, webglFallback, entered }: HeroSectionProps) {
  const visualRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const el = visualRef.current;
    webglRegistry.registerHeroAnchor(el);
    return () => {
      webglRegistry.registerHeroAnchor(null);
    };
  }, []);

  const handleHeroPulse = () => {
    webglRegistry.triggerHeroPulse();
  };

  const handleHeroKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      webglRegistry.triggerHeroPulse();
    }
  };

  return (
    <section
      id="velox-hero"
      ref={sectionRef}
      className={`velox-hero${entered ? " is-entered" : ""}`}
      aria-labelledby="velox-hero-title"
    >
      <div className="velox-grid velox-hero-top">
        <div className="velox-hero-heading-wrap">
          <h1 id="velox-hero-title" className="velox-hero-title">
            {HEADLINE_WORDS.map((word, index) => (
              <span key={`${word}-${index}`}>
                <span className="velox-word-mask">
                  <span
                    className="velox-word-inner"
                    style={{ "--word-delay": `${index * 40}ms` } as CSSProperties}
                  >
                    {word}
                  </span>
                </span>
                {index < HEADLINE_WORDS.length - 1 ? " " : ""}
              </span>
            ))}
          </h1>
        </div>
      </div>

      <div
        id="velox-hero-visual"
        ref={visualRef}
        role="button"
        tabIndex={0}
        aria-label="Interact with 3D Velox sculpture"
        className={`velox-hero-visual${webglFallback ? " is-fallback" : ""}`}
        onClick={handleHeroPulse}
        onKeyDown={handleHeroKeyDown}
      >
        {webglFallback && (
          <div className="velox-hero-fallback" aria-hidden="true">
            <svg
              className="velox-hero-fallback-svg"
              viewBox="0 0 960 540"
              fill="none"
              xmlns="http://www.w3.org/2000/svg"
            >
              <g opacity="0.22" stroke="#F0F1FA" strokeWidth="1">
                <line x1="80" y1="270" x2="880" y2="270" />
                <line x1="480" y1="50" x2="480" y2="490" />
                <rect x="240" y="110" width="480" height="320" rx="20" strokeDasharray="4 6" />
              </g>
              <g stroke="#F0F1FA" strokeWidth="18" strokeLinecap="round">
                <path d="M320 215H392M356 179V251" strokeOpacity="0.28" />
                <path d="M568 285H640M604 249V321" strokeOpacity="0.28" />
              </g>
              <g stroke="#1A2FFB" strokeWidth="22" strokeLinecap="round">
                <path d="M430 270H530M480 220V320" />
              </g>
              <g stroke="#D97757" strokeWidth="10" strokeLinecap="round" strokeOpacity="0.85">
                <path d="M236 332H276M256 312V352" />
              </g>
              <g stroke="#19C37D" strokeWidth="10" strokeLinecap="round" strokeOpacity="0.85">
                <path d="M684 190H724M704 170V210" />
              </g>
            </svg>
          </div>
        )}
      </div>

      <div className="velox-hero-bottom">
        <div className="velox-hero-crossbar">
          <span
            className="velox-cross velox-hero-cross"
            style={{ "--cross-delay": "200ms" } as CSSProperties}
            aria-hidden="true"
          />
          <span
            className="velox-cross velox-hero-cross velox-hero-cross--inner"
            style={{ "--cross-delay": "280ms" } as CSSProperties}
            aria-hidden="true"
          />
          <span className="velox-hero-scroll-cue">SCROLL TO EXPLORE</span>
          <span
            className="velox-cross velox-hero-cross velox-hero-cross--inner"
            style={{ "--cross-delay": "360ms" } as CSSProperties}
            aria-hidden="true"
          />
          <span
            className="velox-cross velox-hero-cross"
            style={{ "--cross-delay": "440ms" } as CSSProperties}
            aria-hidden="true"
          />
        </div>
      </div>
    </section>
  );
}
