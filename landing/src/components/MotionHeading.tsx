
import React, { useEffect, useRef, useState } from "react";

interface MotionHeadingProps {
  as?: "h1" | "h2";
  id?: string;
  lines: string[];
  className?: string;
  immediate?: boolean;
  /** "chars" reveals each glyph from its line mask (Lusion #home-featured-title). */
  split?: "words" | "chars";
}

/**
 * Lusion-grade masked line + tilted word-by-word kinetic entrance.
 * Words rotate smoothly from +5.5deg upward out of their clip mask with crisp stagger.
 */
export const MotionHeading: React.FC<MotionHeadingProps> = ({
  as = "h2",
  id,
  lines,
  className = "",
  immediate = false,
  split = "words",
}) => {
  const ref = useRef<HTMLHeadingElement | null>(null);
  const [entered, setEntered] = useState(immediate);

  useEffect(() => {
    if (immediate) {
      setEntered(true);
      return;
    }
    const el = ref.current;
    if (!el || typeof IntersectionObserver === "undefined") {
      setEntered(true);
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            setEntered(true);
            observer.disconnect();
            break;
          }
        }
      },
      { rootMargin: "0px 0px -6% 0px", threshold: 0.05 }
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [immediate]);

  const Tag = as;
  let wordCounter = 0;
  let charCounter = 0;

  return (
    <Tag
      ref={ref}
      id={id}
      data-reveal={entered ? "enter" : "waiting"}
      data-split={split}
      aria-label={split === "chars" ? lines.join(" ") : undefined}
      className={`heading-motion ${className}`.trim()}
    >
      {lines.map((line, lineIdx) => {
        const words = line.split(" ");
        return (
          <span
            key={`${lineIdx}-${line}`}
            className="motion-line"
            style={{ "--line-index": lineIdx } as React.CSSProperties}
          >
            <span className="motion-line-inner">
              {words.map((word, wIdx) => {
                const idx = wordCounter++;
                return (
                  <React.Fragment key={`${lineIdx}-${wIdx}-${word}`}>
                    <span
                      className="motion-word"
                      style={{ "--word-index": idx } as React.CSSProperties}
                      aria-hidden={split === "chars" ? true : undefined}
                    >
                      {split === "chars"
                        ? Array.from(word).map((ch, cIdx) => (
                            <span
                              key={`${cIdx}-${ch}`}
                              className="motion-char"
                              style={{ "--char-index": charCounter++ } as React.CSSProperties}
                            >
                              {ch}
                            </span>
                          ))
                        : word}
                    </span>
                    {wIdx < words.length - 1 ? " " : ""}
                  </React.Fragment>
                );
              })}
            </span>
            {lineIdx < lines.length - 1 ? " " : ""}
          </span>
        );
      })}
    </Tag>
  );
};
