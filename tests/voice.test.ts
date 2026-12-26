import assert from "node:assert/strict";
import test from "node:test";
import { isVeloxGlobalShortcut, isVoiceTypingShortcut } from "../src/lib/shortcuts.ts";
import { attachInsertedTextGuard, toSingleLine } from "../src/lib/voice.ts";

const PHRASE = "mañana revisé el código, ¿sí? ";
const nextTask = () => new Promise((resolve) => setTimeout(resolve, 2));

function setup() {
  const root = new EventTarget();
  const sent: string[] = [];
  const detach = attachInsertedTextGuard(root, (data) => sent.push(data));
  /** Fires an event and tells whether xterm (further down the tree) would still see it. */
  const fire = (type: string, props: Record<string, unknown> = {}) => {
    let stopped = false;
    const event = Object.assign(new Event(type, { bubbles: true }), props, {
      stopPropagation: () => {
        stopped = true;
      },
    });
    root.dispatchEvent(event);
    return !stopped;
  };
  const insert = (data: string) => fire("input", { inputType: "insertText", data });
  return { sent, fire, insert, detach };
}

const key = (k: string, mods: Partial<KeyboardEvent> = {}) =>
  ({ key: k, ctrlKey: false, shiftKey: false, altKey: false, metaKey: false, ...mods }) as KeyboardEvent;

test("inserted text is sent once with accents intact and hidden from xterm", () => {
  const { sent, insert } = setup();
  assert.equal(insert(PHRASE), false);
  assert.equal(insert(PHRASE), false);
  assert.deepEqual(sent, [PHRASE, PHRASE]);
});

test("a key that looks held down does not swallow the text", () => {
  const { sent, fire, insert } = setup();
  assert.equal(fire("keydown", { keyCode: 91 }), true);
  insert(PHRASE);
  assert.deepEqual(sent, [PHRASE]);
});

test("IME keys around the text neither drop nor repeat it", async () => {
  const { sent, fire, insert } = setup();
  assert.equal(fire("keydown", { keyCode: 229 }), false, "xterm must not diff the field");
  await nextTask();
  insert("uno ");
  fire("keyup", { keyCode: 229 });
  fire("keydown", { keyCode: 229 });
  fire("keyup", { keyCode: 229 });
  insert("dos ");
  assert.deepEqual(sent, ["uno ", "dos "]);
});

test("compositions stay with xterm, including text added right after them", async () => {
  const { sent, fire, insert } = setup();
  fire("compositionstart");
  assert.equal(fire("keydown", { keyCode: 229, isComposing: true }), true);
  assert.equal(fire("input", { inputType: "insertCompositionText", data: "mañ" }), true);
  fire("compositionend");
  assert.equal(insert("."), false, "xterm reads it from the field, not from the event");
  assert.deepEqual(sent, []);
  await nextTask();
  insert(PHRASE);
  assert.deepEqual(sent, [PHRASE]);
});

test("typed characters stay with xterm", async () => {
  const { sent, fire, insert } = setup();
  fire("keydown", { keyCode: 65 });
  fire("keypress");
  assert.equal(insert("A"), true);
  assert.deepEqual(sent, []);
  await nextTask();
  insert("ñ");
  assert.deepEqual(sent, ["ñ"]);
});

test("a correction by voice deletes one character per edit", () => {
  const { sent, fire } = setup();
  fire("keydown", { keyCode: 229 });
  fire("input", { inputType: "deleteContentBackward", data: null });
  assert.deepEqual(sent, ["\x7f"]);
});

test("inserted text can never submit", () => {
  const { sent, insert } = setup();
  insert("borra todo\r\nya\n");
  assert.deepEqual(sent, ["borra todo ya "]);
  assert.doesNotMatch(toSingleLine("a\rb\nc"), /[\r\n]/);
});

test("detach stops the guard", () => {
  const { sent, insert, detach } = setup();
  detach();
  assert.equal(insert("x"), true);
  assert.deepEqual(sent, []);
});

test("Ctrl+Shift+U opens dictation and never reaches the terminal program", () => {
  const combo = key("U", { ctrlKey: true, shiftKey: true });
  assert.equal(isVoiceTypingShortcut(combo), true);
  assert.equal(isVeloxGlobalShortcut(combo), true);
  // Plain Ctrl+U (delete line), AltGr combinations and Space stay with the terminal.
  assert.equal(isVoiceTypingShortcut(key("u", { ctrlKey: true })), false);
  assert.equal(isVeloxGlobalShortcut(key("u", { ctrlKey: true })), false);
  assert.equal(isVoiceTypingShortcut(key("U", { ctrlKey: true, shiftKey: true, altKey: true })), false);
  assert.equal(isVeloxGlobalShortcut(key(" ")), false);
});
