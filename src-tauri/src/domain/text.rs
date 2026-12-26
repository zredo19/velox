//! Cleaning of text written by other people before an agent reads it.

/// Invisible or direction-changing characters: they can hide text from the person who reviews a
/// prompt while the agent still reads it. Keep in step with `src/lib/untrustedText.ts`.
pub fn is_invisible(c: char) -> bool {
    matches!(c,
        '\u{ad}' | '\u{61c}' | '\u{180e}' | '\u{200b}'..='\u{200f}' | '\u{202a}'..='\u{202e}'
        | '\u{2060}'..='\u{206f}' | '\u{feff}' | '\u{e0000}'..='\u{e007f}')
}
