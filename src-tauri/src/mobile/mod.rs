//! Velox from the phone: a small web app served by Velox itself and opened on the LAN or remotely over iroh.
//!
//! - `protocol`: wire contract with the mobile app (`src/mobile/protocol.ts`). Leader-owned.
//! - `devices`: paired phones, hashed device tokens, one-time pairing codes, rate limit.
//! - `mirror`: live terminal mirrors fed by the `SessionManager` tap.
//! - `attention`: "needs input" / "finished" detection rules.
//! - `backend`: what the server needs from Velox (trait + Tauri implementation).
//! - `service`: config, lifecycle, connections and the sessions/attention watcher.
//! - `server`: axum HTTP + WebSocket server.

pub mod attention;
pub mod backend;
pub mod devices;
pub mod mirror;
pub mod protocol;
pub mod remote;
pub mod server;
pub mod session;
pub mod service;
