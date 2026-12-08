
import React, { useEffect, useRef, useState } from "react";

interface RevealTextProps {
  as?: "p" | "span" | "div";
  text: string;
  className?: string;
  id?: string;
  /** ms between consecutive words */
  stagger?: number;
  delay?: number;
}

/**
 * Lusion `#home-reel-desc` style copy: every word rises out of its own clip mask
 * with a short stagger the first time the block scrolls into view.
 */
export const RevealText: React.FC<RevealTextProps> = ({
  as = "p",
  text,
  className = "",
  id,
  stagger = 14,
  delay = 0,
}) => {
  const ref = useRef<HTMLElement | null>(null);
  const [entered, setEntered] = useState(false);

  useEffect(() => {
    const el = ref.current;
    if (!el || typeof IntersectionObserver === "undefined") {
      setEntered(true);
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setEntered(true);
          observer.disconnect();
        }
      },
      { rootMargin: "0px 0px -8% 0px", threshold: 0.01 }
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const Tag = as as React.ElementType;
  const words = text.split(/\s+/).filter(Boolean);

  return (
    <Tag
      ref={ref}
      id={id}
      className={`reveal-text ${className}`.trim()}
      data-reveal={entered ? "enter" : "waiting"}
      aria-label={text}
    >
      {words.map((word, i) => (
        <React.Fragment key={`${i}-${word}`}>
          <span className="rw" aria-hidden="true">
            <span
              className="rw-i"
              style={{ transitionDelay: `${delay + i * stagger}ms` } as React.CSSProperties}
            >
              {word}
            </span>
          </span>
          {i < words.length - 1 ? " " : null}
        </React.Fragment>
      ))}
    </Tag>
  );
};
