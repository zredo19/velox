# Velox Online: puesta en marcha (P2P nativo con iroh)

Unos 2 minutos entre los dos. Se hace una sola vez — **sin Tailscale, sin cuentas, sin ACLs y sin servidor propio**.

## 0. La versión nueva de Velox (cómo actualizar)

Al arrancar Velox **el MCP `velox-team` y el comando CLI `velox` (`velox list`, `velox msg`, `velox read`) se registran e instalan solos** automáticamente para Claude Code (todos tus perfiles `~/.claude*`) y Antigravity CLI (`~/.gemini/config/mcp_config.json` y `~/.gemini/antigravity-cli/mcp_config.json`), junto con las reglas globales y los hooks de persistencia de sesión.

**Rodolfo:** cierra el Velox actual, ejecuta `powershell -ExecutionPolicy Bypass -File .\scripts\build-release.ps1` (o copia `velox.exe` nuevo en `src-tauri\target\release\velox.exe`) y ábrelo de nuevo. Tus sesiones, workspaces y ajustes previos se conservan automáticamente.

**Benjamín (`SrDip12`):** si usas el binario compilado, basta con reemplazar `velox.exe` y abrirlo. Si compilas desde código fuente (requiere Rust 1.91+, corre `rustup update stable` si hace falta):

```powershell
git pull
pnpm install
pnpm tauri dev
```

## 1. Emparejar los dos PCs (2 minutos)

Velox Online usa P2P nativo cifrado de extremo a extremo (**QUIC + TLS 1.3** con `iroh 1.6`). Cada PC genera automáticamente su identidad criptográfica Ed25519 en `%APPDATA%\velox\team.key` (nunca se sube ni se expone en `config.toml`).

1. Abre Velox en los dos PCs y entra a **Ajustes (`Ctrl+,`) → Team (Velox Online)**.
2. En **My Velox Identity**, haz clic en **Copy invite** (copia un enlace `velox://<id>?name=<tu-nombre>`).
3. Envíense su enlace `velox://...` por chat (es solo la clave pública + nombre, no es un secreto).
4. En cada PC:
   - Activa **Enable team sharing**.
   - Pon tu **Display name** (`Rodolfo` / `Benjamin`).
   - En **Teammate peers**, haz clic en **Add peer** y pega el enlace `velox://...` del otro en el campo **Peer ID or velox:// invite** — Velox rellena automáticamente el nombre y el ID.
   - Haz clic en **Save changes**.
5. Si Windows pregunta por el acceso de red la primera vez, pulsa **Permitir** para que funcione el hole-punching UDP directo y el descubrimiento en LAN (mDNS).
6. En la barra lateral, comparte las sesiones que quieras que el otro vea con el botón de transmisión de cada fila. Por defecto **no se comparte ninguna**.

> **Opcional (relay propio):** por defecto Velox usa descubrimiento DNS/Pkarr + mDNS en LAN y los relays públicos de n0 (todo el tráfico viaja cifrado E2EE con TLS 1.3; el relay nunca puede descifrarlo). Si alguna vez quieres usar un relay propio, despliega **Advanced (Custom relay)** en Ajustes → Team y pega su URL `https://...`.

## 2. Uso

- **Ver al otro:** sus sesiones compartidas aparecen bajo su nombre en la barra lateral, con indicador de ruta (**`Direct · X ms`** en verde cuando hay túnel UDP P2P directo o **`Relay · X ms`** en ámbar cuando atraviesa un NAT simétrico por relay cifrado). Al hacer clic ves su terminal en vivo (solo lectura por defecto).
- **Mandar una tarea a mano:** abre su sesión y escribe en la caja de abajo → **Send task**. Por defecto, el otro ve una tarjeta con **Accept** y **Reject** y si acepta, Velox la escribe en su terminal.
- **Modo "Control total" (opt-in mutuo entre compañeros):** pensado para trabajar en equipo cuando uno no está frente al teclado (por ejemplo, responder permisos de Claude/agy o mandar tareas sin esperar Accept):
  - **Cómo activarlo:** en **Ajustes (`Ctrl+,`) → Team**, cada compañero tiene un interruptor **"Control total"** (apagado por defecto). Solo entra en vigor cuando **ambos** lo encienden mutuamente (si solo uno lo activa, muestra *"Esperando a que \<nombre\> lo active"* y no cambia nada).
  - **Qué permite cuando está activo:**
    - Las tareas (`team_send_task` y **Send task** en la UI) se entregan **directo** sin tarjeta de aprobación, quedan registradas en el historial visible del popover de Team y muestran un toast (`"Benjamin → velox 1: …"`). Siguen saneadas igual que siempre.
    - La vista remota pasa a ser **interactiva**: tu teclado controla directo las sesiones compartidas del otro (incluyendo Enter, flechas, Esc y `Ctrl+C`).
    - Si la sesión compartida destino está dormida, Velox la despierta automáticamente antes de entregar la tarea.
  - **Límites estrictos:** solo aplica a sesiones que el dueño compartió con el botón de transmisión (lo no compartido sigue invisible e inaccesible). La identidad del compañero se verifica criptográficamente por su `EndpointId` (clave pública Ed25519 TLS 1.3), por lo que es imposible suplantar a otro compañero. Apagar el interruptor en **cualquiera** de los dos lados corta el acceso al instante (también en el backend), y borrar un compañero revoca su conexión QUIC inmediatamente.
- **Mensajería directa entre sesiones del mismo PC (`velox list` / `velox msg` / `velox read`):**
  Velox inyecta `velox` en el `PATH` de cada pestaña y registra el MCP `velox-team` (`session_list`, `session_send`, `session_graph`, `session_set_leader`, `session_spawn`, `session_spawn_result`, `session_sleep`, `session_remove`, `session_relay`, `session_progress`, `team_list`, `team_send_task`, `team_task_status`, `team_read_session`) al arrancar. Los agentes locales pueden hablarse directo sin aprobación manual, despertando sesiones dormidas si hace falta.

## Si algo no conecta

| Síntoma | Revisa |
|---|---|
| El otro aparece **Offline** con *"Not authorized by peer"* | El otro lado todavía no agregó tu Velox ID en su lista de **Teammate peers**. Ambos deben agregarse mutuamente. |
| El otro aparece **Offline** con *"Missing or invalid Velox Peer ID"* | Compañero migrado desde la versión vieja de Tailscale: pega su nuevo enlace `velox://...` en Ajustes → Team y guarda. |
| Conecta pero dice **Relay** en vez de **Direct** | Funciona igual con cifrado E2EE completo; ocurre en redes con CGNAT o firewall estricto que bloquean UDP entrante. |
| Conecta pero no ves sesiones | El otro no compartió ninguna (botón de transmisión en la barra lateral). |
