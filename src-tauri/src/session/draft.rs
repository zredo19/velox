//! Tells whether the user is in the middle of writing in a terminal, from the keys they send.
//! Velox must not type a message there: its Enter would submit the user's half-written text.

use std::time::{Duration, Instant};

/// After any key, even one that leaves no text.
const RECENT_KEY_HOLD: Duration = Duration::from_secs(15);
/// There may be text in the prompt, but the keys do not tell (delete word, Esc, history).
const UNSURE_HOLD: Duration = Duration::from_secs(60);
/// Text left in the prompt without touching it.
const DRAFT_HOLD: Duration = Duration::from_secs(10 * 60);
/// Shorter text may be the answer to a menu, which takes no Enter.
const MIN_DRAFT_CHARS: usize = 3;
/// Agents show a long paste as one block, and one Backspace deletes all of it.
const LONG_PASTE_CHARS: usize = 200;

const PASTE_START: &str = "\x1b[200~";
const PASTE_END: &str = "\x1b[201~";

/// What Backspace deletes at once.
#[derive(Debug, Clone, Copy, PartialEq)]
enum Piece {
    Letter,
    /// An `@`: at the start of a word it opens the list of suggested files.
    At,
    Space,
    /// A long paste, which agents show as one block.
    Block,
}

#[derive(Debug, Default)]
enum Paste {
    #[default]
    No,
    /// Its text begins at this piece.
    Text { from: usize },
    Block,
}

#[derive(Debug, Default)]
pub struct Draft {
    /// What is known to be in the prompt. Only the kind of each character, never the text.
    pieces: Vec<Piece>,
    /// There may be more text than `pieces`: part was erased, or a key brought some in.
    maybe_text: bool,
    /// The cursor may not be at the end, so nobody knows which piece a key deletes.
    moved: bool,
    paste: Paste,
    after_backslash: bool,
    last_key: Option<Instant>,
}

impl Draft {
    /// `data` is what the terminal sends for the user: keys, pastes, and also its own reports
    /// (focus, mouse, cursor position), which are not typing. In a plain `shell`, a backslash
    /// before Enter does not keep the line open.
    pub fn on_input(&mut self, data: &str, shell: bool, now: Instant) {
        let left_alone = self
            .last_key
            .is_some_and(|last| now.saturating_duration_since(last) >= RECENT_KEY_HOLD);
        if left_alone && !self.has_draft() && !self.maybe_text && !self.in_mention() {
            // Answers to menus, minutes apart, do not add up to a draft.
            self.pieces.clear();
        }
        let mut rest = data;
        while let Some(c) = rest.chars().next() {
            if let Some(after) = rest.strip_prefix(PASTE_START) {
                self.paste = Paste::Text {
                    from: self.pieces.len(),
                };
                rest = after;
                continue;
            }
            if let Some(after) = rest.strip_prefix(PASTE_END) {
                self.paste = Paste::No;
                rest = after;
                continue;
            }
            if !matches!(self.paste, Paste::No) {
                self.last_key = Some(now);
                self.paste_char(c);
                rest = &rest[c.len_utf8()..];
                continue;
            }
            if c == '\x1b' {
                let (len, key) = escape_sequence(rest);
                if !matches!(key, EscapeKey::Report) {
                    self.last_key = Some(now);
                }
                match key {
                    EscapeKey::Report => {}
                    EscapeKey::Other => self.move_cursor(),
                    EscapeKey::NewLine => self.type_char('\n'),
                    EscapeKey::Erases => self.erase_some(),
                    EscapeKey::Deletes => self.delete_one(),
                    EscapeKey::BringsText => {
                        self.maybe_text = true;
                        self.move_cursor();
                    }
                }
                rest = &rest[len..];
                continue;
            }

            rest = &rest[c.len_utf8()..];
            let after_backslash = std::mem::replace(&mut self.after_backslash, c == '\\');
            self.last_key = Some(now);
            match c {
                // A backslash before Enter adds a line instead of sending.
                '\r' if after_backslash && !shell => {
                    self.pieces.pop();
                    self.type_char('\n');
                }
                // On a word that starts with `@`, it may only accept a suggested file.
                '\r' if self.in_mention() => {
                    *self = Self {
                        maybe_text: true,
                        last_key: Some(now),
                        ..Self::default()
                    }
                }
                // Ctrl+D deletes a letter, or closes the agent when there is no text.
                '\x04' if !self.pieces.is_empty() || self.maybe_text => self.delete_one(),
                // Enter sends the text; Ctrl+C drops it.
                '\r' | '\x03' | '\x04' => *self = Self::default(),
                '\x7f' if self.moved => self.delete_one(),
                // Some agents show a long paste as plain text, so there may be some left of it.
                '\x7f' => self.maybe_text |= self.pieces.pop() == Some(Piece::Block),
                // Ctrl+A and Ctrl+B move the cursor back.
                '\x01' | '\x02' => self.move_cursor(),
                // Ctrl+Backspace, Ctrl+U, Ctrl+K and Ctrl+W delete an unknown amount.
                '\x08' | '\x15' | '\x0b' | '\x17' => self.erase_some(),
                // Tab, Ctrl+N, Ctrl+P, Ctrl+R and Ctrl+Y complete, recall or paste back a text.
                '\t' | '\x0e' | '\x10' | '\x12' | '\x19' => self.maybe_text = true,
                c if !c.is_control() || c == '\n' => self.type_char(c),
                _ => {}
            }
        }
    }

    fn type_char(&mut self, c: char) {
        self.pieces.push(match c {
            '@' => Piece::At,
            c if c.is_whitespace() => Piece::Space,
            _ => Piece::Letter,
        });
    }

    fn paste_char(&mut self, c: char) {
        let Paste::Text { from } = self.paste else {
            return;
        };
        self.type_char(c);
        if matches!(c, '\r' | '\n') || self.pieces.len() - from >= LONG_PASTE_CHARS {
            self.pieces.truncate(from);
            self.pieces.push(Piece::Block);
            self.paste = Paste::Block;
        }
    }

    fn has_draft(&self) -> bool {
        self.pieces.len() >= MIN_DRAFT_CHARS || self.pieces.contains(&Piece::Block)
    }

    fn move_cursor(&mut self) {
        self.moved = !self.pieces.is_empty();
    }

    /// Whether the word being written starts with `@`, or may do so when the cursor moved.
    fn in_mention(&self) -> bool {
        if self.moved {
            return self.pieces.contains(&Piece::At);
        }
        self.pieces
            .rsplit(|piece| matches!(piece, Piece::Space | Piece::Block))
            .next()
            .is_some_and(|word| word.first() == Some(&Piece::At))
    }

    /// Nobody knows how much is left. What is typed from here on counts again.
    fn erase_some(&mut self) {
        self.maybe_text |= self.has_draft();
        self.pieces.clear();
        self.moved = false;
    }

    /// Deletes a letter that is not the last one. It counts as a plain one, so that a mention or
    /// a long paste somewhere else is not forgotten.
    fn delete_one(&mut self) {
        self.maybe_text |= self.has_draft();
        self.move_cursor();
        let plain = |piece: &Piece| !matches!(piece, Piece::At | Piece::Block);
        if let Some(i) = self.pieces.iter().rposition(plain) {
            self.pieces.remove(i);
        }
    }

    pub fn holds_messages(&self, now: Instant) -> bool {
        let Some(last_key) = self.last_key else {
            return false;
        };
        let hold = if self.has_draft() {
            DRAFT_HOLD
        } else if self.maybe_text {
            UNSURE_HOLD
        } else {
            RECENT_KEY_HOLD
        };
        now.saturating_duration_since(last_key) < hold
    }
}

enum EscapeKey {
    /// Sent by the terminal, not by the user.
    Report,
    NewLine,
    Erases,
    Deletes,
    /// Recalls an earlier prompt or accepts a suggested one.
    BringsText,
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
            let key = match (last, params) {
                _ if report => EscapeKey::Report,
                ('A' | 'B' | 'C', _) => EscapeKey::BringsText,
                ('~', "3") => EscapeKey::Deletes,
                ('~', _) if params.starts_with("3;") => EscapeKey::Erases,
                _ => EscapeKey::Other,
            };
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
            let key = match s.as_bytes().get(2) {
                Some(b'A' | b'B' | b'C') => EscapeKey::BringsText,
                _ => EscapeKey::Other,
            };
            (len, key)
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
            draft.on_input(input, false, start);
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
        for end in ["\r", "\x03"] {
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
        assert!(!held_after(&["\x1bOB", "\r"], 0));
        let start = Instant::now();
        let mut draft = Draft::default();
        for minute in 0..5 {
            draft.on_input("1", false, start + Duration::from_secs(60 * minute));
        }
        assert!(!draft.holds_messages(start + Duration::from_secs(255)));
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
    fn text_written_after_erasing_counts_in_full() {
        for key in ["\x08", "\x1b", "\x1b[3;5~"] {
            assert!(held_after(&["hola", key, "otro texto largo"], 300), "{key:?}");
        }
    }

    #[test]
    fn deleting_forward_keeps_what_is_left() {
        for key in ["\x1b[3~", "\x04"] {
            assert!(held_after(&["hola a todos", key], 300), "{key:?}");
            let all = key.repeat(12);
            assert!(!held_after(&["hola a todos", &all], 60), "{key:?}");
        }
        assert!(!held_after(&["\x04"], 0));
    }

    #[test]
    fn enter_on_a_mention_may_only_accept_the_suggestion() {
        assert!(held_after(&["revisa @src/ma", "\r"], 59));
        assert!(!held_after(&["revisa @src/ma", "\r", "\r"], 0));
        assert!(!held_after(&["revisa @src/main.rs ya", "\r"], 0));
        assert!(!held_after(&["escribe a yo@velox", "\r"], 0));
    }

    #[test]
    fn a_mention_is_seen_after_fixing_a_typo() {
        assert!(held_after(&["revisa q", "\x7f", "@src/ma", "\r"], 59));
        assert!(held_after(&["revisa @src/ma ", "\x7f", "\r"], 59));
        assert!(held_after(&["revisa\\", "\r", "@src/ma", "\r"], 59));
        assert!(!held_after(&["revisa @", "\x7f", "src", "\r"], 0));
    }

    #[test]
    fn a_mention_is_not_forgotten_when_an_earlier_word_is_deleted() {
        for back in ["\x1b[D", "\x1b[H", "\x01"] {
            let inputs = ["arregla todo @s", back, "\x7f\x7f\x7f\x7f\x7f\x7f\x7f", "\x1b[C", "\r"];
            assert!(held_after(&inputs, 59), "{back:?}");
        }
        assert!(!held_after(&["arregla todo", "\x1b[D", "\x7f", "\r"], 0));
    }

    #[test]
    fn backspace_after_a_long_paste_only_deletes_what_was_typed_last() {
        let block = "\x1b[200~uno\ndos\x1b[201~";
        assert!(held_after(&[block, " mira esto", "\x7f"], 300));
        assert!(held_after(&["mira esto ", block, "\x7f"], 300));
        assert!(!held_after(&[block, "x", "\x7f", "\x7f"], 60));
        let long = format!("\x1b[200~{}\x1b[201~", "a".repeat(LONG_PASTE_CHARS + 50));
        assert!(!held_after(&[&long, "\x7f"], 60));
        assert!(held_after(&[&long, "\x04"], 300));
    }

    #[test]
    fn recalled_text_holds_messages_for_a_while() {
        for key in ["\x1b[A", "\x1bOA", "\x1b[C", "\t", "\x12", "\x19"] {
            assert!(held_after(&[key], 59), "{key:?}");
            assert!(!held_after(&[key], 60), "{key:?}");
        }
    }

    #[test]
    fn a_shell_runs_a_line_that_ends_in_a_backslash() {
        let now = Instant::now();
        let mut draft = Draft::default();
        draft.on_input("cd C:\\proyectos\\\r", true, now);
        assert!(!draft.holds_messages(now));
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
