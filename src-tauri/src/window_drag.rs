//! Keeps the title bar draggable after a plain click on it.
//!
//! tao marks the window as "dragging" on every press of a drag region, ignores new drags while
//! the mark is set, and only clears it on `WM_EXITSIZEMOVE`. Windows never sends that message
//! when the button is released before a move starts, so one quick click on the bar would leave
//! the window impossible to drag until the next restart.

use std::sync::atomic::{AtomicBool, Ordering};

use windows::Win32::UI::WindowsAndMessaging::{WM_EXITSIZEMOVE, WM_NCLBUTTONDOWN};

pub struct DragRelease {
    ended: AtomicBool,
}

impl DragRelease {
    pub const fn new() -> Self {
        Self {
            ended: AtomicBool::new(false),
        }
    }

    /// Passes `msg` on through `forward`. Windows handles a press on the frame, move included,
    /// before `forward` returns: if no end of the move came by then, this sends the missing one.
    pub fn handle<R>(&self, msg: u32, forward: impl Fn(u32) -> R) -> R {
        if msg == WM_EXITSIZEMOVE {
            self.ended.store(true, Ordering::SeqCst);
        }
        if msg != WM_NCLBUTTONDOWN {
            return forward(msg);
        }
        self.ended.store(false, Ordering::SeqCst);
        let result = forward(msg);
        if !self.ended.load(Ordering::SeqCst) {
            forward(WM_EXITSIZEMOVE);
        }
        result
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::RefCell;
    use windows::Win32::UI::WindowsAndMessaging::WM_MOUSEMOVE;

    #[test]
    fn a_click_without_a_move_still_ends_the_drag() {
        let release = DragRelease::new();
        let seen = RefCell::new(Vec::new());
        for _ in 0..2 {
            release.handle(WM_NCLBUTTONDOWN, |msg| seen.borrow_mut().push(msg));
        }
        assert_eq!(
            *seen.borrow(),
            [WM_NCLBUTTONDOWN, WM_EXITSIZEMOVE, WM_NCLBUTTONDOWN, WM_EXITSIZEMOVE]
        );
    }

    #[test]
    fn a_real_move_ends_only_once() {
        let release = DragRelease::new();
        let seen = RefCell::new(Vec::new());
        release.handle(WM_NCLBUTTONDOWN, |msg| {
            seen.borrow_mut().push(msg);
            // Windows ends the move from inside the press.
            release.handle(WM_EXITSIZEMOVE, |msg| seen.borrow_mut().push(msg));
        });
        assert_eq!(*seen.borrow(), [WM_NCLBUTTONDOWN, WM_EXITSIZEMOVE]);
    }

    #[test]
    fn other_messages_pass_untouched() {
        let release = DragRelease::new();
        let seen = RefCell::new(Vec::new());
        let result = release.handle(WM_MOUSEMOVE, |msg| {
            seen.borrow_mut().push(msg);
            7
        });
        assert_eq!(result, 7);
        assert_eq!(*seen.borrow(), [WM_MOUSEMOVE]);
    }
}
