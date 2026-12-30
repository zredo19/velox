//! Tells whether the user is in the middle of writing in a terminal, from the keys they send.
//! Velox must not type a message there: its Enter would submit the user's half-written text.

use std::time::{Duration, Instant};

/// After any key, even one that leaves no text.
const RECENT_KEY_HOLD: Duration = Duration::from_secs(15);
/// After a key that may have emptied the prompt (delete word, Esc): the text left is a guess.
const UNSURE_HOLD: Duration = Duration::from_secs(60);
/// Text left in the prompt without touching it.
const DRAFT_HOLD: Duration = Duration::from_secs(10 * 60);
/// Shorter text may be the answer to a menu, which takes no Enter.
const MIN_DRAFT_CHARS: usize = 3;
/// Agents show a long paste as one block, and one Backspace deletes all of it.
const LONG_PASTE_CHARS: usize = 200;

const PASTE_START: &str = "\x1b[200~";
const PASTE_END: &str = "\x1b[201~";

#[derive(Debug, Default)]
pub struct Draft {
    chars: usize,
    unsure: bool,
    has_paste_block: bool,
    in_paste: bool,
    paste_chars: usize,
    after_backslash: bool,
    last_key: Option<Instant>,
}

impl Draft {
    /// `data` is what the terminal sends for the user: keys, pastes, and also its own reports
    /// (focus, mouse, cursor position), which are not typing.
    pub fn on_input(&mut self, data: &str, now: Instant) {
        let mut rest = data;
        while let Some(c) = rest.chars().next() {
            if let Some(after) = rest.strip_prefix(PASTE_START) {
                self.in_paste = true;
                self.paste_chars = 0;
                rest = after;
                continue;
            }
            if let Some(after) = rest.strip_prefix(PASTE_END) {
                self.in_paste = false;
                rest = after;
                continue;
            }
            if self.in_paste {
                self.last_key = Some(now);
                self.chars += 1;
                self.paste_chars += 1;
                self.has_paste_block |=
                    matches!(c, '\r' | '\n') || self.paste_chars >= LONG_PASTE_CHARS;
                rest = &rest[c.len_utf8()..];
                continue;
            }
            if c == '\x1b' {
                let (len, key) = escape_sequence(rest);
                match key {
                    EscapeKey::Report => {}
                    EscapeKey::Other => self.last_key = Some(now),
                    EscapeKey::NewLine => {
                        self.last_key = Some(now);
                        self.chars += 1;
                    }
                    EscapeKey::Erases => {
                        self.last_key = Some(now);
                        self.unsure = true;
                    }
                }
                rest = &rest[len..];
                continue;
            }

            rest = &rest[c.len_utf8()..];
            let after_backslash = std::mem::replace(&mut self.after_backslash, c == '\\');
            match c {
                // A backslash before Enter adds a line instead of sending.
                '\r' if after_backslash => self.last_key = Some(now),
                // Enter sends the text; Ctrl+C and Ctrl+D drop it.
                '\r' | '\x03' | '\x04' => *self = Self::default(),
                '\x7f' => {
                    self.last_key = Some(now);
                    self.chars = self.chars.saturating_sub(1);
                    self.unsure |= self.has_paste_block;
                }
                // Ctrl+Backspace, Ctrl+U, Ctrl+K and Ctrl+W delete an unknown amount.
                '\x08' | '\x15' | '\x0b' | '\x17' => {
                    self.last_key = Some(now);
                    self.unsure = true;
                }
                c => {
                    self.last_key = Some(now);
                    if !c.is_control() || c == '\n' {
                        self.chars += 1;
                    }
                }
            }
        }
    }

    pub fn holds_messages(&self, now: Instant) -> bool {
        let Some(last_key) = self.last_key else {
            return false;
        };
        let hold = if self.chars < MIN_DRAFT_CHARS {
            RECENT_KEY_HOLD
        } else if self.unsure {
            UNSURE_HOLD
        } else {
            DRAFT_HOLD
        };
        now.saturating_duration_since(last_key) < hold
    }
}

enum EscapeKey {
    /// Sent by the terminal, not by the user.
    Report,
    NewLine,
    Erases,
    Other,
}

/// Length and meaning of the escape sequence at the start of `s`, which begins with ESC.
fn escape_sequence(s: &str) -> (usize, EscapeKey) {
    let mut chars = s.char_indices().skip(1);
    let Some((_, second)) = chars.next() else {
        return (1, EscapeKey::Erases);
    };
    match second {
        '[' => {
            let Some((end, last)) = chars.find(|(_, c)| ('\x40'..='\x7e').contains(c)) else {
                return (s.len(), EscapeKey::Other);
            };
            let params = &s[2..end];
            // Old mouse reports carry three more characters after the M.
            if last == 'M' && params.is_empty() {
                let len = s.char_indices().nth(6).map_or(s.len(), |(i, _)| i);
                return (len, EscapeKey::Report);
            }
            let report = match last {
                'I' | 'O' => params.is_empty(),
                'R' | 'M' | 'm' | 'c' | 'n' | 't' | 'y' => true,
                'u' => params.starts_with('?'),
                _ => false,
            };
            let key = if report { EscapeKey::Report } else { EscapeKey::Other };
            (end + last.len_utf8(), key)
        }
        // Replies to color and capability queries, up to BEL or ESC \.
        ']' | 'P' | '_' => {
            let bel = s.find('\x07').map(|i| i + 1);
            let st = s.find("\x1b\\").map(|i| i + 2);
            let end = match (bel, st) {
                (Some(a), Some(b)) => a.min(b),
                (a, b) => a.or(b).unwrap_or(s.len()),
            };
            (end, EscapeKey::Report)
        }
        'O' => {
            let len = s.char_indices().nth(3).map_or(s.len(), |(i, _)| i);
            (len, EscapeKey::Other)
        }
        '\r' | '\n' => (2, EscapeKey::NewLine),
        // Alt+Backspace and Alt+D delete a word.
        '\x7f' | '\x08' | 'd' => (2, EscapeKey::Erases),
        // Esc pressed twice arrives as two of them.
        '\x1b' => (1, EscapeKey::Erases),
        c => (1 + c.len_utf8(), EscapeKey::Other),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Whether messages are held `secs` after sending `inputs`.
    fn held_after(inputs: &[&str], secs: u64) -> bool {
        let start = Instant::now();
        let mut draft = Draft::default();
        for input in inputs {
            draft.on_input(input, start);
        }
        draft.holds_messages(start + Duration::from_secs(secs))
    }

    #[test]
    fn an_untouched_terminal_takes_messages() {
        assert!(!held_after(&[], 0));
    }

    #[test]
    fn a_pasted_text_being_deleted_holds_messages() {
        let pasted = "\x1b[200~[Velox · relevo de contexto] read this whole file\x1b[201~";
        assert!(held_after(&[pasted], 300));
        assert!(held_after(&[pasted, "\x7f", "\x7f", "\x7f"], 300));
    }

    #[test]
    fn a_draft_left_alone_stops_holding_in_the_end() {
        assert!(held_after(&["hola"], 599));
        assert!(!held_after(&["hola"], 600));
    }

    #[test]
    fn sending_or_dropping_the_text_releases_messages_at_once() {
        for end in ["\r", "\x03", "\x04"] {
            assert!(!held_after(&["hola", end], 0), "{end:?}");
        }
    }

    #[test]
    fn a_new_line_does_not_send_the_text() {
        assert!(held_after(&["hola", "\x1b\r"], 300));
        assert!(held_after(&["hola\\", "\r"], 300));
        assert!(held_after(&["\x1b[200~uno\rdos\x1b[201~"], 300));
    }

    #[test]
    fn deleting_everything_only_holds_for_a_moment() {
        let inputs = ["hola", "\x7f\x7f\x7f\x7f"];
        assert!(held_after(&inputs, 14));
        assert!(!held_after(&inputs, 15));
    }

    #[test]
    fn a_menu_answer_only_holds_for_a_moment() {
        assert!(!held_after(&["2"], 15));
        assert!(!held_after(&["\x1b[A", "\x1bOB"], 15));
    }

    #[test]
    fn keys_that_may_empty_the_prompt_hold_less() {
        for key in ["\x08", "\x17", "\x15", "\x1b\x7f", "\x1b", "\x1b\x1b"] {
            assert!(held_after(&["hola a todos", key], 59), "{key:?}");
            assert!(!held_after(&["hola a todos", key], 60), "{key:?}");
        }
        let block = "\x1b[200~uno\ndos\x1b[201~";
        assert!(held_after(&[block], 300));
        assert!(!held_after(&[block, "\x7f"], 60));
    }

    #[test]
    fn terminal_reports_are_not_typing() {
        let reports = [
            "\x1b[I", "\x1b[O", "\x1b[12;40R", "\x1b[?1;2c", "\x1b[<35;10;5M", "\x1b[<0;10;5m",
            "\x1b[M !!", "\x1b]11;rgb:0000/0000/0000\x1b\\", "\x1bP1$r0m\x1b\\", "\x1b[?0u",
        ];
        for report in reports {
            assert!(!held_after(&[report], 0), "{report:?}");
        }
    }

    #[test]
    fn a_paste_split_in_two_writes_is_one_text() {
        assert!(held_after(&["\x1b[200~uno\r", "dos\x1b[201~"], 300));
    }

    #[test]
    fn incomplete_or_odd_sequences_do_not_panic() {
        for input in ["\x1b[", "\x1b]", "\x1b[M", "\x1bO", "\x1bñ", "\x1b[ñ", "\x1b[M ñé"] {
            held_after(&[input], 0);
        }
    }
}
