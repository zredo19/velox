//! The element picker's result. It is produced inside an untrusted page, so every field is
//! bounded and stripped of characters that could drive a terminal or hide text from the user.

use crate::domain::error::{VeloxError, VeloxResult};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::BTreeMap;

const PICKER_JS: &str = include_str!("picker.js");

/// Largest answer accepted from the page, in bytes. The picker itself stays far below.
const MAX_RESULT_BYTES: usize = 64 * 1024;
const MAX_STYLES: usize = 24;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PickedSource {
    #[serde(default)]
    pub file: Option<String>,
    #[serde(default)]
    pub line: Option<u32>,
    #[serde(default)]
    pub approximate: bool,
    #[serde(default)]
    pub component: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PickedElement {
    pub url: String,
    pub selector: String,
    pub tag: String,
    #[serde(default)]
    pub text: String,
    #[serde(default)]
    pub html: String,
    #[serde(default)]
    pub styles: BTreeMap<String, String>,
    #[serde(default)]
    pub width: f64,
    #[serde(default)]
    pub height: f64,
    #[serde(default)]
    pub source: Option<PickedSource>,
}

/// Parameters of the DevTools `Runtime.evaluate` call that runs the picker. The call completes
/// when the user picks or cancels, so nothing has to poll the page or listen to its messages.
pub fn evaluate_params() -> String {
    serde_json::json!({
        "expression": format!("(() => {{ {PICKER_JS}\nreturn veloxPicker.start(window); }})()"),
        "awaitPromise": true,
        "returnByValue": true,
    })
    .to_string()
}

/// Ends a pick from the outside; the pending `Runtime.evaluate` then resolves with null.
pub const CANCEL_JS: &str = "window.__veloxCancelPick?.()";

/// Reads the `Runtime.evaluate` response. `Ok(None)` means the pick was cancelled.
pub fn parse_evaluate_response(response: &str) -> VeloxResult<Option<PickedElement>> {
    let invalid = || VeloxError::InvalidInput("The page returned an invalid selection".into());
    if response.len() > MAX_RESULT_BYTES {
        return Err(invalid());
    }
    let response: Value = serde_json::from_str(response).map_err(|_| invalid())?;
    if response.get("exceptionDetails").is_some() {
        return Err(invalid());
    }
    match response.pointer("/result/value") {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(json)) => {
            let picked: PickedElement = serde_json::from_str(json).map_err(|_| invalid())?;
            Ok(Some(picked.cleaned()))
        }
        Some(_) => Err(invalid()),
    }
}

impl PickedElement {
    fn cleaned(self) -> Self {
        let side = |v: f64| if v.is_finite() { v.round().clamp(0.0, 1_000_000.0) } else { 0.0 };
        Self {
            url: clean_text(&self.url, 2000),
            selector: clean_text(&self.selector, 600),
            tag: clean_text(&self.tag, 60),
            text: clean_text(&self.text, 240),
            html: clean_text(&self.html, 1200),
            styles: self
                .styles
                .iter()
                .take(MAX_STYLES)
                .map(|(name, value)| (clean_text(name, 40), clean_text(value, 120)))
                .collect(),
            width: side(self.width),
            height: side(self.height),
            source: self.source.map(|source| PickedSource {
                file: source.file.map(|file| clean_text(&file, 400)),
                line: source.line,
                approximate: source.approximate,
                component: source.component.map(|name| clean_text(&name, 80)),
            }),
        }
    }
}

/// Invisible or direction-changing characters: they can hide text from the person who reviews
/// the selection while the agent still reads it.
fn is_invisible(c: char) -> bool {
    matches!(c,
        '\u{ad}' | '\u{61c}' | '\u{180e}' | '\u{200b}'..='\u{200f}' | '\u{202a}'..='\u{202e}'
        | '\u{2060}'..='\u{206f}' | '\u{feff}' | '\u{e0000}'..='\u{e007f}')
}

/// One line of at most `max` characters, without control or invisible characters.
pub(super) fn clean_text(raw: &str, max: usize) -> String {
    let mut out = String::with_capacity(raw.len().min(max * 4));
    let mut len = 0;
    let mut space = false;
    for c in raw.chars() {
        if is_invisible(c) {
            continue;
        }
        if c.is_control() || c.is_whitespace() {
            space = !out.is_empty();
            continue;
        }
        if len + usize::from(space) >= max {
            out.push('…');
            break;
        }
        if space {
            out.push(' ');
            len += 1;
            space = false;
        }
        out.push(c);
        len += 1;
    }
    out
}

/// Last check on the prompt built by the UI: keeps line breaks, drops everything invisible.
/// Control bytes are removed again by `team::delivery` when it is typed into the terminal.
pub fn clean_prompt(raw: &str) -> VeloxResult<String> {
    const MAX_PROMPT_CHARS: usize = 40_000;
    if raw.chars().count() > MAX_PROMPT_CHARS {
        return Err(VeloxError::InvalidInput("The selection is too large to send".into()));
    }
    Ok(raw
        .chars()
        .filter(|&c| !is_invisible(c) && (c == '\n' || !c.is_control()))
        .collect())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn response(value: Value) -> String {
        json!({ "result": { "type": "string", "value": value } }).to_string()
    }

    fn picked(value: Value) -> PickedElement {
        parse_evaluate_response(&response(Value::String(value.to_string())))
            .unwrap()
            .unwrap()
    }

    #[test]
    fn reads_a_selection() {
        let element = picked(json!({
            "url": "http://localhost:5173/", "selector": "#save", "tag": "button",
            "text": "Save", "html": "<button id=\"save\">Save</button>",
            "styles": { "font-size": "14px" }, "width": 80, "height": 32,
            "source": { "file": "src/App.tsx", "line": 12, "approximate": false, "component": "App" },
        }));
        assert_eq!(element.selector, "#save");
        assert_eq!(element.styles["font-size"], "14px");
        assert_eq!(element.source.unwrap().line, Some(12));
    }

    #[test]
    fn null_or_missing_value_is_a_cancel() {
        assert_eq!(parse_evaluate_response(&response(Value::Null)).unwrap(), None);
        let undefined = r#"{"result":{"type":"undefined"}}"#;
        assert_eq!(parse_evaluate_response(undefined).unwrap(), None);
    }

    #[test]
    fn rejects_forged_or_oversized_answers() {
        for bad in [
            "not json".to_string(),
            response(json!(42)),
            response(json!("not json")),
            response(json!("{\"url\":1}")),
            r#"{"result":{"value":"{}"},"exceptionDetails":{}}"#.to_string(),
            response(json!("x".repeat(MAX_RESULT_BYTES))),
        ] {
            assert!(parse_evaluate_response(&bad).is_err());
        }
    }

    #[test]
    fn strips_terminal_escapes_and_invisible_text_and_bounds_every_field() {
        let element = picked(json!({
            "url": "http://a/\u{1b}[201~\rrm -rf", "selector": "a\u{202e}b\u{200b}c",
            "tag": "div\n\n", "text": "é".repeat(5000), "html": "x".repeat(20_000),
            "styles": (0..40).map(|i| (format!("p{i:03}"), json!("v".repeat(300))))
                .collect::<serde_json::Map<_, _>>(),
            "width": 1e300, "height": -5,
        }));
        assert_eq!(element.url, "http://a/ [201~ rm -rf");
        assert_eq!(element.selector, "abc");
        assert_eq!(element.tag, "div");
        assert_eq!(element.text.chars().count(), 241);
        assert_eq!(element.html.chars().count(), 1201);
        assert_eq!(element.styles.len(), MAX_STYLES);
        assert!(element.styles.values().all(|v| v.chars().count() <= 121));
        assert_eq!((element.width, element.height), (1_000_000.0, 0.0));
    }

    #[test]
    fn prompt_keeps_lines_and_loses_control_and_invisible_characters() {
        let cleaned = clean_prompt("a\nb\u{1b}[31m\u{200b}\r\u{9b}c").unwrap();
        assert_eq!(cleaned, "a\nb[31mc");
        assert!(clean_prompt(&"x".repeat(40_001)).is_err());
    }

    #[test]
    fn evaluate_params_carry_the_picker() {
        let params: Value = serde_json::from_str(&evaluate_params()).unwrap();
        assert_eq!(params["awaitPromise"], true);
        assert!(params["expression"].as_str().unwrap().contains("veloxPicker.start(window)"));
    }
}
