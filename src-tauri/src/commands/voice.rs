//! Opens Windows' own voice typing (Win+H) for the focused Velox terminal.
//!
//! Velox does not record audio or call any speech service: Windows types what it hears into the
//! focused field, like a keyboard. Velox never sends Enter.

use crate::domain::error::{VeloxError, VeloxResult};

const VK_SHIFT_LEFT: u16 = 0xA0;
const VK_SHIFT_RIGHT: u16 = 0xA1;
const VK_CONTROL_LEFT: u16 = 0xA2;
const VK_CONTROL_RIGHT: u16 = 0xA3;
const VK_ALT_LEFT: u16 = 0xA4;
const VK_ALT_RIGHT: u16 = 0xA5;
const VK_WIN_LEFT: u16 = 0x5B;
const VK_H: u16 = 0x48;

const MODIFIERS: [u16; 6] = [
    VK_SHIFT_LEFT,
    VK_SHIFT_RIGHT,
    VK_CONTROL_LEFT,
    VK_CONTROL_RIGHT,
    VK_ALT_LEFT,
    VK_ALT_RIGHT,
];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct KeyStroke {
    key: u16,
    up: bool,
}

const fn down(key: u16) -> KeyStroke {
    KeyStroke { key, up: false }
}

const fn up(key: u16) -> KeyStroke {
    KeyStroke { key, up: true }
}

/// Keystrokes for Win+H. The modifiers in `held` (from the shortcut that asked for dictation) are
/// released first; with them down Windows would see Ctrl+Shift+Win+H instead.
fn voice_typing_strokes(held: &[u16]) -> Vec<KeyStroke> {
    let mut strokes: Vec<KeyStroke> = held.iter().copied().map(up).collect();
    strokes.extend([down(VK_WIN_LEFT), down(VK_H), up(VK_H), up(VK_WIN_LEFT)]);
    strokes
}

/// Right-hand Ctrl/Alt and the Windows key are "extended" keys for `SendInput`.
fn is_extended(key: u16) -> bool {
    matches!(key, VK_WIN_LEFT | VK_CONTROL_RIGHT | VK_ALT_RIGHT)
}

/// Opens Windows voice typing. Only acts while the calling Velox window is in the foreground, so
/// the keystrokes can never land in another program.
#[tauri::command]
pub fn open_voice_typing(window: tauri::WebviewWindow) -> VeloxResult<()> {
    #[cfg(windows)]
    {
        use windows::Win32::UI::WindowsAndMessaging::GetForegroundWindow;
        let own = window
            .hwnd()
            .map_err(|e| VeloxError::Io(std::io::Error::other(e.to_string())))?;
        // SAFETY: no arguments; returns a window handle or null.
        let foreground = unsafe { GetForegroundWindow() };
        if foreground.0 != own.0 {
            return Err(VeloxError::InvalidInput(
                "Velox is not the active window".to_string(),
            ));
        }
        send_strokes(&voice_typing_strokes(&held_modifiers()))
    }
    #[cfg(not(windows))]
    {
        let _ = (window, voice_typing_strokes(&MODIFIERS), is_extended(VK_H));
        Err(VeloxError::InvalidInput(
            "Voice typing needs Windows".to_string(),
        ))
    }
}

#[cfg(windows)]
fn held_modifiers() -> Vec<u16> {
    use windows::Win32::UI::Input::KeyboardAndMouse::GetAsyncKeyState;
    MODIFIERS
        .into_iter()
        // SAFETY: plain query of the state of a valid virtual key; the high bit means "down".
        .filter(|&key| unsafe { GetAsyncKeyState(i32::from(key)) } < 0)
        .collect()
}

#[cfg(windows)]
fn send_strokes(strokes: &[KeyStroke]) -> VeloxResult<()> {
    use windows::Win32::UI::Input::KeyboardAndMouse::{
        SendInput, INPUT, INPUT_0, INPUT_KEYBOARD, KEYBDINPUT, KEYBD_EVENT_FLAGS,
        KEYEVENTF_EXTENDEDKEY, KEYEVENTF_KEYUP, VIRTUAL_KEY,
    };
    let inputs: Vec<INPUT> = strokes
        .iter()
        .map(|stroke| {
            let mut flags = KEYBD_EVENT_FLAGS(0);
            if stroke.up {
                flags |= KEYEVENTF_KEYUP;
            }
            if is_extended(stroke.key) {
                flags |= KEYEVENTF_EXTENDEDKEY;
            }
            INPUT {
                r#type: INPUT_KEYBOARD,
                Anonymous: INPUT_0 {
                    ki: KEYBDINPUT {
                        wVk: VIRTUAL_KEY(stroke.key),
                        dwFlags: flags,
                        ..Default::default()
                    },
                },
            }
        })
        .collect();
    // SAFETY: `inputs` is a valid slice of keyboard INPUTs and the size is the one of INPUT.
    let sent = unsafe { SendInput(&inputs, std::mem::size_of::<INPUT>() as i32) };
    if sent as usize != inputs.len() {
        return Err(VeloxError::Io(std::io::Error::last_os_error()));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn presses_win_h_and_releases_everything_it_pressed() {
        assert_eq!(
            voice_typing_strokes(&[]),
            [down(VK_WIN_LEFT), down(VK_H), up(VK_H), up(VK_WIN_LEFT)]
        );
    }

    #[test]
    fn releases_the_shortcut_modifiers_before_win_h() {
        let strokes = voice_typing_strokes(&[VK_SHIFT_LEFT, VK_CONTROL_LEFT]);
        assert_eq!(
            strokes[..3],
            [up(VK_SHIFT_LEFT), up(VK_CONTROL_LEFT), down(VK_WIN_LEFT)]
        );
        assert_eq!(strokes.len(), 6);
    }

    #[test]
    fn never_presses_enter() {
        const VK_RETURN: u16 = 0x0D;
        assert!(voice_typing_strokes(&MODIFIERS)
            .iter()
            .all(|s| s.key != VK_RETURN));
    }

    #[test]
    fn only_right_hand_modifiers_and_win_are_extended() {
        for key in [VK_WIN_LEFT, VK_CONTROL_RIGHT, VK_ALT_RIGHT] {
            assert!(is_extended(key));
        }
        for key in [VK_H, VK_SHIFT_LEFT, VK_SHIFT_RIGHT, VK_CONTROL_LEFT, VK_ALT_LEFT] {
            assert!(!is_extended(key));
        }
    }
}
