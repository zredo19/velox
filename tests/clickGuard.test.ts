import { test } from "node:test";
import assert from "node:assert/strict";
import { CLICK_GUARD_MS, createCardPressGuard, ignoreClicksOn } from "../src/lib/clickGuard.ts";

/** Stands for the window, with the element under the pointer matching `selector`. */
function pageWith(selector: string) {
  const page = Object.assign(new EventTarget(), {
    closest: (asked: string) => (asked === selector ? page : null),
  });
  return page;
}

function click(page: EventTarget, detail = 1, whileHeld = () => {}): boolean {
  let reached = false;
  const onClick = () => (reached = true);
  page.addEventListener("click", onClick);
  if (detail > 0) page.dispatchEvent(new Event("pointerdown"));
  whileHeld();
  page.dispatchEvent(Object.defineProperty(new Event("click"), "detail", { value: detail }));
  page.removeEventListener("click", onClick);
  return reached;
}

test("clicks on what has just appeared are ignored for a moment", () => {
  const page = pageWith(".request");
  let time = 0;
  ignoreClicksOn(".request", page, () => time);
  assert.equal(click(page), false);
  assert.equal(click(page), false, "the second half of a double click too");
  time = CLICK_GUARD_MS;
  assert.equal(click(page), true);
});

test("a button pressed in time but released late is ignored too", () => {
  const page = pageWith(".request");
  let time = 0;
  ignoreClicksOn(".request", page, () => time);
  time = CLICK_GUARD_MS - 100;
  assert.equal(click(page, 1, () => (time = CLICK_GUARD_MS + 10)), false);
  assert.equal(click(page), true);
});

test("the rest of the window keeps answering meanwhile", () => {
  const page = pageWith(".dialog");
  ignoreClicksOn(".request", page, () => 0);
  assert.equal(click(page), true);
});

test("a button pressed with the keyboard is never ignored", () => {
  const page = pageWith(".request");
  ignoreClicksOn(".request", page, () => 0);
  assert.equal(click(page, 0), true);
});

test("a press on the card right after one on what covered it does not count", () => {
  const guard = createCardPressGuard();
  guard.press({ overCard: true, onCard: false, at: 1_000 });
  guard.press({ overCard: true, onCard: true, at: 1_900 });
  // Judged when pressed: holding the button does not let it through.
  assert.equal(guard.blocked(), true);
  guard.press({ overCard: true, onCard: true, at: 1_000 + CLICK_GUARD_MS });
  assert.equal(guard.blocked(), false);
});

test("buttons that have just appeared wait for a new press", () => {
  const guard = createCardPressGuard();
  guard.hold(1_000);
  assert.equal(guard.blocked(), true, "a press already under way");
  guard.press({ overCard: true, onCard: true, at: 1_400 });
  assert.equal(guard.blocked(), true, "the second half of a double click");
  guard.press({ overCard: true, onCard: true, at: 1_000 + CLICK_GUARD_MS });
  assert.equal(guard.blocked(), false);
});

test("a press elsewhere, or an earlier one on the card, does not hold the card", () => {
  const guard = createCardPressGuard();
  assert.equal(guard.blocked(), false);
  guard.press({ overCard: false, onCard: false, at: 1_000 });
  guard.press({ overCard: true, onCard: true, at: 1_100 });
  assert.equal(guard.blocked(), false);
  guard.press({ overCard: true, onCard: true, at: 1_200 });
  assert.equal(guard.blocked(), false);
});
