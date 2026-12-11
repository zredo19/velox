//! Velox Online: share live sessions with teammates over native `iroh` P2P QUIC and route task
//! requests between agents on different machines. Design: `docs/online/PLAN.md`.

pub mod api;
pub mod client;
pub mod delivery;
pub mod graph;
pub mod framing;
pub mod hub;
pub mod identity;
pub mod mcp;
pub mod protocol;
pub mod server;
pub mod summary;
