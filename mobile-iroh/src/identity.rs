//! Secret key hex encoding/decoding and peer address construction.
//!
//! Error messages intentionally omit secret key material so private keys are never logged.

use iroh::{EndpointAddr, EndpointId, RelayUrl, SecretKey};
use std::str::FromStr;
use thiserror::Error;

/// Errors returned when parsing mobile client identity keys or desktop peer addresses.
#[derive(Debug, Error)]
pub enum IdentityError {
    #[error("invalid secret key hex: expected 64 hexadecimal characters")]
    InvalidSecretKeyHex,
    #[error("invalid peer EndpointId: {0}")]
    InvalidEndpointId(String),
    #[error("invalid relay URL: {0}")]
    InvalidRelayUrl(String),
}

/// Encodes an iroh [`SecretKey`] as a 64-character lowercase hexadecimal string.
pub fn secret_key_to_hex(key: &SecretKey) -> String {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let bytes = key.to_bytes();
    let mut out = String::with_capacity(bytes.len() * 2);
    for b in bytes {
        out.push(HEX[(b >> 4) as usize] as char);
        out.push(HEX[(b & 0x0f) as usize] as char);
    }
    out
}

/// Parses a 64-character hex string into an iroh [`SecretKey`], or generates a fresh key
/// when `secret_key_hex` is `None` or blank.
pub fn parse_or_generate_secret_key(
    secret_key_hex: Option<&str>,
) -> Result<SecretKey, IdentityError> {
    let Some(raw) = secret_key_hex else {
        return Ok(SecretKey::generate());
    };
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Ok(SecretKey::generate());
    }
    let bytes = decode_hex_32(trimmed)?;
    Ok(SecretKey::from_bytes(&bytes))
}

/// Builds an [`EndpointAddr`] for the desktop PC from its [`EndpointId`] string and an
/// optional home [`RelayUrl`] hint.
///
/// When `relay_url` is `None` or blank, the returned address contains only the `EndpointId`
/// so iroh resolves the peer via its configured address lookup (n0 pkarr over HTTPS).
pub fn build_target_addr(
    pc_endpoint_id: &str,
    relay_url: Option<&str>,
) -> Result<EndpointAddr, IdentityError> {
    let id_str = pc_endpoint_id.trim();
    let id = EndpointId::from_str(id_str)
        .map_err(|err| IdentityError::InvalidEndpointId(err.to_string()))?;

    let mut addr = EndpointAddr::new(id);
    if let Some(raw_relay) = relay_url {
        let trimmed_relay = raw_relay.trim();
        if !trimmed_relay.is_empty() {
            let relay = RelayUrl::from_str(trimmed_relay)
                .map_err(|err| IdentityError::InvalidRelayUrl(err.to_string()))?;
            addr = addr.with_relay_url(relay);
        }
    }
    Ok(addr)
}

fn decode_hex_32(hex: &str) -> Result<[u8; 32], IdentityError> {
    let bytes = hex.as_bytes();
    if bytes.len() != 64 {
        return Err(IdentityError::InvalidSecretKeyHex);
    }
    let mut out = [0u8; 32];
    for (i, slot) in out.iter_mut().enumerate() {
        let hi = from_hex_nibble(bytes[i * 2]).ok_or(IdentityError::InvalidSecretKeyHex)?;
        let lo = from_hex_nibble(bytes[i * 2 + 1]).ok_or(IdentityError::InvalidSecretKeyHex)?;
        *slot = (hi << 4) | lo;
    }
    Ok(out)
}

fn from_hex_nibble(b: u8) -> Option<u8> {
    match b {
        b'0'..=b'9' => Some(b - b'0'),
        b'a'..=b'f' => Some(b - b'a' + 10),
        b'A'..=b'F' => Some(b - b'A' + 10),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn secret_key_hex_roundtrip_and_whitespace_handling() {
        let generated = parse_or_generate_secret_key(None).expect("generate from None");
        let hex = secret_key_to_hex(&generated);
        assert_eq!(hex.len(), 64);
        assert!(hex.chars().all(|c| matches!(c, '0'..='9' | 'a'..='f')));

        let reloaded = parse_or_generate_secret_key(Some(&hex)).expect("reload lowercase hex");
        assert_eq!(reloaded.to_bytes(), generated.to_bytes());
        assert_eq!(reloaded.public(), generated.public());

        let upper_with_spaces = format!("  {} \n", hex.to_uppercase());
        let reloaded_upper =
            parse_or_generate_secret_key(Some(&upper_with_spaces)).expect("reload uppercase hex");
        assert_eq!(reloaded_upper.to_bytes(), generated.to_bytes());

        // Blank string generates a new valid key rather than erroring.
        let blank_generated = parse_or_generate_secret_key(Some("   ")).expect("blank generates");
        assert_eq!(secret_key_to_hex(&blank_generated).len(), 64);
    }

    #[test]
    fn invalid_secret_key_never_leaks_input_in_error() {
        let secret_like = "zzzz-my-super-secret-value-1234";
        let err = parse_or_generate_secret_key(Some(secret_like)).expect_err("must reject");
        let msg = err.to_string();
        assert!(!msg.contains(secret_like));
        assert!(matches!(err, IdentityError::InvalidSecretKeyHex));
    }

    #[test]
    fn build_target_addr_with_and_without_relay() {
        let id = SecretKey::generate().public();
        let id_str = id.to_string();

        let bare = build_target_addr(&id_str, None).expect("bare addr");
        assert_eq!(bare.id, id);
        assert_eq!(bare.relay_urls().count(), 0);

        let blank_relay = build_target_addr(&id_str, Some("   ")).expect("blank relay");
        assert_eq!(blank_relay.relay_urls().count(), 0);

        let with_relay = build_target_addr(&id_str, Some("https://euw1-1.relay.n0.iroh-canary.iroh.link/"))
            .expect("addr with relay");
        assert_eq!(with_relay.id, id);
        assert_eq!(with_relay.relay_urls().count(), 1);

        assert!(matches!(
            build_target_addr("not-an-endpoint-id", None),
            Err(IdentityError::InvalidEndpointId(_))
        ));
        assert!(matches!(
            build_target_addr(&id_str, Some("not a url")),
            Err(IdentityError::InvalidRelayUrl(_))
        ));
    }
}
