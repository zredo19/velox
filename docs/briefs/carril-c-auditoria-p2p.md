# Carril C (Parte 2) — Auditoría solo lectura del P2P (`iroh` 1.6)

- **Alcance revisado:** commit `9493b4e` (reemplazo de Tailscale por `iroh` 1.6), `src-tauri/src/team/` (`identity.rs`, `framing.rs`, `protocol.rs`, `server.rs`, `client.rs`, `hub.rs`, `api.rs`, `delivery.rs`, `summary.rs`, `mcp.rs`, `mod.rs`), `src-tauri/src/commands/{team,system}.rs`, `src-tauri/src/domain/config.rs`, `src-tauri/src/lib.rs`, `src/lib/teamInvite.ts`, `src/hooks/useTeam.ts`, `src/components/team/{TeamSettingsSection,TeamSidebarSection,RemoteTerminalPane}.tsx` y `src/components/SettingsModal.tsx`.
- **Restricción cumplida:** auditoría estrictamente de solo lectura; no se editó ningún archivo de `src-tauri/` ni de `src/components/team/`.

## Resumen ejecutivo

La base criptográfica del reemplazo de Tailscale es sólida en su diseño central:
- Identidad Ed25519 persistente en `team.key` que no cruza IPC ni entra en `config.toml` ni en los logs.
- TLS 1.3 mutuo con allowlist por `EndpointId` verificada antes de `accept_bi()` (`401`) y revocación en caliente (`403`).
- `framing.rs` valida `len == 0 || len > max_bytes` **antes** de reservar memoria.
- No hay `.unwrap()`/`.expect()` peligrosos en código de producción dentro de `src-tauri/src/team/` (solo 2 `.expect("just initialized")` matemáticamente infalibles en `hub.rs:3306, 3380`; todos los `Mutex`/`RwLock` usan `.unwrap_or_else(|e| e.into_inner())`).

Sin embargo, la auditoría encontró **6 hallazgos confirmados de severidad alta**, **6 de severidad media**, **1 de severidad baja** y **4 hallazgos sospechosos**. Destacan dos crashes remotos/locales inmediatos (`panic = "abort"` en `Cargo.toml:69`):
1. Un slice UTF-8 sin comprobar frontera de carácter en `identity.rs:160` que tumba `velox.exe` (incluso en loop de arranque si queda en `config.toml`).
2. `cols`/`rows` sin tope superior en `compact_snapshot_bytes` (`hub.rs:3820-3828`) alimentado directamente desde la red (`client.rs:671-686, 828-839`), lo que permite provocar un OOM (>100 GB) con un frame de ~45 KiB.

---

## Resultado de tests de Rust (`team`)

Comando ejecutado:
```powershell
$env:CARGO_TARGET_DIR="D:\Workspace\velox\src-tauri\target-lanes"; cargo +stable-x86_64-pc-windows-gnu test --manifest-path src-tauri/Cargo.toml team
```

Resultados observados (**54 passed, 0 failed** en total):
- **Unitarios (`velox_lib`, filtro `team`):** `ok. 40 passed; 0 failed; 0 ignored; 138 filtered out` (`0.52 s`) — cubre `team::client`, `team::delivery`, `team::framing`, `team::hub::render_tests`, `team::identity`, `team::mcp`, `team::protocol`, `team::summary` y `domain::config::tests::workspaces_round_trip_with_team_peers_and_legacy_configs`.
- **Integración (`tests/team_tests.rs`, ejecutado directamente sobre el binario compilado `team_tests-f694d56900a65f34.exe` porque el filtro nominal `team` de `cargo test team` dejó `14 filtered out`):** `ok. 14 passed; 0 failed; 0 ignored` (`3.43 s`) — todos los tests de handshake, allowlist, mirror/caché caliente, reconexión loopback, revocación `403`, rate limit `20/min`, mensajería local y Control total mutuo pasaron.
- **Nota de cobertura:** toda la suite de integración corre en perfil `LocalTest` (`RelayMode::Disabled`, loopback + `MemoryLookup`), por lo que caída/recuperación de relay real, cambios de red/suspensión, framing slowloris, `cols`/`rows` extremos y el panic UTF-8 en `strip_ascii_prefix` no están cubiertos aún por tests automatizados.

---

## Hallazgos confirmados

### [ALTA-1] Panic / abort del proceso por slice UTF-8 sin validar en `strip_ascii_prefix`

- **Ubicación:** `src-tauri/src/team/identity.rs:159-165` (llamado desde `identity.rs:118`, `hub.rs:190`, `hub.rs:1290`, `client.rs:388`; perfil release con `panic = "abort"` en `src-tauri/Cargo.toml:69`).
- **Escenario concreto que lo rompe:**
  ```rust
  if s.len() >= prefix.len() && s[..prefix.len()].eq_ignore_ascii_case(prefix)
  ```
  `INVITE_SCHEME` (`"velox://"`) tiene longitud 8 bytes. Si `endpointId` contiene un carácter UTF-8 multibyte que cruza el índice de byte 8 (por ejemplo `"1234567ñ"` donde `'ñ'` ocupa los bytes `7..9`, o `"a🎉🚀"` donde `'🚀'` ocupa `5..9`), `s[..8]` entra en pánico (`byte index 8 is not a char boundary`). Como `velox.exe` compila con `panic = "abort"` y `parse_peer_input` se invoca en `build_snapshot` (`hub.rs:190`), `resolve_allowed_peer_by_id` (`hub.rs:1290`) y `PeerClient::run_loop` (`client.rs:388`), guardar un valor así en `config.toml` (edición manual o vía IPC `update_config` sin validación backend) **aborta el proceso completo y produce un crash-loop al abrir Velox**, matando todas las sesiones abiertas.
- **Arreglo propuesto:**
  Comparar a nivel de bytes o comprobar `is_char_boundary`:
  ```rust
  fn strip_ascii_prefix<'a>(s: &'a str, prefix: &str) -> Option<&'a str> {
      let head = s.as_bytes().get(..prefix.len())?;
      if head.eq_ignore_ascii_case(prefix.as_bytes()) {
          Some(&s[prefix.len()..]) // seguro: prefix es ASCII puro y coincidió byte a byte
      } else {
          None
      }
  }
  ```
  Añadir test unitario en `identity.rs` con `"1234567ñ"` y `"a🎉🚀"`, y validar `endpoint_id` en el backend dentro de `commands/system.rs:update_config`.

---

### [ALTA-2] OOM remoto inmediato en cliente por `cols`/`rows` sin límite superior en `compact_snapshot_bytes`

- **Ubicación:** `src-tauri/src/team/hub.rs:3820-3828` y `src-tauri/src/team/client.rs:671-686, 815-839` (y `hub.rs:3888-3891`).
- **Escenario concreto que lo rompe:**
  En `client.rs:671-686`, al recibir `ServerMsg::Snapshot` con >32 KiB decodificados, el cliente pasa `cols` y `rows` (`u16` sin validar, hasta `65535 × 65535`) directamente a `compact_snapshot_bytes(&raw, cols, rows)` (y también tras `ServerMsg::Resize` en `client.rs:835-837` seguido de compactación de `Output` en `client.rs:815`).
  En `hub.rs:3820-3828`:
  ```rust
  let safe_cols = cols.max(10);
  let safe_rows = rows.max(2);
  let mut parser = vt100::Parser::new(safe_rows, safe_cols, COMPACT_SCROLLBACK_ROWS);
  ```
  Solo existe cota inferior, **no cota superior**. Un peer en la allowlist (o comprometido) envía un único frame JSON de ~45 KiB (`ServerMsg::Snapshot` con `cols: 65535, rows: 65535` y 33 KiB de datos). `vt100::Parser::new(65535, 65535, 150)` intenta asignar una grilla de ~4.294 millones de celdas (>100 GB de RAM), provocando un **abort inmediato por OOM** en el proceso del cliente (y de pasar a UI, también congelaría xterm en `RemoteTerminalPane.tsx`).
- **Arreglo propuesto:**
  Acotar `cols` y `rows` con límites superiores razonables (ej. `cols.clamp(10, 500)` y `rows.clamp(2, 200)`) en `compact_snapshot_bytes`, en `render_session_text_from_bytes` (`hub.rs:3888-3889`), y en `client.rs` al recibir `ServerMsg::Snapshot` y `ServerMsg::Resize` antes de cachear o emitir eventos al WebView.

---

### [ALTA-3] El servidor no exige `ClientMsg::Hello` antes de operar: Control total invisible y omisión del corte en `sync_inbound_full_control`

- **Ubicación:** `src-tauri/src/team/server.rs:118-240` y `src-tauri/src/team/hub.rs:1351-1369, 1460, 1551-1583, 3458-3498`.
- **Escenario concreto que lo rompe:**
  1. **Omitir `ClientMsg::Hello`:** En `server.rs:118-135`, nada más completarse `accept_bi()`, el servidor registra la conexión (`peer_name: None`, `hub.rs:1460`) y envía de inmediato `ServerMsg::Hello`, `FullControl` y `Sessions` (metadatos y resúmenes) **antes** de recibir `ClientMsg::Hello` o verificar `PROTOCOL_VERSION`. En el loop `server.rs:172-240` no existe ningún flag `hello_received` ni timeout de handshake para `Hello`.
     Un peer en allowlist con `full_control = true` en el host puede omitir `ClientMsg::Hello`, enviar directamente `ClientMsg::FullControl { enabled: true }` (`hub.rs:1565`) y luego `Subscribe`, `ReadRequest`, `TaskRequest` o `TerminalInput`:
     - `is_conn_mutual_full_control(conn_id)` (`hub.rs:1351-1360`) devuelve `true` aunque `peer_name` sea `None` -> ejecuta teclas crudas en el PTY y entrega tareas autoaprobadas.
     - `build_snapshot` (`hub.rs:3463-3467`) filtra por `c.peer_name.as_ref()` -> el peer es **totalmente invisible** en `watchers` y en `full_control_peers`.
     - Si el host desactiva luego Control total, `sync_inbound_full_control` (`hub.rs:1368`) filtra `.filter(|(_, c)| c.peer_name.is_some())`, **saltándose esta conexión**: no corta suscripciones a sesiones dormidas (`drop_sleeping_subs_for_conn`) ni notifica `FullControl { enabled: false }`.
  2. **Desincronización asimétrica de Control total en UI (`hub.rs:3489-3495`):** Si un peer tiene conexión saliente activa donde anuncia `ServerMsg::Hello { full_control: false }` (`st.online = true, st.remote_full_control = false`), pero en la conexión entrante hacia nuestro servidor envía `ClientMsg::Hello { full_control: true }` (`inbound_remote_fc = true`), `build_snapshot` toma solo `st.remote_full_control` (`false`) e ignora `inbound_remote_fc`. La UI del host muestra Control total como **inactivo** (`full_control_peers` vacío), mientras `is_conn_mutual_full_control` en el servidor evalúa `true` y acepta `TerminalInput` y tareas automáticas.
- **Arreglo propuesto:**
  - En `server.rs`, leer el primer frame con `tokio::time::timeout(HANDSHAKE_TIMEOUT, read_frame::<ClientMsg>(...))` **antes** de llamar a `register_connection` y antes de enviar `ServerMsg::Sessions`. Exigir `ClientMsg::Hello { protocol: PROTOCOL_VERSION, .. }`; rechazar y cerrar ante cualquier otro mensaje inicial o ante un segundo `Hello`.
  - No depender de `c.peer_name.is_some()` en `sync_inbound_full_control` ni en `build_snapshot` (usar `verified_peer` como fallback garantizado).
  - En `build_snapshot` (`hub.rs:3489-3495`), evaluar `remote_full_control` incluyendo `inbound_remote_fc` (o separar claramente control entrante vs saliente) para que nunca exista Control total activo en el servidor oculto a la UI.

---

### [ALTA-4] Deadlock / cuelgue al revocar un peer (`403`) si `writer_task` se bloquea en `write_frame`

- **Ubicación:** `src-tauri/src/team/server.rs:153-160, 265-270` (y `server.rs:52-57`).
- **Escenario concreto que lo rompe:**
  En `server.rs:153` y en el drenado `while let Ok(next_msg) = rx.try_recv()` (`server.rs:156-160`), `writer_task` hace `.await` sobre `write_frame` **fuera de `tokio::select!`**, sin escuchar `writer_revoke` ni `writer_shutdown`.
  Además, al salir del loop lector (por ejemplo al revocar al peer vía `apply_config` -> `revoke_tx.send(true)`), `handle_incoming` ejecuta:
  ```rust
  hub.unregister_connection(conn_id);
  drop(tx);
  let _ = writer_task.await; // <-- BLOQUEA ANTES DE CERRAR conn
  if let Some((code, reason)) = close_code {
      conn.close(VarInt::from_u32(code), reason);
  }
  ```
  Si el peer dejó de leer su `RecvStream` QUIC mientras recibía salida PTY (llenando la ventana de control de flujo QUIC), `writer_task` queda bloqueado indefinidamente en `send.write_all(...)`. Como `writer_task.await` está **antes** de `conn.close(403, b"peer revoked")`, `conn.close` nunca llega a ejecutarse, la conexión revocada sigue abierta y ambas tareas se cuelgan (en `client.rs:577-578, 622-623` el orden sí es correcto: `conn.close` va antes de `writer_task.await`). Durante shutdown del servidor, `JoinSet::drop` tras 2 s aborta `handle_incoming`, pero deja huérfana la `writer_task` spawneada aparte (`server.rs:141`).
- **Arreglo propuesto:**
  1. En `server.rs:265-270`, cerrar `conn.close(...)` **antes** de esperar a `writer_task` (cuando sea revocación/shutdown/error) o acotar `writer_task.await` con timeout + `writer_task.abort()`.
  2. Dentro de `writer_task`, envolver `write_frame` en `tokio::select!` con `writer_revoke.changed()`, `writer_shutdown.changed()` y un timeout de escritura (p. ej. 10 s), evitando además que el `while let Ok(next_msg) = rx.try_recv()` bloquee sin revisar señales de cancelación.

---

### [ALTA-5] `handle_remote_task_update` ignora `_peer_name` y permite manipular tickets ajenos o `Incoming`; `TaskRequest` sin validar ni deduplicar `request_id`

- **Ubicación:** `src-tauri/src/team/hub.rs:2467-2480, 2579-2593, 1774-1901`.
- **Escenario concreto que lo rompe:**
  En `hub.rs:2469`, `handle_remote_task_update` ignora el parámetro `_peer_name` y delega en `update_ticket_state(&request_id, state, message)`, que busca el primer ticket con igual `request_id` sin verificar dirección (`Outgoing`), propietario (`ticket.peer == Some(peer_name)`) ni si el ticket ya está en estado terminal.
  Además, `handle_incoming_task` (`hub.rs:1774-1901`) acepta cualquier `request_id` (vacío, duplicado o de casi 64 KiB) y `from_session` sin límite de longitud.
  Escenarios:
  - Un peer B envía un `TaskRequest` entrante con `request_id = "id-1"` y luego, desde su lado servidor hacia nuestro `PeerClient`, envía `ServerMsg::TaskUpdate { request_id: "id-1", state: Delivered }` (o `Rejected`), alterando/ocultando un ticket `Incoming` en nuestro `TaskInbox` (o modificando tickets salientes dirigidos a otro peer si conoce/adivina el ID).
  - Un peer envía dos `TaskRequest` con el mismo `request_id`: ambos se insertan con `guard.push(...)`, pero `respond_task` y `update_ticket_state` usan `.find(...)` y operan siempre sobre el primero, dejando el segundo huérfano/inoperante.
- **Arreglo propuesto:**
  - En `handle_remote_task_update`, actualizar **únicamente** tickets donde `ticket.direction == TaskDirection::Outgoing && ticket.peer.as_deref() == Some(peer_name)` y cuyo estado actual no sea terminal (`Pending` o `Accepted`).
  - En `handle_incoming_task`, validar `request_id` no vacío (máx. 128 bytes, sin saltos de línea), rechazar `request_id` duplicados (o indexar internamente por `(verified_peer, request_id)`) y truncar `from_session` (p. ej. máx. 120 caracteres).

---

### [ALTA-6] Sin límite de conexiones concurrentes (pre-auth ni por peer) y bypass del rate limit de tareas (20/min)

- **Ubicación:** `src-tauri/src/team/server.rs:39-48` y `src-tauri/src/team/hub.rs:186, 1782-1804, 1869-1880`.
- **Escenario concreto que lo rompe:**
  1. `server.rs:45` hace `active_conns.spawn(...)` por cada `endpoint.accept()` sin `Semaphore` global ni tope por `EndpointId`. Cualquier actor no autenticado que obtenga el `EndpointId` (por una invitación vieja, broadcast mDNS en LAN en `hub.rs:834` o descubrimiento n0) puede abrir miles de handshakes QUIC simultáneos (cada uno vivo hasta `HANDSHAKE_TIMEOUT = 15 s`), agotando sockets/memoria/tareas.
  2. `task_timestamps` (`hub.rs:186, 1788-1798`) vive dentro de `ConnectionEntry` (por `conn_id`), **no** por `EndpointId`. Un peer en allowlist puede abrir 5 conexiones paralelas o reconectar cada 20 tareas para enviar cientos de `TaskRequest` por minuto sin disparar el límite. Bajo Control total mutuo, cada tarea spawnea un `deliver_auto_approved_remote_task` independiente (`hub.rs:1870`) sin límite por sesión: 20+ tareas contra una sesión bloqueada/despertando ejecutan 20+ loops paralelos de 200 ms durante hasta 120 s, cada uno leyendo 256 KiB de scrollback y renderizando VT100 en `spawn_blocking`.
- **Arreglo propuesto:**
  - Colocar un `Semaphore` global (ej. 32 permisos) en `spawn_accept_loop` (rechazando si está lleno) y un límite por `EndpointId` (ej. máx. 2 conexiones simultáneas por peer, revocando la más antigua al conectar una nueva).
  - Mover el rate limiter (`HashMap<EndpointId, VecDeque<Instant>>`) a `TeamHub`, independiente de `conn_id`.
  - Encolar las tareas autoaprobadas remotas en una cola FIFO acotada por sesión (igual que `local_queues`) en vez de spawnear un poller VT100 independiente por cada tarea.

---

### [MEDIA-1] Mensajes críticos de control descartados silenciosamente con `try_send` al compartir canal con tráfico PTY

- **Ubicación:** `src-tauri/src/team/server.rs:15, 116`, `src-tauri/src/team/hub.rs:1402-1409, 1439, 2342, 2351, 2612, 2636, 2678, 2701`, `src-tauri/src/team/client.rs:37, 206, 253, 287, 296, 508`.
- **Escenario concreto que lo rompe:**
  Un único canal acotado (`mpsc(256)` en servidor, `mpsc(64)` en cliente) mezcla ráfagas de PTY (`ServerMsg::Output` / `ClientMsg::TerminalInput`) con mensajes críticos de control enviados con `let _ = tx.try_send(...)`.
  - En servidor, durante un build o log masivo en una sesión compartida (que llena los 256 slots), si el dueño deja de compartir la sesión (`SessionGone`), desactiva Control total (`FullControl { enabled: false }`), responde una tarea (`TaskUpdate`) o responde un `ReadRequest` (`ReadResult`), el mensaje de control se pierde silenciosamente: el mirror remoto queda abierto con contenido obsoleto, la UI queda desincronizada o `read_session` expira a los 10 s.
  - En cliente, durante una ráfaga de entrada de teclado/pegado (`TerminalInput` llenando los 64 slots), desactivar Control total (`client.rs:296: tx.try_send(ClientMsg::FullControl { enabled: false })`) se descarta silenciosamente, dejando al servidor remoto creyendo que el cliente mantiene Control total activo.
- **Arreglo propuesto:**
  Separar cada conexión en dos canales (`control_tx` de alta prioridad y `pty_tx` para salida/entrada en vivo) y en `writer_task` usar `tokio::select! { biased; ... }` priorizando `control_rx`.

---

### [MEDIA-2] Ausencia de timeouts en `write_frame(Hello)`, lectura de `Hello` y frames parciales; QUIC keepalive impide `max_idle_timeout`

- **Ubicación:** `src-tauri/src/team/framing.rs:51-72`, `src-tauri/src/team/client.rs:498, 550, 586`, `src-tauri/src/team/server.rs:153, 191, 248-252`, `src-tauri/src/team/hub.rs:203-210`.
- **Escenario concreto que lo rompe:**
  1. `client.rs:498`: `write_frame(&mut send, &hello, MAX_CLIENT_FRAME_BYTES).await` no tiene `tokio::time::timeout` ni está en `tokio::select!` con `shutdown_rx`; si el stream QUIC se atasca durante el envío inicial, bloquea el reconnect loop e impide un shutdown limpio.
  2. `client.rs:586` y `server.rs:191`: ninguno impone timeout para recibir el `Hello` inicial ni timeout para completar un frame tras recibir la cabecera de 4 bytes (`framing.rs:69`). Como `hub.rs:205` fija `keep_alive_interval(10 s)` con `max_idle_timeout(30 s)`, los PINGs de transporte QUIC mantienen viva la conexión indefinidamente aunque el peer envíe una cabecera de 4 bytes (`len = 65536` o `2_097_152`) + 1 byte y se quede mudo (slowloris: retiene el buffer de hasta 2 MiB y deja al cliente sin reconectar para siempre).
  3. `server.rs:248-252`: errores repetidos de `FrameError::Deserialize` no tienen umbral de desconexión; además `server.rs:153, 157` cierra el stream silenciosamente ante `FrameError::TooLarge` sin registrar `tracing::warn!`.
- **Arreglo propuesto:**
  - En `client.rs:498`, ejecutar `write_frame(Hello)` dentro de `tokio::select!` con `shutdown_rx` y `HANDSHAKE_TIMEOUT`, y exigir `ServerMsg::Hello` dentro de `HANDSHAKE_TIMEOUT`.
  - En `framing.rs:read_frame`, tras leer los 4 bytes de longitud (`len > 0`), aplicar un timeout (p. ej. 15–30 s) a `recv.read_exact(&mut buf)` para abortar frames truncados/estancados.
  - Desconectar tras N errores consecutivos de `FrameError::Deserialize` (p. ej. 5) y loguear `FrameError` en `writer_task` antes de cortar.

---

### [MEDIA-3] Fuga de tareas en `PeerClient::shutdown()` (timeout sin `abort()`), carrera en `peer_states` y apagado secuencial / sin timeout en `ep.close().await`

- **Ubicación:** `src-tauri/src/team/client.rs:147-150`, `src-tauri/src/team/hub.rs:763-786, 2390-2465`, `src-tauri/src/lib.rs:285-293`.
- **Escenario concreto que lo rompe:**
  1. `client.rs:149`: `let _ = tokio::time::timeout(Duration::from_secs(2), h).await;` consume y **dropea** el `JoinHandle` sin llamar a `h.abort()` si vence el timeout (por ejemplo si `run_loop` está atascado en `write_frame(Hello)` en línea 498 o en `spawn_blocking` de compactación en línea 682). La tarea huérfana sigue corriendo y al terminar llama a `hub.set_peer_offline(&self.peer.name, ...)` (`client.rs:634`), que en `hub.rs:2447` usa `ps.entry(peer_name).or_default()` — **pisando el estado del nuevo `PeerClient`** o reinsertando un peer ya eliminado como entrada fantasma en `peer_states`.
  2. `hub.rs:765-767`: `stop_clients_locked` espera cada `client.shutdown().await` **secuencialmente** (con 5 peers estancados son hasta 10 s reteniendo `self.lifecycle.lock()`).
  3. `hub.rs:783`: `ep.close().await` no tiene timeout; al salir de la app (`lib.rs:288`), se invoca dentro de `tauri::async_runtime::block_on` en el hilo principal de Tauri, pudiendo colgar el cierre de la ventana si el actor de relay/QUIC tarda en drenar.
- **Arreglo propuesto:**
  - En `client.rs:147-150`, usar `tokio::select! { _ = &mut h => {}, _ = tokio::time::sleep(Duration::from_secs(2)) => { h.abort(); } }`.
  - En `hub.rs:2390-2465`, actualizar solo si el peer sigue activo (`ps.get_mut(peer_name)` en lugar de `.entry().or_default()`) y asociar un identificador de generación por cliente para ignorar callbacks tardíos de clientes viejos.
  - En `stop_clients_locked`, apagar clientes en paralelo con `futures_util::future::join_all`, y envolver `ep.close().await` en `tokio::time::timeout(Duration::from_secs(3), ...)`.

---

### [MEDIA-4] Colas de memoria sin límite en `remote_input_queues` y `SubPhase::Buffering`

- **Ubicación:** `src-tauri/src/team/hub.rs:2280-2299, 3311-3314, 1712-1726`.
- **Escenario concreto que lo rompe:**
  1. `hub.rs:2287`: mientras una sesión dormida despierta bajo Control total (ventana de hasta 15 s en `REMOTE_WAKE_TIMEOUT`), cada `ClientMsg::TerminalInput` (hasta 16 KiB) se inserta en `q.pending.push_back(...)` sin límite de cantidad ni de bytes y sin rate limit, permitiendo acumular cientos de MB en RAM.
  2. `hub.rs:3313`: mientras `handle_subscribe` compacta 512 KiB de scrollback en `spawn_blocking` (`hub.rs:1676-1680`), cada chunk de `on_output` se codifica a Base64 y se agrega a `SubPhase::Buffering(buf)` sin tope. En un terminal con salida masiva, `buf` crece sin cota por cada suscriptor. Además, al drenar `buffered` (`hub.rs:1716`), solo se maneja `TrySendError::Full(_)` e ignora `TrySendError::Closed(_)`.
- **Arreglo propuesto:**
  - Limitar `remote_input_queues` por sesión (ej. máx. 128 items / 256 KiB) rechazando el exceso con `ServerMsg::Error`.
  - Limitar `SubPhase::Buffering` (ej. máx. 256 chunks / 4 MiB): al excederlo, marcar la conexión en `lagged` para resincronizar limpiamente con un nuevo snapshot. Tratar también `TrySendError::Closed(_)` en `hub.rs:1716`.

---

### [MEDIA-5] Flujo de UI defectuoso con invitaciones inválidas, validación incompleta de `EndpointId`, duplicados y ausencia de validación backend

- **Ubicación:** `src/components/team/TeamSettingsSection.tsx:39-84, 188-201, 482-489`, `src/lib/teamInvite.ts:1-2, 68-71, 88-96`, `src-tauri/src/commands/system.rs:29-41`, `src-tauri/src/team/hub.rs:198, 526, 628, 1021, 1289, 1347, 2393, 3488`, `src-tauri/src/commands/team.rs:53`.
- **Escenario concreto que lo rompe:**
  1. **Error oculto al pegar invitación inválida en una fila nueva:** El usuario hace clic en *Agregar compañero* (`name: ""`, `endpointId: ""`) y pega una invitación inválida (`velox://clave-rota?name=Benja`). `handlePeerIdChange` no rellena `name` porque `isValidEndpointId` es `false`. Luego `validateTeamConfig` (`TeamSettingsSection.tsx:50-53`) hace `if (!trimmedName) { peerErrors[index] = t("team.err.nameRequired"); return; }` y **retorna antes de validar `endpointId`**. El usuario solo ve *"Falta el nombre"* en vez de saber que la invitación pegada es inválida.
  2. **Falsos positivos de `isValidEndpointId`:** `teamInvite.ts:1-2` valida solo regex (64 hex o 52 z-base-32 case-insensitive), no que sea un punto Ed25519 válido en curva. Un typo de 1 carácter en un ID hex de 64 caracteres (~50 % no son puntos válidos) pasa la validación UI, se guarda sin validación backend (`commands/system.rs:29-41`) y falla en segundo plano como `"Missing or invalid Velox Peer ID"`.
  3. **Permite guardar `endpointId` vacío, auto-invitación y `endpointId` duplicado:** `TeamSettingsSection.tsx:67` omite validar cuando `rawId.length === 0`; tampoco comprueba que `endpointId !== teamStatus?.endpointId` ni que no existan dos filas con el mismo `endpointId`. Dos peers con el mismo `endpointId` (p. ej. `"Benja"` con `fullControl: true` y `"Benja-2"` con `fullControl: false`) levantan dos `PeerClient` redundantes y rompen `resolve_allowed_peer_by_id` (`hub.rs:1289`, siempre devuelve la primera entrada): desactivar Control total o borrar `"Benja-2"` no revoca al peer ni corta su Control total.
  4. **Inconsistencia case-sensitive vs case-insensitive en nombres de peer:** `commands/team.rs:53` y `hub.rs:1347, 3488` comparan `name` con `eq_ignore_ascii_case`, mientras `hub.rs:198, 526, 628, 1021, 2393` usan `==` / claves exactas en `HashMap`.
- **Arreglo propuesto:**
  - En `validateTeamConfig`, validar `endpointId` aunque `name` esté vacío (priorizando el error de invitación inválida si `rawId.length > 0`), exigir `endpointId` cuando `team.enabled`, rechazar auto-ID (`myEndpointId`) y rechazar `endpointId` duplicados (comparando normalizado en minúsculas).
  - En `commands/system.rs:update_config`, validar y normalizar `config.team` con `parse_peer_input` (`iroh::EndpointId::from_str`) y `RelayUrl::parse` antes de guardar en disco, devolviendo un error claro a `SettingsModal` si un ID no es un punto Ed25519 válido.
  - Unificar comparaciones de `PeerConfig.name` (siempre case-insensitive o clave normalizada) en todo `hub.rs`.

---

### [MEDIA-6] Carrera de arranque en `useTeam.ts` y recuperación/diagnóstico limitado ante caída de relay o fallo de `bind()`

- **Ubicación:** `src/hooks/useTeam.ts:245-285`, `src-tauri/src/team/hub.rs:821-913, 2499-2520`, `src/components/team/TeamSettingsSection.tsx:264-279`, `src-tauri/src/team/client.rs:413, 595, 917-925`, `src/lib/teamInvite.ts:88-96`.
- **Escenario concreto que lo rompe:**
  1. **Carrera subscribe-after-refresh (`useTeam.ts:246-256`):** `useTeam` hace `await refresh()` (invoca `get_team_status` -> obtiene `endpointReady: false`) **antes** de registrar `veloxApi.onTeamUpdated`. Si `TeamHub::start_headless` termina `restart_endpoint_locked` durante ese `await`, `emit_snapshot_if_changed(true)` emite `endpointReady: true` (que se pierde) y guarda ese snapshot en `last_emitted_snapshot` (`hub.rs:2511`). En los ticks posteriores cada 2 s (`hub.rs:981`), `last.as_ref() != Some(&snap)` es `false` y nunca reemite: la UI queda atascada en `"Starting P2P…"` hasta que ocurra otro cambio de estado.
  2. **Caída de relay sin aviso ni despertar rápido de clientes:** Si el relay cae o el `relayUrl` custom es inalcanzable, `endpoint.bind()` sigue teniendo éxito (`endpointReady = true, homeRelayUrl = None`) y `TeamSettingsSection.tsx:269-273` muestra una pastilla **verde `"P2P Ready"`** sin indicar que no hay relay (fallan conexiones WAN detrás de NAT). Además, cuando el relay se recupera (`hub.rs:900-904`), no se despierta a los `PeerClient` dormidos en su backoff de hasta 30 s (`client.rs:917-925`).
  3. **Sin reintento tras fallo transitorio de `bind_endpoint` (`hub.rs:865-872`):** Si `bind()` falla al arrancar (p. ej. cambio de red al despertar Windows), `endpoint_ready` queda en `false` indefinidamente hasta que el usuario guarde configuración de nuevo.
  4. **Relay custom `http://` permitido (`teamInvite.ts:93`):** Permite URLs de relay en texto plano `http://` sin advertencia (aunque el tráfico QUIC dentro del relay es E2EE, el canal de señalización/registro del relay queda expuesto a MITM/downgrade/DoS).
- **Arreglo propuesto:**
  - En `useTeam.ts`, suscribir `onTeamUpdated`, `onTeamTasksUpdated` y `onTeamLocalMessage` **antes** de llamar a `await refresh()`.
  - Mostrar estado diferenciado en `TeamSettingsSection.tsx` (p. ej. ámbar `"P2P Ready · Sin relay (solo LAN)"`) cuando `endpointReady && !homeRelayUrl`.
  - Disparar un `Notify` en `TeamHub` desde `relay_task` al reconectar el home relay para interrumpir `wait_backoff` en los `PeerClient` offline; y programar reintento con backoff si `bind_endpoint` falla con `cfg.enabled == true`.
  - Restringir `isValidRelayUrl` a `https://` (admitiendo `http://` solo para `localhost`/`127.0.0.1` o con advertencia explícita).

---

### [BAJA-1] Invitaciones estáticas sin expiración/rotación, permisos de `team.key`, logs sin saneamiento y cadenas UI sin i18n

- **Ubicación:** `src-tauri/src/team/identity.rs:36-41, 66-75, 98-145`, `src-tauri/src/team/client.rs:896-899`, `src-tauri/src/team/hub.rs:379, 825, 868`, `src/components/team/TeamSettingsSection.tsx:42, 71, 101-131, 210-234, 253-354, 480, 508, 595-612`.
- **Verificaciones positivas (sin vulnerabilidad):**
  - `SecretKey` / contenido de `team.key` **nunca** aparece en logs (`tracing::*`), `config.toml` ni IPC.
  - Adivinar o robar el `EndpointId` / URI `velox://` de alguien **no** permite autenticarse ni ver sesiones sin estar mutuamente en `config.team.peers` y poseer la clave privada Ed25519 correspondiente.
- **Debilidades concretas:**
  1. **Invitaciones `velox://`:** No expiran, no tienen confirmación interactiva de primer emparejamiento, no existe botón/comando para rotar `team.key` si se compromete una máquina, y `?name=` no está autenticado (en ingeniería social se puede cambiar el `endpointId` conservando `?name=Benjamín` para que se auto-rellene el nombre esperado).
  2. **Creación de `team.key` (`identity.rs:66-75`):** En Windows no aplica DACL explícita de solo-usuario (relevante si `VELOX_CONFIG_DIR` apunta a una carpeta compartida); en Unix `File::create` crea el temporal con umask por defecto antes de `set_permissions(0o600)` (ventana TOCTOU breve frente a `OpenOptionsExt::mode(0o600)`); y el `String` hex de la clave privada no se limpia con `zeroize` tras escribirse.
  3. **Logs y errores (`client.rs:897`, `hub.rs:825, 868`, `identity.rs:38`):**
     - `ServerMsg::Error { message }` (hasta 2 MiB, controlado por el peer remoto) se registra tal cual con `tracing::warn!` (riesgo de log injection por `\r\n`/ANSI y flood) y se guarda íntegro en `last_error` -> `TeamSnapshot` -> WebView.
     - Si el usuario configura un `relayUrl` custom con credenciales o query token (`https://user:pass@relay/?token=...`), se imprime completo en `server_error`/logs y se expone en `TeamSnapshot.home_relay_url` (también accesible a agentes vía MCP `team_list`).
     - `identity.rs:38` expone la ruta absoluta local de `team.key` (incluyendo nombre de usuario Windows) dentro de `server_error` -> `TeamSnapshot` -> MCP `team_list`.
  4. **UI (`TeamSettingsSection.tsx`):** Casi todos los textos nuevos del flujo P2P (incluidos los errores de invitación inválida en líneas 42 y 71) están hardcodeados en inglés en lugar de usar `t(...)`, rompiendo el idioma español. Además, en `handleToggleFullControl` (`210-234`), el rollback ante error usa un closure obsoleto de `value`/`index` que puede pisar ediciones hechas mientras el IPC estaba en curso.
- **Arreglo propuesto:**
  - Truncar y sanear (eliminar `\r`/`\n`/controles) `ServerMsg::Error.message` (p. ej. máx. 256 chars) y `Hello.peer_name` (p. ej. máx. 64 chars) al recibirlos; redactar credenciales/query strings de `relay_url` antes de loguear o emitir en `TeamSnapshot`.
  - Usar `OpenOptions::new().write(true).create_new(true)` con `mode(0o600)` en Unix, `Zeroize` sobre el buffer hex de `team.key`, y documentar/ofrecer rotación de identidad.
  - Migrar textos de `TeamSettingsSection.tsx` a `en.ts`/`es.ts` y corregir el rollback funcional de `handleToggleFullControl`.

---

## Hallazgos sospechosos (requieren verificación en runtime / red real)

### [SOSPECHOSO-MEDIA-1] `server_state.endpoint_addr` obsoleto tras cambios de red/relay y sin señalización tras suspensión de Windows

- **Ubicación:** `src-tauri/src/team/hub.rs:874-879, 891-908`, `src-tauri/src/team/client.rs:415-452`.
- **Escenario sospechoso:** `hub.rs:874` captura `endpoint.addr()` una única vez tras `bind()` y nunca lo actualiza cuando cambian las direcciones IP locales o el `home_relay_url` (en `relay_task` solo se actualiza `home_relay_url`). Aunque hoy `endpoint_addr()` se usa sobre todo en tests, cualquier consumidor futuro leerá direcciones caducadas; además, al reanudar Windows tras suspensión o cambiar de Wi-Fi a Ethernet, sin invocar refresco/notificación de cambio de red en los clientes ni romper el backoff de 30 s, la reconexión P2P puede quedar degradada o tardar hasta 30–50 s.
- **Arreglo propuesto:** Actualizar `endpoint_addr` desde un watcher de `endpoint.watch_addr()` si se mantiene en `ServerRuntimeState`, y probar en Windows real el ciclo suspensión/cambio de interfaz + caída/vuelta del relay.

### [SOSPECHOSO-MEDIA-2] Posible divergencia de z-base-32 entre `teamInvite.ts` e `iroh 1.6`

- **Ubicación:** `src/lib/teamInvite.ts:2, 68-71` vs `src-tauri/src/team/identity.rs:142`.
- **Escenario sospechoso:** `Z32_ENDPOINT_ID_RE` en `teamInvite.ts:2` usa el flag `/i` (acepta mayúsculas y cualquier secuencia de 52 caracteres del alfabeto z-base-32 sin validar bits sobrantes de padding ni pertenencia a la curva Ed25519). Dependiendo del parser exacto de `iroh-base 1.6` (`EndpointId::from_str`), una clave z-base-32 en mayúsculas o con bits de padding no nulos puede pasar la validación en frontend y ser rechazada al conectar en `PeerClient::run_loop`.
- **Arreglo propuesto:** Delegar la validación definitiva al backend (o agregar un test cruzado en `identity.rs` / `teamInvite.test.ts` verificando mayúsculas y valores límite contra `iroh::EndpointId::from_str`).

### [SOSPECHOSO-BAJA-1] Doble ejecución de `shutdown()` en `ExitRequested` y `Exit` desde `block_on` en el hilo principal

- **Ubicación:** `src-tauri/src/lib.rs:285-293`.
- **Escenario sospechoso:** `matches!(event, RunEvent::Exit | RunEvent::ExitRequested { .. })` se dispara típicamente dos veces en Tauri v2 al cerrar la ventana (`ExitRequested` seguido de `Exit`), ejecutando `sessions.shutdown()`, `team.shutdown().await` y `mcp.shutdown().await` dos veces dentro de `block_on` en el hilo del event loop. `TeamHub::shutdown` parece idempotente porque hace `.take()` en `LifecycleHandles`, pero si alguna tarea/cierre tarda (véase `MEDIA-3`), bloquea el hilo UI de salida y conviene verificar también la idempotencia de `sessions.shutdown()` y `mcp.shutdown()`.
- **Arreglo propuesto:** Proteger el apagado en `app.run` con un `AtomicBool` (`shutdown_once`) para ejecutarlo exactamente una vez.

### [SOSPECHOSO-BAJA-2] Evicción LRU de `grace_timers` puede desalojar cachés calientes antes que entradas aún sin `Snapshot`

- **Ubicación:** `src-tauri/src/team/client.rs:261-275`.
- **Escenario sospechoso:** Al superar `MAX_CACHED_MIRRORS` (6), la evicción ordena por `m.cache.get(*id).map(|c| c.last_touched).unwrap_or_else(Instant::now)`. Si un usuario abre y cierra rápidamente una sesión remota antes de que llegue su `Snapshot` (por lo que está en `grace_timers` pero aún no en `cache`), `unwrap_or_else(Instant::now)` la trata como la **más reciente**, desalojando en su lugar una sesión realmente cacheada y cálida.
- **Arreglo propuesto:** Guardar el timestamp de entrada junto al token en `grace_timers` o tratar las entradas sin caché (`None`) como candidatas prioritarias de evicción (`Instant::now() - MIRROR_GRACE_PERIOD` o clave `(cache.is_some(), last_touched)`).
