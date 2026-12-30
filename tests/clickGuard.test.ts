import { test } from "node:test";
import assert from "node:assert/strict";
import { CLICK_GUARD_MS, createDialogPressGuard, ignoreClicksIn } from "../src/lib/clickGuard.ts";

const RECT = { left: 100, top: 100, right: 200, bottom: 200 };

function click(target: EventTarget, clientX: number, clientY: number): boolean {
  let reached = false;
  const onClick = () => (reached = true);
  target.addEventListener("click", onClick);
  target.dispatchEvent(Object.assign(new Event("click"), { clientX, clientY }));
  target.removeEventListener("click", onClick);
  return reached;
}

test("a click meant for the card does not reach what took its place", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const page = new EventTarget();
  ignoreClicksIn(RECT, page);
  assert.equal(click(page, 150, 150), false);
  assert.equal(click(page, 150, 150), false, "the second half of a double click is ignored too");
  assert.equal(click(page, 50, 150), true, "the rest of the window keeps working");
  t.mock.timers.tick(CLICK_GUARD_MS);
  assert.equal(click(page, 150, 150), true);
});

test("a button pressed with the keyboard is never ignored", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const page = new EventTarget();
  ignoreClicksIn(RECT, page);
  // Browsers send keyboard clicks at 0,0 or at the middle of the button, always with detail 0.
  let reached = false;
  page.addEventListener("click", () => (reached = true));
  page.dispatchEvent(
    Object.defineProperty(Object.assign(new Event("click"), { clientX: 150, clientY: 150 }), "detail", {
      value: 0,
    }),
  );
  assert.equal(reached, true);
});

test("the click that follows one on a dialog does not count for the card", () => {
  const guard = createDialogPressGuard();
  assert.equal(guard.blocks(1_000), false);
  guard.press({ dialogOpen: true, onCard: false, at: 1_000 });
  assert.equal(guard.blocks(1_200), true);
  assert.equal(guard.blocks(1_000 + CLICK_GUARD_MS), false);
});

test("presses without a dialog, or on the card itself, do not hold the card", () => {
  const guard = createDialogPressGuard();
  guard.press({ dialogOpen: false, onCard: false, at: 1_000 });
  guard.press({ dialogOpen: true, onCard: true, at: 1_000 });
  assert.equal(guard.blocks(1_100), false);
});
