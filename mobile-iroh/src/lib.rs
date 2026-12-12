//! Browser-side iroh QUIC client compiled to WebAssembly for Velox Mobile.
//!
//! Exposes [`VeloxIrohClient`] and [`VeloxIrohStream`] on `wasm32` targets while keeping
//! framing and identity helpers reusable and natively testable on the host.

pub mod framing;
pub mod identity;

#[cfg(target_arch = "wasm32")]
mod wasm;

#[cfg(target_arch = "wasm32")]
pub use wasm::{VeloxIrohClient, VeloxIrohStream};

/// Mobile remote protocol ALPN shared with the Velox desktop backend (`src-tauri/src/mobile/protocol.rs`).
pub const MOBILE_ALPN: &[u8] = b"velox/mobile/1";
