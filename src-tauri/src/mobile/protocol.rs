//! Wire protocol between Velox and the mobile web app (JSON text frames over one WebSocket).
//!
//! CONTRACT (leader-owned, see `velox-worktrees/CONTRATO-RONDA3.md`, "Protocolo móvil"): the
//! mobile client (`src/mobile/protocol.ts`) copies these shapes exactly. Do not change them
//! without the leader's sign-off.

use crate::domain::agent::AgentKind;
use crate::domain::session::SessionStatus;
use serde::{Deserialize, Serialize};

pub const PROTOCOL_VERSION: u32 = 1;
/// Default TCP port of the mobile server (`[mobile] port`).
pub const DEFAULT_MOBILE_PORT: u16 = 43140;
pub const WS_PATH: &str = "/api/mobile/ws";
pub const PAIR_PATH: &str = "/api/mobile/pair";
/// ALPN of the remote (iroh) transport; the wasm client in `mobile-iroh` repeats it.
pub const MOBILE_ALPN: &[u8] = b"velox/mobile/1";
/// Largest frame the PC sends over iroh.
pub const MAX_SERVER_FRAME_BYTES: usize = 4 * 1024 * 1024;
/// Largest client frame accepted (text or binary).
pub const MAX_CLIENT_FRAME_BYTES: usize = 64 * 1024;
/// Upper bound for `sendPrompt.text`, in bytes.
pub const MAX_PROMPT_BYTES: usize = 16 * 1024;
/// Upper bound for one decoded `input` frame, in bytes.
pub const MAX_INPUT_BYTES: usize = 16 * 1024;

/// A local session as the owner's phone sees it. Never includes the full cwd path, env or pid.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MobileSession {
    pub id: String,
    pub title: String,
    pub agent_kind: AgentKind,
    pub active_agent: Option<AgentKind>,
    pub status: SessionStatus,
    /// Basename of the session cwd (e.g. "velox"), never the full path.
    pub folder: String,
    pub summary: Option<String>,
    /// Leader session id from the session graph, if any.
    pub leader_id: Option<String>,
    /// Branch of the session's git worktree (lane I); null until integrated.
    pub worktree_branch: Option<String>,
    pub cols: u16,
    pub rows: u16,
    pub last_active_at: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LaunchPreset {
    pub id: String,
    pub label: String,
    pub agent_kind: AgentKind,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LaunchWorkspace {
    pub name: String,
    pub path: String,
}

/// Why an agent wants the user back.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum AttentionKind {
    NeedsInput,
    Finished,
}

/// Frames sent by Velox to the phone.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum ServerMsg {
    Hello {
        protocol: u32,
        machine_name: String,
    },
    Sessions {
        sessions: Vec<MobileSession>,
    },
    LaunchOptions {
        presets: Vec<LaunchPreset>,
        workspaces: Vec<LaunchWorkspace>,
    },
    Snapshot {
        session_id: String,
        generation: u64,
        end_offset: u64,
        data_b64: String,
        cols: u16,
        rows: u16,
    },
    Output {
        session_id: String,
        generation: u64,
        end_offset: u64,
        data_b64: String,
    },
    Resize {
        session_id: String,
        cols: u16,
        rows: u16,
    },
    SessionGone {
        session_id: String,
    },
    Attention {
        session_id: String,
        kind: AttentionKind,
        title: String,
    },
    Result {
        request_id: String,
        ok: bool,
        error: Option<String>,
        /// Only set on the reply to `createSession`.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        session_id: Option<String>,
    },
    Error {
        message: String,
    },
}

/// Frames sent by the phone to Velox.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum ClientMsg {
    /// Must be the first frame, within 5 s of the upgrade.
    Auth {
        token: String,
    },
    Subscribe {
        session_id: String,
    },
    Unsubscribe {
        session_id: String,
    },
    /// Raw terminal bytes (Ctrl+C, arrows...) written as-is to the PTY.
    Input {
        session_id: String,
        data_b64: String,
    },
    /// Text typed into the agent's input box as one message and submitted (sanitized).
    SendPrompt {
        request_id: String,
        session_id: String,
        text: String,
    },
    Wake {
        request_id: String,
        session_id: String,
    },
    Sleep {
        request_id: String,
        session_id: String,
    },
    CreateSession {
        request_id: String,
        preset_id: String,
        workspace_path: String,
        #[serde(default)]
        title: Option<String>,
    },
}

/// Body of `POST /api/mobile/pair`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PairRequest {
    pub code: String,
    #[serde(default)]
    pub device_name: String,
}

/// `200` reply of `POST /api/mobile/pair`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PairResponse {
    pub token: String,
    pub machine_name: String,
}

/// First frame of an iroh connection (phone -> PC).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum RemoteFirst {
    Pair {
        code: String,
        #[serde(default)]
        device_name: String,
    },
    Auth {
        token: String,
    },
}

/// The single reply to a `pair` frame (PC -> phone).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum RemotePairReply {
    Paired { token: String, machine_name: String },
    /// `code`: "badCode" | "expired" | "rateLimited" | "noPairing".
    PairError { code: String, message: String },
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn roundtrip_server(msg: ServerMsg, expected: serde_json::Value) {
        let value = serde_json::to_value(&msg).unwrap();
        assert_eq!(value, expected);
        assert_eq!(serde_json::from_value::<ServerMsg>(value).unwrap(), msg);
    }

    fn roundtrip_client(raw: serde_json::Value, expected: ClientMsg) {
        let parsed: ClientMsg = serde_json::from_value(raw.clone()).unwrap();
        assert_eq!(parsed, expected);
        assert_eq!(serde_json::to_value(&parsed).unwrap(), raw);
    }

    #[test]
    fn remote_first_frames_match_contract() {
        let pair: RemoteFirst =
            serde_json::from_value(json!({"type":"pair","code":"K7Q2M9XR","deviceName":"Pixel"})).unwrap();
        assert_eq!(pair, RemoteFirst::Pair { code: "K7Q2M9XR".into(), device_name: "Pixel".into() });
        let auth: RemoteFirst = serde_json::from_value(json!({"type":"auth","token":"ab"})).unwrap();
        assert_eq!(auth, RemoteFirst::Auth { token: "ab".into() });
        assert_eq!(
            serde_json::to_value(RemotePairReply::PairError { code: "badCode".into(), message: "x".into() }).unwrap(),
            json!({"type":"pairError","code":"badCode","message":"x"})
        );
        assert_eq!(
            serde_json::to_value(RemotePairReply::Paired { token: "t".into(), machine_name: "PC".into() }).unwrap(),
            json!({"type":"paired","token":"t","machineName":"PC"})
        );
    }

    #[test]
    fn client_frames_match_contract() {
        roundtrip_client(
            json!({"type":"auth","token":"ab"}),
            ClientMsg::Auth { token: "ab".into() },
        );
        roundtrip_client(
            json!({"type":"subscribe","sessionId":"s1"}),
            ClientMsg::Subscribe { session_id: "s1".into() },
        );
        roundtrip_client(
            json!({"type":"unsubscribe","sessionId":"s1"}),
            ClientMsg::Unsubscribe { session_id: "s1".into() },
        );
        roundtrip_client(
            json!({"type":"input","sessionId":"s1","dataB64":"Aw=="}),
            ClientMsg::Input {
                session_id: "s1".into(),
                data_b64: "Aw==".into(),
            },
        );
        roundtrip_client(
            json!({"type":"sendPrompt","requestId":"r1","sessionId":"s1","text":"corre los tests"}),
            ClientMsg::SendPrompt {
                request_id: "r1".into(),
                session_id: "s1".into(),
                text: "corre los tests".into(),
            },
        );
        roundtrip_client(
            json!({"type":"wake","requestId":"r2","sessionId":"s1"}),
            ClientMsg::Wake {
                request_id: "r2".into(),
                session_id: "s1".into(),
            },
        );
        roundtrip_client(
            json!({"type":"sleep","requestId":"r3","sessionId":"s1"}),
            ClientMsg::Sleep {
                request_id: "r3".into(),
                session_id: "s1".into(),
            },
        );
        roundtrip_client(
            json!({"type":"createSession","requestId":"r4","presetId":"claude","workspacePath":"C:\\x\\velox","title":null}),
            ClientMsg::CreateSession {
                request_id: "r4".into(),
                preset_id: "claude".into(),
                workspace_path: "C:\\x\\velox".into(),
                title: None,
            },
        );
        // `title` may be omitted entirely.
        let no_title: ClientMsg = serde_json::from_value(
            json!({"type":"createSession","requestId":"r4","presetId":"claude","workspacePath":"C:\\x"}),
        )
        .unwrap();
        assert!(matches!(no_title, ClientMsg::CreateSession { title: None, .. }));
    }

    #[test]
    fn server_frames_match_contract() {
        roundtrip_server(
            ServerMsg::Hello {
                protocol: 1,
                machine_name: "PC-DIP".into(),
            },
            json!({"type":"hello","protocol":1,"machineName":"PC-DIP"}),
        );
        roundtrip_server(
            ServerMsg::LaunchOptions {
                presets: vec![LaunchPreset {
                    id: "claude".into(),
                    label: "Claude Code".into(),
                    agent_kind: AgentKind::Claude,
                }],
                workspaces: vec![LaunchWorkspace {
                    name: "velox".into(),
                    path: "C:\\x\\velox".into(),
                }],
            },
            json!({"type":"launchOptions","presets":[{"id":"claude","label":"Claude Code","agentKind":"claude"}],"workspaces":[{"name":"velox","path":"C:\\x\\velox"}]}),
        );
        roundtrip_server(
            ServerMsg::Snapshot {
                session_id: "s1".into(),
                generation: 3,
                end_offset: 12345,
                data_b64: "aGk=".into(),
                cols: 120,
                rows: 40,
            },
            json!({"type":"snapshot","sessionId":"s1","generation":3,"endOffset":12345,"dataB64":"aGk=","cols":120,"rows":40}),
        );
        roundtrip_server(
            ServerMsg::Output {
                session_id: "s1".into(),
                generation: 3,
                end_offset: 12400,
                data_b64: "aGk=".into(),
            },
            json!({"type":"output","sessionId":"s1","generation":3,"endOffset":12400,"dataB64":"aGk="}),
        );
        roundtrip_server(
            ServerMsg::Resize {
                session_id: "s1".into(),
                cols: 120,
                rows: 40,
            },
            json!({"type":"resize","sessionId":"s1","cols":120,"rows":40}),
        );
        roundtrip_server(
            ServerMsg::SessionGone {
                session_id: "s1".into(),
            },
            json!({"type":"sessionGone","sessionId":"s1"}),
        );
        roundtrip_server(
            ServerMsg::Attention {
                session_id: "s1".into(),
                kind: AttentionKind::NeedsInput,
                title: "srdip #2".into(),
            },
            json!({"type":"attention","sessionId":"s1","kind":"needsInput","title":"srdip #2"}),
        );
        roundtrip_server(
            ServerMsg::Attention {
                session_id: "s1".into(),
                kind: AttentionKind::Finished,
                title: "t".into(),
            },
            json!({"type":"attention","sessionId":"s1","kind":"finished","title":"t"}),
        );
        roundtrip_server(
            ServerMsg::Result {
                request_id: "r4".into(),
                ok: true,
                error: None,
                session_id: Some("new".into()),
            },
            json!({"type":"result","requestId":"r4","ok":true,"error":null,"sessionId":"new"}),
        );
        roundtrip_server(
            ServerMsg::Result {
                request_id: "r1".into(),
                ok: false,
                error: Some("nope".into()),
                session_id: None,
            },
            json!({"type":"result","requestId":"r1","ok":false,"error":"nope"}),
        );
        roundtrip_server(
            ServerMsg::Error {
                message: "x".into(),
            },
            json!({"type":"error","message":"x"}),
        );
    }

    #[test]
    fn sessions_frame_matches_contract() {
        roundtrip_server(
            ServerMsg::Sessions {
                sessions: vec![MobileSession {
                    id: "s1".into(),
                    title: "srdip #2".into(),
                    agent_kind: AgentKind::Claude,
                    active_agent: None,
                    status: SessionStatus::Running,
                    folder: "velox".into(),
                    summary: Some("Edit src/team/hub.rs".into()),
                    leader_id: None,
                    worktree_branch: None,
                    cols: 120,
                    rows: 40,
                    last_active_at: "2026-12-11T15:04:05Z".into(),
                }],
            },
            json!({"type":"sessions","sessions":[{
                "id":"s1","title":"srdip #2","agentKind":"claude","activeAgent":null,
                "status":"running","folder":"velox","summary":"Edit src/team/hub.rs",
                "leaderId":null,"worktreeBranch":null,"cols":120,"rows":40,
                "lastActiveAt":"2026-12-11T15:04:05Z"
            }]}),
        );
    }

    #[test]
    fn pair_bodies_match_contract() {
        let req: PairRequest =
            serde_json::from_value(json!({"code":"K7Q2M9XR","deviceName":"iPhone de Dip"})).unwrap();
        assert_eq!(req.code, "K7Q2M9XR");
        assert_eq!(req.device_name, "iPhone de Dip");
        assert_eq!(
            serde_json::to_value(PairResponse {
                token: "ab".into(),
                machine_name: "PC-DIP".into()
            })
            .unwrap(),
            json!({"token":"ab","machineName":"PC-DIP"})
        );
    }
}
