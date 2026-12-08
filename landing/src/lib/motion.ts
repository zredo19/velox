/**
 * Motion policy for the portfolio.
 *
 * The scroll choreography IS the product here (as on lusion.co), so the OS-level
 * "reduce motion" flag is not honoured automatically: Windows raises it whenever
 * "Animation effects" is switched off, which many people do only for speed, and
 * it silently stripped every animation from the site.
 *
 * Visitors who need calmer motion opt out explicitly with `?motion=reduced`
 * (remembered in localStorage; `?motion=full` restores it). The inline script in
 * the root layout mirrors the choice onto <html data-motion="reduced"> before
 * first paint so CSS can react too.
 */
export const MOTION_KEY = "velox-landing-motion";

export function prefersReducedMotion(): boolean {
  if (typeof document === "undefined") return false;
  return document.documentElement.dataset.motion === "reduced";
}

/** Inline, render-blocking snippet for <head> (keep it dependency-free). */
export const motionInitSnippet = `
    var m = new URLSearchParams(location.search).get('motion');
    if (m === 'reduced' || m === 'full') localStorage.setItem('${MOTION_KEY}', m);
    if (localStorage.getItem('${MOTION_KEY}') === 'reduced') {
      document.documentElement.setAttribute('data-motion', 'reduced');
    }`;
