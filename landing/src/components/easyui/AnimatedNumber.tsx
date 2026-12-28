
import React, { useEffect, useRef } from "react";
import {
  motion,
  useInView,
  useSpring,
  useTransform,
} from "framer-motion";
import { cn } from "@/lib/utils";
import { useReducedMotionPref } from "@/lib/use-motion-pref";

export interface AnimatedNumberProps {
  value: number;
  decimals?: number;
  prefix?: string;
  suffix?: string;
  useGrouping?: boolean;
  groupSeparator?: string;
  decimalSeparator?: string;
  className?: string;
  accentSuffix?: boolean;
}

const DigitColumn: React.FC<{ digit: string; active: boolean }> = ({
  digit,
  active,
}) => {
  const reducedMotion = useReducedMotionPref();
  const isNumber = !Number.isNaN(parseInt(digit, 10));
  const target = isNumber ? parseInt(digit, 10) : 0;

  const spring = useSpring(reducedMotion ? target : 0, {
    stiffness: 155,
    damping: 22,
    mass: 0.7,
  });

  const y = useTransform(spring, (current: number) => `-${current * 10}%`);

  useEffect(() => {
    if (active || reducedMotion) {
      spring.set(target);
    }
  }, [active, reducedMotion, spring, target]);

  if (!isNumber) {
    return <span className="inline-block">{digit}</span>;
  }

  return (
    <span className="relative inline-block h-[1.08em] w-[0.58em] overflow-hidden text-center leading-[1.08em]">
      <motion.span style={{ y }} className="flex flex-col select-none">
        {[0, 1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => (
          <span
            key={n}
            data-ch={n}
            className="flex h-[1.08em] items-center justify-center"
          />
        ))}
      </motion.span>
    </span>
  );
};

export const AnimatedNumber: React.FC<AnimatedNumberProps> = ({
  value,
  decimals = 0,
  prefix = "",
  suffix = "",
  useGrouping = true,
  groupSeparator = ".",
  decimalSeparator = ",",
  className,
  accentSuffix = false,
}) => {
  const ref = useRef<HTMLSpanElement>(null);
  const inView = useInView(ref, { once: true, margin: "-20px" });

  const fixed = Math.abs(value).toFixed(decimals);
  const [intPart, decPart] = fixed.split(".");
  const groupedInt = useGrouping
    ? intPart.replace(/\B(?=(\d{3})+(?!\d))/g, groupSeparator)
    : intPart;
  const formatted =
    decPart !== undefined
      ? `${groupedInt}${decimalSeparator}${decPart}`
      : groupedInt;

  return (
    <span
      ref={ref}
      className={cn(
        "inline-flex items-baseline tabular-nums text-[var(--ink)] select-none",
        className
      )}
    >
      <span className="sr-only">{`${prefix}${formatted}${suffix}`}</span>
      {prefix && <span className="mr-0.5">{prefix}</span>}
      <span className="inline-flex items-baseline overflow-hidden">
        {formatted.split("").map((char, idx) => (
          <DigitColumn
            key={`${idx}-${/\d/.test(char) ? "d" : char}`}
            digit={char}
            active={inView}
          />
        ))}
      </span>
      {suffix && (
        <span
          className={cn(
            accentSuffix ? "text-[var(--accent)]" : "text-[var(--ink)]",
            suffix.startsWith(" ") ? "ml-1.5" : "ml-0.5"
          )}
        >
          {suffix.trim()}
        </span>
      )}
    </span>
  );
};
