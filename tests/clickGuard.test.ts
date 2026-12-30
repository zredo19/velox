import { test } from "node:test";
import assert from "node:assert/strict";
import { CLICK_GUARD_MS, createCoveredPressGuard, ignoreClicksOn } from "../src/lib/clickGuard.ts";

/** Stands for the window, with the element under the pointer matching `selector`. */
function pageWith(selector: string) {
  const page = Object.assign(new EventTarget(), {
    closest: (asked: string) => (asked === selector ? page : null),
  });
  return page;
}

function click(page: EventTarget, detail = 1): boolean {
  let reached = false;
  const onClick = () => (reached = true);
  page.addEventListener("click", onClick);
  page.dispatchEvent(Object.defineProperty(new Event("click"), "detail", { value: detail }));
  page.removeEventListener("click", onClick);
  return reached;
}

test("clicks on what has just appeared are ignored for a moment", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const page = pageWith(".request");
  ignoreClicksOn(".request", page);
  assert.equal(click(page), false);
  assert.equal(click(page), false, "the second half of a double click too");
  t.mock.timers.tick(CLICK_GUARD_MS);
  assert.equal(click(page), true);
});

test("the rest of the window keeps answering meanwhile", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const page = pageWith(".dialog");
  ignoreClicksOn(".request", page);
  assert.equal(click(page), true);
});

test("a button pressed with the keyboard is never ignored", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const page = pageWith(".request");
  ignoreClicksOn(".request", page);
  assert.equal(click(page, 0), true);
});

test("a press on the card right after one on what covered it does not count", () => {
  const guard = createCoveredPressGuard();
  guard.press({ overCard: true, onCard: false, at: 1_000 });
  guard.press({ overCard: true, onCard: true, at: 1_900 });
  // Judged when pressed: holding the button does not let it through.
  assert.equal(guard.blocked(), true);
  guard.press({ overCard: true, onCard: true, at: 1_000 + CLICK_GUARD_MS });
  assert.equal(guard.blocked(), false);
});

test("a press elsewhere, or an earlier one on the card, does not hold the card", () => {
  const guard = createCoveredPressGuard();
  assert.equal(guard.blocked(), false);
  guard.press({ overCard: false, onCard: false, at: 1_000 });
  guard.press({ overCard: true, onCard: true, at: 1_100 });
  assert.equal(guard.blocked(), false);
  guard.press({ overCard: true, onCard: true, at: 1_200 });
  assert.equal(guard.blocked(), false);
});
