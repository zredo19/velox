
import { useEffect, useState } from "react";
import { prefersReducedMotion } from "@/lib/motion";

/** React flavour of the site's motion policy (see lib/motion). */
export function useReducedMotionPref(): boolean {
  const [reduced, setReduced] = useState(false);
  useEffect(() => setReduced(prefersReducedMotion()), []);
  return reduced;
}
