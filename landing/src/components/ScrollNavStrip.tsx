import { useEffect, useRef } from "react";
import { GITHUB_REPO_URL } from "../data/veloxContent";
import { scrollStore } from "../engine/scrollStore";

interface ScrollNavStripProps {
  sectionRef: (el: HTMLElement | null) => void;
}

export function ScrollNavStrip({ sectionRef }: ScrollNavStripProps) {
  const fillRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const apply = (progress: number) => {
      if (!fillRef.current) return;
      const clamped = Math.max(0.08, Math.min(1, progress));
      fillRef.current.style.transform = `scaleX(${clamped.toFixed(4)})`;
    };

    const initial = scrollStore.getSnapshot().sections.scrollNav.enterProgress;
    apply(initial);

    return scrollStore.subscribe((snap) => {
      apply(snap.sections.scrollNav.enterProgress);
    });
  }, []);

  return (
    <section
      id="velox-scroll-nav"
      ref={sectionRef}
      className="velox-scroll-nav"
      aria-label="Repository navigation"
    >
      <div className="velox-scroll-nav-inner">
        <div className="velox-scroll-nav-left">
          <span className="velox-scroll-nav-kicker">NEXT DESTINATION · GITHUB</span>
          <h2 className="velox-scroll-nav-heading">Keep Scrolling to Open Repository</h2>
          <div className="velox-scroll-nav-bar-track" aria-hidden="true">
            <div ref={fillRef} className="velox-scroll-nav-bar-fill" />
          </div>
        </div>

        <a
          href={GITHUB_REPO_URL}
          target="_blank"
          rel="noopener noreferrer"
          className="velox-pill velox-scroll-nav-cta"
        >
          <span className="velox-pill-indicator" aria-hidden="true">
            <span className="velox-pill-dot" />
            <svg className="velox-pill-arrow" viewBox="0 0 16 16" fill="none">
              <path
                d="M3 8h10M9.5 4.2L13.3 8l-3.8 3.8"
                stroke="currentColor"
                strokeWidth="1.7"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          </span>
          <span className="velox-roll-text">
            <span className="velox-roll-inner">
              <span>Open zredo19/velox</span>
              <span className="velox-roll-clone" aria-hidden="true">
                Open zredo19/velox
              </span>
            </span>
          </span>
        </a>
      </div>
    </section>
  );
}
