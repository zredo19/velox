//! Browser-side iroh client compiled to WebAssembly for Velox Mobile.
//!
//! Milestone 1 feasibility stub: binds a minimal iroh `Endpoint` using n0 relays.

#[cfg(target_arch = "wasm32")]
use iroh::{endpoint::presets, Endpoint};
#[cfg(target_arch = "wasm32")]
use wasm_bindgen::prelude::*;

/// Mobile remote protocol ALPN shared with the desktop backend.
pub const MOBILE_ALPN: &[u8] = b"velox/mobile/1";

/// Feasibility probe: creates an iroh endpoint and returns its EndpointId string.
#[cfg(target_arch = "wasm32")]
#[wasm_bindgen]
pub async fn probe_endpoint_id() -> Result<String, JsValue> {
    let endpoint = Endpoint::builder(presets::N0)
        .bind()
        .await
        .map_err(|err| JsValue::from_str(&format!("failed to bind iroh endpoint: {err}")))?;
    let id = endpoint.id().to_string();
    endpoint.close().await;
    Ok(id)
}
