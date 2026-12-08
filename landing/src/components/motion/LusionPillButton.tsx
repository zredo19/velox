
import React from "react";
import Link from "@/lib/link";
import { ArrowRight } from "lucide-react";
import { MagneticButton } from "@/components/motion/MagneticButton";

interface LusionPillButtonProps {
  label: string;
  href?: string;
  external?: boolean;
  onClick?: () => void;
  variant?: "light" | "dark" | "glass";
  className?: string;
  ariaLabel?: string;
}

/**
 * Signature kinetic pill button inspired by lusion.co's expanding-dot CTA,
 * tuned to the Santiago Sunset Crimson palette.
 */
export const LusionPillButton: React.FC<LusionPillButtonProps> = ({
  label,
  href,
  external = false,
  onClick,
  variant = "light",
  className = "",
  ariaLabel,
}) => {
  const inner = (
    <>
      <span className="lusion-pill-dot" aria-hidden="true" />
      <span className="lusion-pill-text">{label}</span>
      <span className="lusion-pill-arrow" aria-hidden="true">
        <ArrowRight className="h-4 w-4 stroke-[2]" />
      </span>
    </>
  );

  const classes = `lusion-pill lusion-pill--${variant} ${className}`.trim();

  if (href) {
    if (external || href.startsWith("http") || href.startsWith("mailto:") || href.endsWith(".pdf")) {
      return (
        <MagneticButton>
          <a
            href={href}
            target={href.startsWith("mailto:") ? undefined : "_blank"}
            rel={href.startsWith("mailto:") ? undefined : "noreferrer"}
            className={classes}
            aria-label={ariaLabel}
          >
            {inner}
          </a>
        </MagneticButton>
      );
    }

    if (href.startsWith("#")) {
      return (
        <MagneticButton>
          <a href={href} className={classes} aria-label={ariaLabel}>
            {inner}
          </a>
        </MagneticButton>
      );
    }

    return (
      <MagneticButton>
        <Link href={href} className={classes} aria-label={ariaLabel}>
          {inner}
        </Link>
      </MagneticButton>
    );
  }

  return (
    <MagneticButton>
      <button
        type="button"
        onClick={onClick}
        className={classes}
        aria-label={ariaLabel}
      >
        {inner}
      </button>
    </MagneticButton>
  );
};
