import type { AnchorHTMLAttributes, Ref } from "react";

/** Drop-in replacement for next/link in the Vite build: a plain anchor. */
export default function Link({
  ref,
  ...props
}: AnchorHTMLAttributes<HTMLAnchorElement> & { href: string; ref?: Ref<HTMLAnchorElement> }) {
  return <a ref={ref} {...props} />;
}
