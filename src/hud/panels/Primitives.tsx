/**
 * Shared chrome primitives for HUD panels: panel headers, corner brackets,
 * rolling tabular counters (driven by the shared rAF loop), and vector sparklines.
 */
import { useEffect, useRef } from "react";
import { subscribeFrame } from "../shell/frameLoop";
import { rollingStep } from "./format";

export function Brackets() {
  return (
    <span className="hud-brackets" aria-hidden="true">
      <i />
      <i />
      <i />
      <i />
    </span>
  );
}

export function PanelTitle({
  title,
  meta,
  children,
}: {
  title: string;
  meta?: string;
  children?: React.ReactNode;
}) {
  return (
    <div className="hud-panel-title">
      <span className="hud-panel-pip" aria-hidden="true" />
      <span className="hud-panel-name">{title}</span>
      <span className="hud-panel-rule" aria-hidden="true" />
      {children}
      {meta && <span className="hud-panel-meta">{meta}</span>}
    </div>
  );
}

/**
 * Smoothly rolls a numeric readout toward `value` on the shared frame loop by
 * writing directly to the DOM node, avoiding React re-renders between updates.
 */
export function RollingNumber({
  value,
  format,
  className,
  rate = 13,
}: {
  value: number | null;
  format: (n: number | null) => string;
  className?: string;
  rate?: number;
}) {
  const ref = useRef<HTMLSpanElement | null>(null);
  const currentRef = useRef<number | null>(value);
  const targetRef = useRef<number | null>(value);
  const formatRef = useRef(format);
  formatRef.current = format;
  targetRef.current = value;

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (value === null) {
      currentRef.current = null;
      el.textContent = formatRef.current(null);
    } else if (currentRef.current === null) {
      currentRef.current = value;
      el.textContent = formatRef.current(value);
    }
  }, [value]);

  useEffect(() => {
    return subscribeFrame((_now, dt) => {
      const el = ref.current;
      const target = targetRef.current;
      if (!el || target === null) return;
      const curr = currentRef.current;
      if (curr === null) {
        currentRef.current = target;
        el.textContent = formatRef.current(target);
        return;
      }
      if (curr === target) return;
      const next = rollingStep(curr, target, dt, rate);
      currentRef.current = next;
      const formatted = formatRef.current(next);
      if (el.textContent !== formatted) el.textContent = formatted;
    });
  }, [rate]);

  return (
    <span ref={ref} className={className}>
      {format(value)}
    </span>
  );
}

export function Sparkline({
  values,
  width = 64,
  height = 16,
  className,
  dotEnd = false,
}: {
  values: readonly number[];
  width?: number;
  height?: number;
  className?: string;
  dotEnd?: boolean;
}) {
  if (values.length < 2) {
    return <svg className={className} width={width} height={height} aria-hidden="true" />;
  }
  const pad = 1.5;
  const innerW = width - pad * 2;
  const innerH = height - pad * 2;
  const step = innerW / (values.length - 1);
  let line = "";
  let lastX = pad;
  let lastY = height - pad;
  for (let i = 0; i < values.length; i++) {
    const v = Math.max(0, Math.min(1, values[i] ?? 0));
    const x = pad + i * step;
    const y = pad + (1 - v) * innerH;
    lastX = x;
    lastY = y;
    line += i === 0 ? `${x.toFixed(1)},${y.toFixed(1)}` : ` ${x.toFixed(1)},${y.toFixed(1)}`;
  }
  const area = `${pad},${(height - pad).toFixed(1)} ${line} ${(pad + innerW).toFixed(1)},${(height - pad).toFixed(1)}`;
  return (
    <svg
      className={className}
      width={width}
      height={height}
      viewBox={`0 0 ${width} ${height}`}
      preserveAspectRatio="none"
      aria-hidden="true"
    >
      <polygon points={area} className="hud-spark-area" />
      <polyline points={line} className="hud-spark-line" fill="none" />
      {dotEnd && <circle cx={lastX.toFixed(1)} cy={lastY.toFixed(1)} r="1.6" className="hud-spark-dot" />}
    </svg>
  );
}
