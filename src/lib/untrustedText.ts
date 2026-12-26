/**
 * Invisible or direction-changing characters: they can hide text from the person who reviews a
 * prompt while the agent still reads it. Written as escapes on purpose. Keep in step with
 * `src-tauri/src/domain/text.rs`.
 */
export const INVISIBLE =
  /[\u00ad\u061c\u180e\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff\u{e0000}-\u{e007f}]/gu;
