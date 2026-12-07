import { useEffect, useRef, useState, type CSSProperties } from "react";
import { VELOX_SHORTCUTS } from "../data/veloxContent";
import { scrollStore } from "../engine/scrollStore";
import { webglRegistry } from "../engine/webgl/WebGLStage";
import { VeloxThemeSandbox } from "./VeloxThemeSandbox";

interface ReelSectionProps {
  sectionRef: (el: HTMLElement | null) => void;
  webglFallback: boolean;
}

const REEL_LINE_1 = ["Zero", "Bloat,"] as const;
const REEL_LINE_2 = ["Full", "Velocity"] as const;
const STAGE_CROSS_INDICES = [0, 1, 2, 3, 4] as const;

function clamp01(value: number): number {
  return value < 0 ? 0 : value > 1 ? 1 : value;
}

export function ReelSection({ sectionRef, webglFallback }: ReelSectionProps) {
  const titleRef = useRef<HTMLHeadingElement | null>(null);
  const thumbRef = useRef<HTMLDivElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const overlayRef = useRef<HTMLDivElement | null>(null);
  const liveWordRef = useRef<HTMLSpanElement | null>(null);
  const demoWordRef = useRef<HTMLSpanElement | null>(null);
  const playPillRef = useRef<HTMLSpanElement | null>(null);
  const topCrossRefs = useRef<(HTMLSpanElement | null)[]>([]);
  const bottomCrossRefs = useRef<(HTMLSpanElement | null)[]>([]);
  const closeModalBtnRef = useRef<HTMLButtonElement | null>(null);
  const triggerBtnRef = useRef<HTMLButtonElement | null>(null);
  const [previewOpen, setPreviewOpen] = useState(false);

  // Register both thumb anchor (desktop only) and full stage anchor
  useEffect(() => {
    const stageEl = stageRef.current;
    webglRegistry.registerReelAnchor(stageEl);

    const syncThumb = () => {
      const isMobile = window.innerWidth <= 768;
      webglRegistry.registerReelThumbAnchor(isMobile ? null : thumbRef.current);
    };

    syncThumb();
    window.addEventListener("resize", syncThumb, { passive: true });

    return () => {
      window.removeEventListener("resize", syncThumb);
      webglRegistry.setReelHover(false);
      webglRegistry.registerReelThumbAnchor(null);
      webglRegistry.registerReelAnchor(null);
    };
  }, []);

  // Scroll-driven word reveal for "Zero Bloat, / Full Velocity" (direct DOM ref, zero re-renders)
  useEffect(() => {
    const applyReveal = (enterProgress: number, reducedMotion: boolean) => {
      const heading = titleRef.current;
      if (!heading) return;
      if (reducedMotion || enterProgress > 0.05) {
        heading.classList.add("is-revealed");
      }
    };

    const initial = scrollStore.getSnapshot();
    applyReveal(initial.sections.reel.enterProgress, initial.reducedMotion);

    return scrollStore.subscribe((snap) => {
      applyReveal(snap.sections.reel.enterProgress, snap.reducedMotion);
    });
  }, []);

  // Morph-driven crosses + LIVE () DEMO overlay synchronized with WebGL thumb -> stage morph
  useEffect(() => {
    let lastRatio = 0;

    const applyMorph = (rawRatio: number) => {
      lastRatio = rawRatio;
      const isCompact = typeof window !== "undefined" && window.innerWidth <= 768;
      const reduced = scrollStore.getSnapshot().reducedMotion;
      const ratio = webglFallback || reduced || isCompact ? 1 : clamp01(rawRatio);

      // Animate top & bottom 5-cross bars cleanly as stage locks into place (0.78 -> 1.0)
      STAGE_CROSS_INDICES.forEach((idx) => {
        const staggerStart = 0.76 + idx * 0.032;
        const local = clamp01((ratio - staggerStart) / 0.14);
        const eased = 1 - Math.pow(1 - local, 3);
        const transform = `scale(${eased.toFixed(4)}) rotate(${(eased * 180).toFixed(1)}deg)`;
        const opacity = eased.toFixed(3);

        const topCross = topCrossRefs.current[idx];
        if (topCross) {
          topCross.style.transform = transform;
          topCross.style.opacity = opacity;
        }
        const bottomCross = bottomCrossRefs.current[idx];
        if (bottomCross) {
          bottomCross.style.transform = transform;
          bottomCross.style.opacity = opacity;
        }
      });

      // Animate LIVE () DEMO centered trigger (visible & clickable once ratio > 0.72)
      const overlayT = clamp01((ratio - 0.72) / 0.24);
      const overlayEased = 1 - Math.pow(1 - overlayT, 3);
      const interactive = ratio > 0.72;

      const overlay = overlayRef.current;
      if (overlay) {
        overlay.style.opacity = overlayEased.toFixed(3);
        overlay.style.pointerEvents = interactive ? "auto" : "none";
      }

      const trigger = triggerBtnRef.current;
      if (trigger) {
        trigger.tabIndex = interactive ? 0 : -1;
      }

      if (liveWordRef.current) {
        const shift = (1 - overlayEased) * -22;
        liveWordRef.current.style.transform = `translate3d(${shift.toFixed(1)}px, 0, 0)`;
      }
      if (demoWordRef.current) {
        const shift = (1 - overlayEased) * 22;
        demoWordRef.current.style.transform = `translate3d(${shift.toFixed(1)}px, 0, 0)`;
      }
      if (playPillRef.current) {
        const scale = 0.82 + overlayEased * 0.18;
        playPillRef.current.style.transform = `scale(${scale.toFixed(4)})`;
      }
    };

    applyMorph(0);
    const unsubscribe = webglRegistry.subscribeReelMorph(applyMorph);
    const onResize = () => applyMorph(lastRatio);
    window.addEventListener("resize", onResize, { passive: true });

    return () => {
      unsubscribe();
      window.removeEventListener("resize", onResize);
    };
  }, [webglFallback]);

  useEffect(() => {
    if (!previewOpen) return;

    scrollStore.setPaused(true);
    closeModalBtnRef.current?.focus();

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        setPreviewOpen(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);

    return () => {
      window.removeEventListener("keydown", onKeyDown);
      scrollStore.setPaused(false);
      triggerBtnRef.current?.focus();
    };
  }, [previewOpen]);

  return (
    <section
      id="velox-reel"
      ref={sectionRef}
      className="velox-reel"
      aria-labelledby="velox-reel-heading"
    >
      {/* Block 1: Monumental 10vw heading */}
      <div className="velox-grid velox-reel-title-grid">
        <h2 id="velox-reel-heading" ref={titleRef} className="velox-reel-title">
          <span className="velox-reel-line velox-reel-line--indented">
            {REEL_LINE_1.map((word, index) => (
              <span key={word}>
                <span className="velox-scroll-word-mask">
                  <span
                    className="velox-scroll-word-inner"
                    style={{ "--word-delay": `${index * 70}ms` } as CSSProperties}
                  >
                    {word}
                  </span>
                </span>
                {index < REEL_LINE_1.length - 1 ? " " : ""}
              </span>
            ))}
          </span>
          <span className="velox-reel-line">
            {REEL_LINE_2.map((word, index) => (
              <span key={word}>
                <span className="velox-scroll-word-mask">
                  <span
                    className="velox-scroll-word-inner"
                    style={{ "--word-delay": `${(index + REEL_LINE_1.length) * 70}ms` } as CSSProperties}
                  >
                    {word}
                  </span>
                </span>
                {index < REEL_LINE_2.length - 1 ? " " : ""}
              </span>
            ))}
          </span>
        </h2>
      </div>

      {/* Block 2: 12-col split — left thumb morph origin, right editorial copy & elevated white CTA */}
      <div className="velox-grid velox-reel-split">
        <div
          id="velox-reel-thumb"
          ref={thumbRef}
          className={`velox-reel-thumb${webglFallback ? " is-fallback" : ""}`}
          aria-hidden="true"
        >
          {webglFallback && (
            <div className="velox-reel-thumb-fallback">
              <span className="velox-reel-thumb-badge">CONPTY · 42 MB</span>
              <span className="velox-reel-thumb-line">❯ velox list --all</span>
              <span className="velox-reel-thumb-line is-dim">2 awake · 3 sleeping at 0 MB</span>
            </div>
          )}
        </div>

        <div className="velox-reel-copy-col">
          <p className="velox-reel-copy">
            Velox replaces heavy Electron agent terminals with a native Rust and Tauri v2 runtime.
            Launch every CLI profile in one click, cap scrollback to a 2 MB ring buffer, and keep
            sleeping tabs and MCP backends at 0 MB until you touch them.
          </p>

          <button
            type="button"
            className="velox-pill velox-pill--mono velox-pill--elevated"
            onClick={() => scrollStore.scrollTo("#velox-portal")}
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
                <span>ARCHITECTURE</span>
                <span className="velox-roll-clone" aria-hidden="true">
                  ARCHITECTURE
                </span>
              </span>
            </span>
          </button>
        </div>
      </div>

      {/* Block 3: Full-width morph destination with top/bottom 5-cross bars & LIVE () DEMO trigger */}
      <div id="velox-reel-stage-wrap" className="velox-reel-stage-wrap">
        <div className="velox-reel-crossbar velox-reel-crossbar--top" aria-hidden="true">
          {STAGE_CROSS_INDICES.map((idx) => (
            <span
              key={`top-${idx}`}
              ref={(el) => {
                topCrossRefs.current[idx] = el;
              }}
              className="velox-cross velox-reel-stage-cross"
            />
          ))}
        </div>

        <div
          id="velox-reel-stage"
          ref={stageRef}
          className="velox-reel-stage"
          onMouseEnter={() => webglRegistry.setReelHover(true)}
          onMouseLeave={() => webglRegistry.setReelHover(false)}
        >
          {webglFallback && (
            <div className="velox-reel-fallback" aria-hidden="true">
              <svg
                className="velox-reel-fallback-ribbon"
                viewBox="0 0 1200 675"
                fill="none"
                preserveAspectRatio="none"
              >
                <path
                  d="M-60 490C180 440 310 170 590 250C860 326 980 140 1260 110"
                  stroke="#1A2FFB"
                  strokeWidth="56"
                  strokeLinecap="round"
                  strokeOpacity="0.88"
                />
              </svg>

              <div className="velox-reel-fallback-window">
                <div className="velox-reel-fallback-bar">
                  <div className="velox-reel-fallback-dots">
                    <span />
                    <span />
                    <span />
                  </div>
                  <span>Velox · 42 MB · MCP 127.0.0.1:43111</span>
                </div>
                <div className="velox-reel-fallback-body">
                  <div className="velox-reel-fallback-side">
                    <div className="velox-reel-fallback-row is-active">
                      <span>Claude Core</span>
                      <span>19 MB</span>
                    </div>
                    <div className="velox-reel-fallback-row">
                      <span>AGY Stage</span>
                      <span>14 MB</span>
                    </div>
                    <div className="velox-reel-fallback-row">
                      <span>Codex Tests</span>
                      <span>0 MB</span>
                    </div>
                    <div className="velox-reel-fallback-row">
                      <span>OpenCode</span>
                      <span>0 MB</span>
                    </div>
                  </div>
                  <div className="velox-reel-fallback-term">
                    <div style={{ color: "#7AA8FF" }}>❯ velox list</div>
                    <div>187ad0c5 claude   Velox Core   working     19 MB</div>
                    <div>2a6f437d agy      WebGL Stage  streaming   14 MB</div>
                    <div style={{ color: "#7D8BA5" }}>
                      9c4e120a codex    Cargo Tests  hibernated   0 MB
                    </div>
                    <div style={{ color: "#19C37D" }}>
                      ✓ Windows Job Object isolation active · 0 orphan processes
                    </div>
                  </div>
                </div>
              </div>
            </div>
          )}

          <div ref={overlayRef} className="velox-reel-live-overlay">
            <button
              ref={triggerBtnRef}
              type="button"
              className="velox-reel-demo-trigger"
              onClick={() => setPreviewOpen(true)}
              aria-label="Open interactive Velox Live Demo workspace"
            >
              <span ref={liveWordRef} className="velox-reel-demo-word">
                LIVE
              </span>

              <span ref={playPillRef} className="velox-reel-play-pill" aria-hidden="true">
                <svg
                  className="velox-reel-play-icon"
                  width="22"
                  height="22"
                  viewBox="0 0 24 24"
                  fill="none"
                >
                  <path d="M8 5.5L19 12L8 18.5V5.5Z" fill="currentColor" />
                </svg>
              </span>

              <span ref={demoWordRef} className="velox-reel-demo-word">
                DEMO
              </span>
            </button>
          </div>
        </div>

        <div className="velox-reel-crossbar velox-reel-crossbar--bottom" aria-hidden="true">
          {STAGE_CROSS_INDICES.map((idx) => (
            <span
              key={`bottom-${idx}`}
              ref={(el) => {
                bottomCrossRefs.current[idx] = el;
              }}
              className="velox-cross velox-reel-stage-cross"
            />
          ))}
        </div>
      </div>

      {previewOpen && (
        <div
          className="velox-modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-labelledby="velox-live-preview-title"
          onClick={(event) => {
            if (event.target === event.currentTarget) {
              setPreviewOpen(false);
            }
          }}
        >
          <div className="velox-modal-panel velox-modal-panel--wide">
            <div className="velox-modal-head">
              <div>
                <div className="velox-modal-tags">
                  <span>INTERACTIVE WORKSPACE PREVIEW · REGISTRY.TS PALETTES</span>
                </div>
                <h3 id="velox-live-preview-title" className="velox-modal-title">
                  Live Velox Workspace Sandbox
                </h3>
              </div>
              <button
                ref={closeModalBtnRef}
                type="button"
                className="velox-modal-close"
                onClick={() => setPreviewOpen(false)}
                aria-label="Close live UI preview"
              >
                Close
              </button>
            </div>

            <VeloxThemeSandbox compact />

            <div className="velox-modal-specs">
              {VELOX_SHORTCUTS.slice(0, 4).map((item) => (
                <div key={item.keys} className="velox-modal-spec">
                  <span className="velox-modal-spec-label">{item.keys}</span>
                  <span className="velox-modal-spec-value">{item.action}</span>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
