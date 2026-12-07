import { useEffect, useRef, type CSSProperties } from "react";
import { VELOX_MODULES, type ModuleDetailSpec } from "../data/veloxContent";
import { scrollStore } from "../engine/scrollStore";
import { renderModuleVisual } from "../engine/webgl/VeloxDemoRenderer";
import { webglRegistry } from "../engine/webgl/WebGLStage";

interface ModulesSectionProps {
  sectionRef: (el: HTMLElement | null) => void;
  webglFallback: boolean;
  onSelectModule: (module: ModuleDetailSpec) => void;
}

interface ModuleCardItemProps {
  spec: ModuleDetailSpec;
  webglFallback: boolean;
  onSelect: (spec: ModuleDetailSpec) => void;
}

const MODULES_TITLE_WORDS = ["Core", "Systems"] as const;
const SCRAMBLE_GLYPHS = "0123456789ABCDEF/+-_#[]";

function ModuleCardItem({ spec, webglFallback, onSelect }: ModuleCardItemProps) {
  const cardRef = useRef<HTMLButtonElement | null>(null);
  const mediaRef = useRef<HTMLDivElement | null>(null);
  const tagsRef = useRef<HTMLSpanElement | null>(null);
  const fallbackCanvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const el = mediaRef.current;
    webglRegistry.registerModuleCard(spec, el);
    return () => {
      webglRegistry.registerModuleCard(spec, null);
    };
  }, [spec]);

  useEffect(() => {
    if (!webglFallback) return;
    const canvas = fallbackCanvasRef.current;
    if (!canvas) return;
    canvas.width = 1200;
    canvas.height = 780;
    renderModuleVisual(canvas, spec.visualKind, 0);
  }, [webglFallback, spec.visualKind]);

  // One-shot mono decode scramble when the card first enters viewport (skipped on reduced-motion)
  useEffect(() => {
    const cardEl = cardRef.current;
    const tagEl = tagsRef.current;
    if (!cardEl || !tagEl) return;

    const reducedMotion =
      typeof window !== "undefined" && typeof window.matchMedia === "function"
        ? window.matchMedia("(prefers-reduced-motion: reduce)").matches
        : false;
    if (reducedMotion || typeof IntersectionObserver === "undefined") {
      tagEl.textContent = spec.tags;
      return;
    }

    let rafId = 0;
    let triggered = false;
    const target = spec.tags;

    const runScramble = () => {
      const durationMs = 380;
      const start = performance.now();

      const step = (now: number) => {
        const t = Math.min(1, (now - start) / durationMs);
        if (t >= 1) {
          tagEl.textContent = target;
          return;
        }

        const lockedCount = Math.floor(t * target.length);
        let output = "";
        for (let i = 0; i < target.length; i++) {
          const ch = target[i];
          if (i < lockedCount || ch === " " || ch === "·" || ch === "/") {
            output += ch;
          } else {
            const idx = Math.floor((now * 0.09 + i * 7.3) % SCRAMBLE_GLYPHS.length);
            output += SCRAMBLE_GLYPHS[idx];
          }
        }
        tagEl.textContent = output;
        rafId = window.requestAnimationFrame(step);
      };

      rafId = window.requestAnimationFrame(step);
    };

    const observer = new IntersectionObserver(
      (entries) => {
        if (triggered) return;
        for (const entry of entries) {
          if (entry.isIntersecting) {
            triggered = true;
            observer.disconnect();
            runScramble();
            break;
          }
        }
      },
      { threshold: 0.22 },
    );

    observer.observe(cardEl);

    return () => {
      observer.disconnect();
      window.cancelAnimationFrame(rafId);
      tagEl.textContent = target;
    };
  }, [spec.tags]);

  const handleEnter = () => {
    webglRegistry.setModuleHover(spec.id);
    scrollStore.setAmbientOverride(spec.bgHex, true);
  };

  const handleLeave = () => {
    webglRegistry.setModuleHover(null);
    scrollStore.setAmbientOverride(null);
  };

  return (
    <button
      ref={cardRef}
      type="button"
      className="module-card"
      onClick={() => onSelect(spec)}
      onMouseEnter={handleEnter}
      onMouseLeave={handleLeave}
      onFocus={handleEnter}
      onBlur={handleLeave}
      aria-label={`Inspect technical specs for ${spec.title}`}
    >
      <div ref={mediaRef} className="module-card-media">
        {webglFallback && (
          <canvas
            ref={fallbackCanvasRef}
            className="module-card-fallback-canvas"
            aria-hidden="true"
          />
        )}
      </div>

      <div className="module-card-meta">
        <span ref={tagsRef} className="module-card-tags" aria-label={spec.tags}>
          {spec.tags}
        </span>
        <span className="module-card-shortcut">{spec.shortcut}</span>
      </div>

      <div className="module-card-title-row">
        <svg className="module-card-arrow" viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <path
            d="M4 12h16M13.5 5.5L20 12l-6.5 6.5"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
        <h3 className="module-card-title">{spec.title}</h3>
      </div>
    </button>
  );
}

export function ModulesSection({
  sectionRef,
  webglFallback,
  onSelectModule,
}: ModulesSectionProps) {
  const titleRef = useRef<HTMLHeadingElement | null>(null);

  useEffect(() => {
    const applyReveal = (enterProgress: number, reducedMotion: boolean) => {
      const heading = titleRef.current;
      if (!heading) return;
      if (reducedMotion || enterProgress > 0.05) {
        heading.classList.add("is-revealed");
      }
    };

    const initial = scrollStore.getSnapshot();
    applyReveal(initial.sections.modules.enterProgress, initial.reducedMotion);

    const unsubscribe = scrollStore.subscribe((snap) => {
      applyReveal(snap.sections.modules.enterProgress, snap.reducedMotion);
    });

    return () => {
      unsubscribe();
      webglRegistry.setModuleHover(null);
      scrollStore.setAmbientOverride(null);
    };
  }, []);

  return (
    <section
      id="velox-modules"
      ref={sectionRef}
      className="velox-modules"
      aria-labelledby="velox-modules-heading"
    >
      <div className="velox-grid velox-modules-head">
        <h2 id="velox-modules-heading" ref={titleRef} className="velox-modules-title">
          {MODULES_TITLE_WORDS.map((word, index) => (
            <span key={word}>
              <span className="velox-scroll-word-mask">
                <span
                  className="velox-scroll-word-inner"
                  style={{ "--word-delay": `${index * 85}ms` } as CSSProperties}
                >
                  {word}
                </span>
              </span>
              {index < MODULES_TITLE_WORDS.length - 1 ? " " : ""}
            </span>
          ))}
        </h2>
        <p className="velox-modules-disclaimer">
          SIX PRODUCTION RUST + REACT SUBSYSTEMS VERIFIED DIRECTLY IN ZREDO19/VELOX. CLICK ANY
          MODULE TO INSPECT KERNEL FLAGS, SHORTCUTS, AND SOURCE PATHS.
        </p>
      </div>

      <div className="velox-modules-grid">
        {VELOX_MODULES.map((spec) => (
          <ModuleCardItem
            key={spec.id}
            spec={spec}
            webglFallback={webglFallback}
            onSelect={onSelectModule}
          />
        ))}
      </div>
    </section>
  );
}
