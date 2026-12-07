import { useEffect, useState, type CSSProperties } from "react";
import { VeloxLogo } from "./VeloxMarks";

const DIGITS = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9] as const;

interface PreloaderProps {
  onComplete?: () => void;
}

export function Preloader({ onComplete }: PreloaderProps) {
  const [reducedMotion] = useState(() =>
    typeof window !== "undefined" && typeof window.matchMedia === "function"
      ? window.matchMedia("(prefers-reduced-motion: reduce)").matches
      : false,
  );
  const [value, setValue] = useState(0);
  const [morphed, setMorphed] = useState(false);
  const [exiting, setExiting] = useState(false);
  const [dismissed, setDismissed] = useState(reducedMotion);

  useEffect(() => {
    if (reducedMotion) {
      onComplete?.();
      return;
    }

    let rafId = 0;
    let exitTimer = 0;
    let doneTimer = 0;
    const countDurationMs = 620;
    const start = performance.now();

    const tick = (now: number) => {
      const t = Math.min(1, (now - start) / countDurationMs);
      // Fast start, crisp finish at 100
      const eased = 1 - Math.pow(1 - t, 3);
      const nextVal = Math.round(eased * 100);
      setValue(nextVal);

      if (t < 1) {
        rafId = window.requestAnimationFrame(tick);
      } else {
        setMorphed(true);
        exitTimer = window.setTimeout(() => {
          setExiting(true);
          onComplete?.();
          doneTimer = window.setTimeout(() => {
            setDismissed(true);
          }, 460);
        }, 260);
      }
    };

    rafId = window.requestAnimationFrame(tick);

    return () => {
      window.cancelAnimationFrame(rafId);
      window.clearTimeout(exitTimer);
      window.clearTimeout(doneTimer);
    };
  }, [onComplete, reducedMotion]);

  if (dismissed) {
    return null;
  }

  const padded = String(value).padStart(3, "0");
  const hundreds = Number(padded[0]);
  const tens = Number(padded[1]);
  const ones = Number(padded[2]);

  return (
    <div
      className={`velox-preloader${morphed ? " is-morphed" : ""}${exiting ? " is-exiting" : ""}`}
      role="status"
      aria-label={`Loading Velox ${value}%`}
      aria-live="polite"
    >
      <div className="velox-preloader-center">
        <div className="velox-preloader-stage">
          <div
            className="velox-preloader-bar"
            style={{ "--load-progress": value / 100 } as CSSProperties}
          >
            <div className="velox-preloader-bar-fill" />
          </div>
          <div className="velox-preloader-emblem">
            <VeloxLogo className="velox-preloader-emblem-svg" />
          </div>
        </div>
        <span className="velox-preloader-label">VELOX · RUST ADE</span>
      </div>

      <div className="velox-preloader-odometer" aria-hidden="true">
        {[hundreds, tens, ones].map((digit, colIdx) => (
          <span key={colIdx} className="velox-odometer-col">
            <span
              className="velox-odometer-track"
              style={{ transform: `translateY(${-digit * 10}%)` }}
            >
              {DIGITS.map((d) => (
                <span key={d} className="velox-odometer-digit">
                  {d}
                </span>
              ))}
            </span>
          </span>
        ))}
      </div>

      <span className="velox-preloader-meta" aria-hidden="true">
        CONPTY · JOB OBJECTS · MCP
      </span>
    </div>
  );
}
