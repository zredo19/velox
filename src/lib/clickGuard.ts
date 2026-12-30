// Clicks that were on their way when something under the pointer changed.

/** Longer than the slowest double click Windows allows (900 ms). */
export const CLICK_GUARD_MS = 1000;

/**
 * For a moment, pointer clicks on elements matching `selector` do nothing: they have just appeared
 * where the user was already clicking. What counts is when the button was pressed, not released.
 * Keyboard clicks (detail 0) go through.
 */
export function ignoreClicksOn(
  selector: string,
  page: EventTarget = window,
  from = performance.now(),
): void {
  const until = from + CLICK_GUARD_MS;
  // Spelled out: Node only matches the listener to remove this way.
  const capture = { capture: true };
  const onPress = (event: Event) => {
    // The time of the press itself: a busy window can handle it much later.
    if (event.timeStamp < until) return;
    page.removeEventListener("pointerdown", onPress, capture);
    page.removeEventListener("click", onClick, capture);
  };
  const onClick = (event: Event) => {
    if ((event as MouseEvent).detail === 0) return;
    if (!(event.target as Element | null)?.closest?.(selector)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
  };
  page.addEventListener("pointerdown", onPress, capture);
  page.addEventListener("click", onClick, capture);
}

/**
 * Spots a press on a card that was not meant for it: its buttons have just appeared, or it may be
 * the second half of a double click on what covered it (a dialog, a menu or a toast).
 */
export function createCardPressGuard() {
  let heldAt = -Infinity;
  let blocked = false;
  return {
    /** The card's buttons have just appeared or changed. */
    hold(at: number): void {
      heldAt = at;
      // A press already under way was not meant for them either.
      blocked = true;
    },
    press({ overCard, onCard, at }: { overCard: boolean; onCard: boolean; at: number }): void {
      if (onCard) blocked = at - heldAt < CLICK_GUARD_MS;
      else if (overCard) heldAt = Math.max(heldAt, at);
    },
    blocked: (): boolean => blocked,
  };
}
