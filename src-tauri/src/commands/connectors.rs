//! IPC for connectors (lane K). Secret values arrive only in `enable_connector` /
//! `test_connector` arguments and are never sent back, logged or written to disk.

use crate::connectors::catalog::FieldValues;
use crate::connectors::manager::{
    self, ConnectorPaths, ConnectorRuntime, ConnectorsOverview, DisableOutcome, EnableOutcome,
};
use crate::connectors::secrets::system_store;
use crate::domain::config::velox_config_dir;
use crate::domain::error::{VeloxError, VeloxResult};
use crate::domain::session::{McpGatewayMode, McpGatewaySnapshot};
use crate::mcp::backend::StdioMcpBackend;
use crate::AppState;
use serde::Serialize;
use serde_json::{json, Value};
use std::time::Duration;
use tauri::{AppHandle, Emitter, State};

fn connector_paths(state: &AppState) -> VeloxResult<ConnectorPaths> {
    let home = dirs::home_dir()
        .ok_or_else(|| VeloxError::Config("Home directory not found".to_string()))?;
    Ok(ConnectorPaths {
        home,
        backends_path: state.mcp.backends_path().to_path_buf(),
        registry_path: velox_config_dir().join("connectors.json"),
        gateway_port: state.mcp.port(),
    })
}

fn runtime_lookup(snapshot: &McpGatewaySnapshot) -> impl Fn(&str) -> Option<ConnectorRuntime> + '_ {
    move |backend: &str| {
        snapshot
            .backends
            .iter()
            .find(|b| b.name == backend)
            .map(|b| ConnectorRuntime {
                running: b.running,
                memory_mb: b.memory_mb,
                last_used_at: b.last_used_at.clone(),
            })
    }
}

async fn overview(state: &AppState) -> VeloxResult<ConnectorsOverview> {
    let paths = connector_paths(state)?;
    let snapshot = state.mcp.snapshot().await;
    tokio::task::spawn_blocking(move || {
        manager::list(&paths, system_store(), &runtime_lookup(&snapshot))
    })
    .await
    .map_err(|e| VeloxError::Mcp(e.to_string()))?
}

async fn require_embedded_gateway(state: &AppState) -> VeloxResult<()> {
    if state.mcp.mode().await != McpGatewayMode::Embedded {
        return Err(VeloxError::Mcp(
            "The Velox MCP gateway is not running in this window, so it cannot serve connectors"
                .to_string(),
        ));
    }
    Ok(())
}

/// Catalog + state of every connector, the agent configs found, and the gateway port.
#[tauri::command]
pub async fn list_connectors(state: State<'_, AppState>) -> VeloxResult<ConnectorsOverview> {
    overview(&state).await
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EnableConnectorResult {
    pub outcome: EnableOutcome,
    pub overview: ConnectorsOverview,
}

/// Explicit user action: store secrets, add the backend, register it in `targets`.
#[tauri::command]
pub async fn enable_connector(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
    fields: FieldValues,
    targets: Vec<String>,
) -> VeloxResult<EnableConnectorResult> {
    require_embedded_gateway(&state).await?;
    let paths = connector_paths(&state)?;
    let outcome = tokio::task::spawn_blocking(move || {
        manager::enable(&paths, system_store(), &id, &fields, &targets)
    })
    .await
    .map_err(|e| VeloxError::Mcp(e.to_string()))??;
    let snapshot = state.mcp.reload_backends().await?;
    let _ = app.emit("mcp-updated", snapshot);
    Ok(EnableConnectorResult {
        outcome,
        overview: overview(&state).await?,
    })
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DisableConnectorResult {
    pub outcome: DisableOutcome,
    pub overview: ConnectorsOverview,
}

/// Explicit user action: undo everything `enable_connector` wrote.
#[tauri::command]
pub async fn disable_connector(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
    remove_secrets: bool,
) -> VeloxResult<DisableConnectorResult> {
    let paths = connector_paths(&state)?;
    let outcome = tokio::task::spawn_blocking(move || {
        manager::disable(&paths, system_store(), &id, remove_secrets)
    })
    .await
    .map_err(|e| VeloxError::Mcp(e.to_string()))??;
    let snapshot = state.mcp.reload_backends().await?;
    let _ = app.emit("mcp-updated", snapshot);
    Ok(DisableConnectorResult {
        outcome,
        overview: overview(&state).await?,
    })
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectorTestResult {
    pub tool_count: usize,
    pub tools: Vec<String>,
}

/// `tools/list` against the connector. With `fields` (the dialog, before connecting) it runs a
/// throwaway copy with those values held in memory only; without them it asks the gateway.
#[tauri::command]
pub async fn test_connector(
    state: State<'_, AppState>,
    id: String,
    fields: Option<FieldValues>,
) -> VeloxResult<ConnectorTestResult> {
    let paths = connector_paths(&state)?;
    let request = json!({ "jsonrpc": "2.0", "id": 1, "method": "tools/list", "params": {} });

    let lookup_paths = paths.clone();
    let lookup_id = id.clone();
    let (entry, enabled_backend) = tokio::task::spawn_blocking(move || -> VeloxResult<_> {
        let entry = manager::catalog_entry(&lookup_paths, &lookup_id)?;
        let registry = manager::load_registry(&lookup_paths.registry_path)?;
        Ok((entry, registry.connectors.get(&lookup_id).map(|r| r.backend.clone())))
    })
    .await
    .map_err(|e| VeloxError::Mcp(e.to_string()))??;

    let response = match (fields, enabled_backend) {
        (None, Some(backend)) => {
            require_embedded_gateway(&state).await?;
            with_timeout(Duration::from_secs(330), state.mcp.call_backend(&backend, request)).await?
        }
        (fields, _) => {
            let values = fields.unwrap_or_default();
            let cfg_entry = entry.clone();
            let config = tokio::task::spawn_blocking(move || {
                manager::reveal_for_test(&cfg_entry, &values, system_store())
            })
            .await
            .map_err(|e| VeloxError::Mcp(e.to_string()))??;
            let limit = Duration::from_millis(config.timeout_ms + 10_000);
            let backend = StdioMcpBackend::new_with_schema_cache(
                format!("{}-test", entry.id),
                config,
                &Default::default(),
                None,
            );
            let result = with_timeout(limit, backend.handle_jsonrpc(request)).await;
            backend.sleep().await;
            result?
        }
    };
    parse_tools(response)
}

/// Phase 2: adds a user-defined connector (disconnected). Returns its id.
#[tauri::command]
pub async fn add_custom_connector(
    state: State<'_, AppState>,
    def: crate::connectors::custom::CustomConnectorDef,
) -> VeloxResult<String> {
    let paths = connector_paths(&state)?;
    tokio::task::spawn_blocking(move || crate::connectors::custom::add_custom(&paths, &def))
        .await
        .map_err(|e| VeloxError::Mcp(e.to_string()))?
}

/// Removes a custom connector that is not connected (and its saved secrets).
#[tauri::command]
pub async fn remove_custom_connector(
    state: State<'_, AppState>,
    id: String,
) -> VeloxResult<ConnectorsOverview> {
    let paths = connector_paths(&state)?;
    tokio::task::spawn_blocking(move || {
        crate::connectors::custom::remove_custom(&paths, system_store(), &id)
    })
    .await
    .map_err(|e| VeloxError::Mcp(e.to_string()))??;
    overview(&state).await
}

/// MCP servers already in the Claude Code configs (names and commands, never env values).
#[tauri::command]
pub async fn list_import_candidates(
    state: State<'_, AppState>,
) -> VeloxResult<Vec<crate::connectors::custom::ImportCandidate>> {
    let paths = connector_paths(&state)?;
    tokio::task::spawn_blocking(move || crate::connectors::custom::import_candidates(&paths))
        .await
        .map_err(|e| VeloxError::Mcp(e.to_string()))?
}

/// Explicit user action: turn a Claude Code MCP entry into a connector. Returns its id.
#[tauri::command]
pub async fn import_claude_mcp(
    state: State<'_, AppState>,
    config_path: String,
    name: String,
) -> VeloxResult<String> {
    let paths = connector_paths(&state)?;
    tokio::task::spawn_blocking(move || {
        crate::connectors::custom::import_from_claude(
            &paths,
            system_store(),
            std::path::Path::new(&config_path),
            &name,
        )
    })
    .await
    .map_err(|e| VeloxError::Mcp(e.to_string()))?
}

/// Opens a connector's documentation (`link` = "docs") or a field's "where do I get it?" page
/// (`link` = field key) in the default browser. Only https URLs from the catalog are opened.
#[tauri::command]
pub async fn open_connector_link(
    state: State<'_, AppState>,
    id: String,
    link: String,
) -> VeloxResult<()> {
    let paths = connector_paths(&state)?;
    tokio::task::spawn_blocking(move || -> VeloxResult<()> {
        let entry = manager::catalog_entry(&paths, &id)?;
        let url = if link == "docs" {
            entry.docs_url.clone()
        } else {
            entry
                .fields
                .iter()
                .find(|f| f.key == link)
                .and_then(|f| f.help_url.clone())
        }
        .ok_or_else(|| VeloxError::InvalidInput(format!("No link '{link}' for {id}")))?;
        let safe = url.starts_with("https://")
            && !url.contains(|c: char| c.is_whitespace() || c == '"' || c == '^' || c == '&');
        if !safe {
            return Err(VeloxError::InvalidInput("Refusing to open a non-https link".to_string()));
        }
        // explorer.exe hands a URL to the default browser without going through a shell.
        std::process::Command::new("explorer.exe").arg(&url).spawn()?;
        Ok(())
    })
    .await
    .map_err(|e| VeloxError::Mcp(e.to_string()))?
}

async fn with_timeout<F>(limit: Duration, fut: F) -> VeloxResult<Option<Value>>
where
    F: std::future::Future<Output = VeloxResult<Option<Value>>>,
{
    tokio::time::timeout(limit, fut)
        .await
        .map_err(|_| VeloxError::Mcp("The connector did not answer in time".to_string()))?
}

fn parse_tools(response: Option<Value>) -> VeloxResult<ConnectorTestResult> {
    let response =
        response.ok_or_else(|| VeloxError::Mcp("The connector sent no answer".to_string()))?;
    if let Some(err) = response.get("error") {
        let msg = err
            .get("message")
            .and_then(Value::as_str)
            .unwrap_or("unknown error");
        return Err(VeloxError::Mcp(msg.to_string()));
    }
    let tools: Vec<String> = response
        .get("result")
        .and_then(|r| r.get("tools"))
        .and_then(Value::as_array)
        .map(|a| {
            a.iter()
                .filter_map(|t| t.get("name").and_then(Value::as_str).map(str::to_string))
                .collect()
        })
        .unwrap_or_default();
    Ok(ConnectorTestResult {
        tool_count: tools.len(),
        tools,
    })
}
