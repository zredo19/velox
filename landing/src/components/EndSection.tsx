import { useEffect, useRef } from "react";
import { GITHUB_RELEASES_URL } from "../data/veloxContent";
import { scrollStore } from "../engine/scrollStore";

interface EndSectionProps {
  sectionRef: (el: HTMLElement | null) => void;
}

const MARQUEE_TOKENS = Array.from({ length: 8 }, () => "CONTINUE TO SCROLL");

export function EndSection({ sectionRef }: EndSectionProps) {
  const seg1Ref = useRef<HTMLSpanElement | null>(null);
  const seg2Ref = useRef<HTMLSpanElement | null>(null);
  const seg3Ref = useRef<HTMLSpanElement | null>(null);

  useEffect(() => {
    const apply = (p: number, reducedMotion: boolean) => {
      const s1 = reducedMotion ? 1 : Math.min(1, Math.max(0.18, p * 2.1));
      const s2 = reducedMotion ? 1 : Math.min(1, Math.max(0.08, (p - 0.16) * 2.1));
      const s3 = reducedMotion ? 1 : Math.min(1, Math.max(0.04, (p - 0.34) * 2.1));

      seg1Ref.current?.style.setProperty("--seg-scale", s1.toFixed(4));
      seg2Ref.current?.style.setProperty("--seg-scale", s2.toFixed(4));
      seg3Ref.current?.style.setProperty("--seg-scale", s3.toFixed(4));
    };

    const initial = scrollStore.getSnapshot();
    apply(initial.sections.end.stickyProgress, initial.reducedMotion);

    return scrollStore.subscribe((snap) => {
      apply(snap.sections.end.stickyProgress, snap.reducedMotion);
    });
  }, []);

  return (
    <section
      id="velox-end"
      ref={sectionRef}
      className="velox-end"
      aria-labelledby="velox-end-heading"
    >
      <div className="velox-end-sticky">
        <div className="velox-end-cross-row" aria-hidden="true">
          <span className="velox-cross" />
          <span className="velox-cross" />
          <span className="velox-cross" />
        </div>

        <div className="velox-end-center">
          <p className="velox-end-subtitle">
            <span>OPEN SOURCE · WINDOWS 10/11 · TAURI V2 + RUST</span>
          </p>

          <a
            href={GITHUB_RELEASES_URL}
            target="_blank"
            rel="noopener noreferrer"
            className="velox-end-cta"
          >
            <h2 id="velox-end-heading" className="velox-end-title">
              <span>Run your agents</span>
              <span>with Velox!</span>
            </h2>
            <span className="velox-end-underline" aria-hidden="true">
              <span ref={seg1Ref} className="velox-end-underline-seg" />
              <span ref={seg2Ref} className="velox-end-underline-seg" />
              <span ref={seg3Ref} className="velox-end-underline-seg" />
            </span>
          </a>
        </div>

        <div>
          <div className="velox-end-cross-row" style={{ marginBottom: 16 }} aria-hidden="true">
            <span className="velox-cross" />
            <span className="velox-cross" />
          </div>

          <div className="velox-end-marquee-wrap" aria-hidden="true">
            <div className="velox-end-marquee">
              <div className="velox-end-marquee-track">
                {MARQUEE_TOKENS.map((text, idx) => (
                  <span key={`a-${idx}`}>{text}</span>
                ))}
                {MARQUEE_TOKENS.map((text, idx) => (
                  <span key={`b-${idx}`}>{text}</span>
                ))}
              </div>
            </div>

            <span className="velox-double-chevron">
              <svg width="16" height="18" viewBox="0 0 16 18" fill="none">
                <path
                  d="M3.5 4.5L8 9l4.5-4.5M3.5 9.5L8 14l4.5-4.5"
                  stroke="currentColor"
                  strokeWidth="1.6"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
            </span>
          </div>
        </div>
      </div>
    </section>
  );
}
