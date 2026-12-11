use crate::domain::config::velox_config_dir;
use crate::domain::error::{VeloxError, VeloxResult};
use crate::domain::session::{McpGatewayMode, McpGatewaySnapshot};
use crate::mcp::share::{self, DetectedMcpServer, McpShareState, SharePaths};
use crate::AppState;
use std::path::PathBuf;
use tauri::{AppHandle, Emitter, State};

#[tauri::command]
pub async fn get_mcp_status(state: State<'_, AppState>) -> VeloxResult<McpGatewaySnapshot> {
    Ok(state.mcp.snapshot().await)
}

#[tauri::command]
pub async fn sleep_mcp_backend(
    app: AppHandle,
    state: State<'_, AppState>,
    name: String,
) -> VeloxResult<McpGatewaySnapshot> {
    let snapshot = state.mcp.sleep_backend(&name).await?;
    let _ = app.emit("mcp-updated", snapshot.clone());
    Ok(snapshot)
}

#[tauri::command]
pub async fn sleep_all_mcps(
    app: AppHandle,
    state: State<'_, AppState>,
) -> VeloxResult<McpGatewaySnapshot> {
    let snapshot = state.mcp.sleep_all().await?;
    let _ = app.emit("mcp-updated", snapshot.clone());
    Ok(snapshot)
}

/// Stdio MCP servers found in the Claude Code configs, local or shared through the gateway.
#[tauri::command]
pub async fn list_stdio_mcp_servers(
    state: State<'_, AppState>,
) -> VeloxResult<Vec<DetectedMcpServer>> {
    detected_with_ram(&state, share_paths(&state)?).await
}

/// Explicit user action: run `name` from `config_path` once, behind the gateway.
#[tauri::command]
pub async fn share_stdio_mcp_server(
    app: AppHandle,
    state: State<'_, AppState>,
    config_path: String,
    name: String,
) -> VeloxResult<Vec<DetectedMcpServer>> {
    if state.mcp.mode().await != McpGatewayMode::Embedded {
        return Err(VeloxError::Mcp(
            "The Velox gateway is not running in this window, so it cannot serve shared MCP servers"
                .to_string(),
        ));
    }
    let paths = share_paths(&state)?;
    let job_paths = paths.clone();
    tokio::task::spawn_blocking(move || {
        share::share_server(&job_paths, &PathBuf::from(config_path), &name)
    })
    .await
    .map_err(|e| VeloxError::Mcp(e.to_string()))??;
    let snapshot = state.mcp.reload_backends().await?;
    let _ = app.emit("mcp-updated", snapshot);
    detected_with_ram(&state, paths).await
}

/// Explicit user action: put the original agent config entry back.
#[tauri::command]
pub async fn restore_stdio_mcp_server(
    app: AppHandle,
    state: State<'_, AppState>,
    config_path: String,
    name: String,
) -> VeloxResult<Vec<DetectedMcpServer>> {
    let paths = share_paths(&state)?;
    let job_paths = paths.clone();
    tokio::task::spawn_blocking(move || {
        share::restore_server(&job_paths, &PathBuf::from(config_path), &name)
    })
    .await
    .map_err(|e| VeloxError::Mcp(e.to_string()))??;
    let snapshot = state.mcp.reload_backends().await?;
    let _ = app.emit("mcp-updated", snapshot);
    detected_with_ram(&state, paths).await
}

fn share_paths(state: &AppState) -> VeloxResult<SharePaths> {
    let home = dirs::home_dir()
        .ok_or_else(|| VeloxError::Config("Home directory not found".to_string()))?;
    Ok(SharePaths {
        home,
        backends_path: state.mcp.backends_path().to_path_buf(),
        registry_path: velox_config_dir().join("mcp-shared.json"),
        gateway_port: state.mcp.port(),
    })
}

async fn detected_with_ram(
    state: &AppState,
    paths: SharePaths,
) -> VeloxResult<Vec<DetectedMcpServer>> {
    let snapshot = state.mcp.snapshot().await;
    let gateway_pids = state.mcp.backend_pids().await;
    let mut servers = tokio::task::spawn_blocking(move || -> VeloxResult<_> {
        let mut servers = share::detect_servers(&paths)?;
        if servers.iter().any(|s| s.state == McpShareState::Local) {
            let processes = share::snapshot_processes();
            share::estimate_memory(&mut servers, &processes, &gateway_pids);
        }
        Ok(servers)
    })
    .await
    .map_err(|e| VeloxError::Mcp(e.to_string()))??;

    // A shared server runs once, inside the gateway.
    for server in servers
        .iter_mut()
        .filter(|s| s.state == McpShareState::Shared)
    {
        if let Some(b) = snapshot
            .backends
            .iter()
            .find(|b| server.backend.as_deref() == Some(b.name.as_str()))
        {
            server.running_instances = usize::from(b.running);
            server.memory_mb = b.memory_mb;
        }
    }
    Ok(servers)
}
