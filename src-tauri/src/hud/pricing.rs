//! API-equivalent price table for the HUD "≈$" estimate.
//!
//! Source (verified 2026-12-20): https://platform.claude.com/docs/en/about-claude/pricing
//! ("Model pricing" table, USD per million tokens; standard global pricing, no batch,
//! fast mode or data-residency multipliers). Unknown models price as None, never a guess.

use serde_json::Value;

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Price {
    pub input: f64,
    pub cache_write_5m: f64,
    pub cache_write_1h: f64,
    pub cache_hit: f64,
    pub output: f64,
}

const fn p(input: f64, w5: f64, w1h: f64, hit: f64, output: f64) -> Price {
    Price { input, cache_write_5m: w5, cache_write_1h: w1h, cache_hit: hit, output }
}

/// Claude Haiku 5.5 is priced by prompt length (input + cache reads + cache writes).
const HAIKU_5_5_SMALL: Price = p(0.10, 0.125, 0.20, 0.01, 0.50);
const HAIKU_5_5_LARGE: Price = p(0.50, 0.625, 1.0, 0.05, 2.50);
const HAIKU_5_5_THRESHOLD: u64 = 100_000;

/// `(family, version)` → price. Version is the dotted model version, e.g. "5.5".
fn table(family: &str, version: &str) -> Option<Price> {
    Some(match (family, version) {
        ("fable" | "mythos", "5.2") => p(8.0, 10.0, 16.0, 0.20, 40.0),
        ("fable" | "mythos", "5.1") => p(10.0, 12.50, 20.0, 0.25, 50.0),
        ("fable" | "mythos", "5") => p(10.0, 12.50, 20.0, 1.0, 50.0),
        ("opus", "5.5") => p(4.0, 5.0, 8.0, 0.20, 20.0),
        ("opus", "5" | "4.8" | "4.7" | "4.6" | "4.5") => p(5.0, 6.25, 10.0, 0.50, 25.0),
        ("opus", "4.1" | "4") => p(15.0, 18.75, 30.0, 1.50, 75.0),
        ("sonnet", "5.5") => p(2.0, 2.50, 4.0, 0.10, 10.0),
        ("sonnet", "5") => p(2.0, 2.50, 4.0, 0.20, 10.0),
        ("sonnet", "4.6" | "4.5" | "4") => p(3.0, 3.75, 6.0, 0.30, 15.0),
        ("haiku", "4.5") => p(1.0, 1.25, 2.0, 0.10, 5.0),
        _ => return None,
    })
}

/// Parse a model id such as `claude-opus-5-5`, `claude-opus-4-5-20251101` or
/// `claude-sonnet-4-6[1m]` into `(family, "major.minor")`. Date suffixes are dropped.
pub fn parse_model(model: &str) -> Option<(String, String)> {
    let base = model.split('[').next()?.trim().to_ascii_lowercase();
    let parts: Vec<&str> = base.split('-').collect();
    let fam_idx = parts
        .iter()
        .position(|p| matches!(*p, "opus" | "sonnet" | "haiku" | "fable" | "mythos"))?;
    let mut version: Vec<&str> = Vec::new();
    for part in &parts[fam_idx + 1..] {
        // Version components are short numbers; an 8-digit date or anything else ends it.
        if part.len() <= 2 && part.chars().all(|c| c.is_ascii_digit()) {
            version.push(part);
        } else {
            break;
        }
    }
    if version.is_empty() {
        return None;
    }
    Some((parts[fam_idx].to_string(), version.join(".")))
}

pub fn price_for(model: &str, prompt_tokens: u64) -> Option<Price> {
    let (family, version) = parse_model(model)?;
    if family == "haiku" && version == "5.5" {
        return Some(if prompt_tokens > HAIKU_5_5_THRESHOLD { HAIKU_5_5_LARGE } else { HAIKU_5_5_SMALL });
    }
    table(&family, &version)
}

fn n(v: &Value, key: &str) -> u64 {
    v.get(key).and_then(Value::as_u64).unwrap_or(0)
}

/// USD for one assistant turn from its `usage` object, or None for an unpriced model.
/// Cache writes use the 1-hour price for the share reported as `ephemeral_1h_input_tokens`
/// and the 5-minute price for the rest.
pub fn turn_cost_usd(model: &str, usage: &Value) -> Option<f64> {
    let input = n(usage, "input_tokens");
    let output = n(usage, "output_tokens");
    let hit = n(usage, "cache_read_input_tokens");
    let writes = n(usage, "cache_creation_input_tokens");
    let w1h = usage
        .get("cache_creation")
        .map(|c| n(c, "ephemeral_1h_input_tokens"))
        .unwrap_or(0)
        .min(writes);
    let w5 = writes - w1h;
    let price = price_for(model, input + hit + writes)?;
    let mtok = 1_000_000.0;
    Some(
        (input as f64 * price.input
            + w5 as f64 * price.cache_write_5m
            + w1h as f64 * price.cache_write_1h
            + hit as f64 * price.cache_hit
            + output as f64 * price.output)
            / mtok,
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn hud_parse_model_handles_dates_and_context_suffix() {
        assert_eq!(parse_model("claude-opus-5-5"), Some(("opus".into(), "5.5".into())));
        assert_eq!(parse_model("claude-opus-4-5-20251101"), Some(("opus".into(), "4.5".into())));
        assert_eq!(parse_model("claude-sonnet-4-6[1m]"), Some(("sonnet".into(), "4.6".into())));
        assert_eq!(parse_model("claude-fable-5-2"), Some(("fable".into(), "5.2".into())));
        assert_eq!(parse_model("claude-sonnet-4-20250514"), Some(("sonnet".into(), "4".into())));
        assert_eq!(parse_model("<synthetic>"), None);
        assert_eq!(parse_model("gpt-5"), None);
    }

    #[test]
    fn hud_turn_cost_matches_the_official_table() {
        // Opus 5.5: $4 in, $5 5m write, $8 1h write, $0.20 hit, $20 out per MTok.
        let usage = json!({
            "input_tokens": 1_000_000, "output_tokens": 1_000_000,
            "cache_read_input_tokens": 1_000_000, "cache_creation_input_tokens": 2_000_000,
            "cache_creation": {"ephemeral_5m_input_tokens": 1_000_000, "ephemeral_1h_input_tokens": 1_000_000}
        });
        let cost = turn_cost_usd("claude-opus-5-5", &usage).unwrap();
        assert!((cost - (4.0 + 20.0 + 0.20 + 5.0 + 8.0)).abs() < 1e-9);
        // Without the split, every write is a 5-minute write.
        let plain = json!({"input_tokens": 0, "output_tokens": 0, "cache_creation_input_tokens": 1_000_000});
        assert!((turn_cost_usd("claude-sonnet-4-6", &plain).unwrap() - 3.75).abs() < 1e-9);
        assert_eq!(turn_cost_usd("claude-unknown-9", &plain), None);
    }

    #[test]
    fn hud_haiku_5_5_switches_price_above_100k_prompt_tokens() {
        let small = json!({"input_tokens": 100_000, "output_tokens": 0});
        let large = json!({"input_tokens": 100_001, "output_tokens": 0});
        assert!((turn_cost_usd("claude-haiku-5-5", &small).unwrap() - 0.01).abs() < 1e-9);
        assert!((turn_cost_usd("claude-haiku-5-5", &large).unwrap() - 0.0500005).abs() < 1e-9);
    }
}
