// Clicks that were on their way when something under the pointer changed.

/** Longer than the slowest double click Windows allows (900 ms). */
export const CLICK_GUARD_MS = 1000;

/**
 * For a moment, pointer clicks on elements matching `selector` do nothing: they have just appeared
 * where the user was already clicking. Keyboard clicks (detail 0) go through.
 */
export function ignoreClicksOn(selector: string, page: EventTarget = window): void {
  const onClick = (event: Event) => {
    if ((event as MouseEvent).detail === 0) return;
    if (!(event.target as Element | null)?.closest?.(selector)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
  };
  // Node only matches the listener to remove when `capture` is spelled out.
  page.addEventListener("click", onClick, { capture: true });
  setTimeout(() => page.removeEventListener("click", onClick, { capture: true }), CLICK_GUARD_MS);
}

/**
 * Spots a press on a card that may be the second half of a double click on whatever covered it: a
 * dialog, a menu or a toast that the first half closed.
 */
export function createCoveredPressGuard() {
  let lastCoveredPress = -Infinity;
  let blocked = false;
  return {
    press({ overCard, onCard, at }: { overCard: boolean; onCard: boolean; at: number }): void {
      if (onCard) blocked = at - lastCoveredPress < CLICK_GUARD_MS;
      else if (overCard) lastCoveredPress = at;
    },
    blocked: (): boolean => blocked,
  };
}
