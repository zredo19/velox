/**
 * Dictation in terminal tabs through Windows' own voice typing (Win+H). Velox only opens it:
 * Windows listens and types into the focused terminal. No audio or text goes through Velox's
 * servers or any agent's speech service, and Velox never presses Enter for the user.
 */
import { invoke } from "@tauri-apps/api/core";

/** Opens (or closes, if already open) Windows voice typing for the focused field. */
export function openVoiceTyping(): Promise<void> {
  return invoke<void>("open_voice_typing");
}

/** `keyCode` Chromium reports for key events that an input method already consumed. */
const IME_KEY_CODE = 229;
const DELETE_CHAR = "\x7f";

/** Inserted text never carries a line break, so it can never submit a prompt or a command. */
export function toSingleLine(text: string): string {
  return text.replace(/[\r\n]+/g, " ");
}

/**
 * Makes text that Windows inserts without real key presses (voice typing, emoji panel) reach the
 * terminal exactly once. `root` must be an ancestor of xterm's hidden textarea.
 *
 * xterm 5.5 guesses who should send such text from the key events around it: it drops the text if
 * a key looks held down (the Win of Win+H, or an IME "229" key), and sends it twice if a 229 key
 * went down and up just before. Here those 229 keys are kept from xterm and the resulting edits are
 * sent from the `input` event itself. Typed characters and compositions stay with xterm.
 */
export function attachInsertedTextGuard(
  root: EventTarget,
  send: (data: string) => void,
): () => void {
  let composing = false;
  /** xterm is about to read the field after a composition and will include any text added to it. */
  let compositionPending = 0;
  /** The `input` event that follows a `keypress` in the same task is a typed character. */
  let typed = false;

  const onKeyDown = (event: Event) => {
    typed = false;
    const ev = event as KeyboardEvent;
    if (ev.keyCode === IME_KEY_CODE && !composing && !ev.isComposing) ev.stopPropagation();
  };
  const onKeyPress = () => {
    typed = true;
    setTimeout(() => {
      typed = false;
    }, 0);
  };
  const onCompositionStart = () => {
    composing = true;
  };
  const onCompositionEnd = () => {
    composing = false;
    compositionPending += 1;
    setTimeout(() => {
      compositionPending -= 1;
    }, 0);
  };
  const onInput = (event: Event) => {
    const ev = event as InputEvent;
    if (composing || ev.isComposing || typed) return;
    if (ev.inputType === "insertText" && ev.data) {
      ev.stopPropagation();
      if (compositionPending === 0) send(toSingleLine(ev.data));
    } else if (ev.inputType === "deleteContentBackward") {
      send(DELETE_CHAR);
    }
  };

  const listeners: [string, (event: Event) => void][] = [
    ["keydown", onKeyDown],
    ["keypress", onKeyPress],
    ["compositionstart", onCompositionStart],
    ["compositionend", onCompositionEnd],
    ["input", onInput],
  ];
  for (const [type, listener] of listeners) root.addEventListener(type, listener, { capture: true });
  return () => {
    for (const [type, listener] of listeners) root.removeEventListener(type, listener, { capture: true });
  };
}
