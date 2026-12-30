// Clicks that were on their way when something under the pointer changed.

/** Longer than the slowest double click Windows allows (900 ms). */
export const CLICK_GUARD_MS = 1000;

type Area = Pick<DOMRect, "left" | "top" | "right" | "bottom">;

/** For a moment, no pointer click inside `area` reaches the page. Keyboard clicks (detail 0) do. */
export function ignoreClicksIn(area: Area, page: EventTarget = window): void {
  const onClick = (event: Event) => {
    const { clientX: x, clientY: y, detail } = event as MouseEvent;
    if (detail === 0 || x < area.left || x > area.right || y < area.top || y > area.bottom) return;
    event.preventDefault();
    event.stopImmediatePropagation();
  };
  page.addEventListener("click", onClick, { capture: true });
  setTimeout(() => page.removeEventListener("click", onClick, { capture: true }), CLICK_GUARD_MS);
}

/** Tells whether a click may be the second half of a double click that closed a dialog. */
export function createDialogPressGuard() {
  let lastDialogPress = -Infinity;
  return {
    press({ dialogOpen, onCard, at }: { dialogOpen: boolean; onCard: boolean; at: number }): void {
      if (dialogOpen && !onCard) lastDialogPress = at;
    },
    blocks(at: number): boolean {
      return at - lastDialogPress < CLICK_GUARD_MS;
    },
  };
}
