# Carril C · Estadísticas del día, y después auditoría del P2P

Lee primero `docs/briefs/carriles-dic11.md` (reglas comunes).
Sesión `17114a29` · rama `feat/stats-dia` · worktree `D:\Workspace\velox-wt\stats`.
Haz **primero la parte 1** y, cuando esté commiteada y reportada, la parte 2.

## Parte 1 · Panel "Tu día"
Un panel con cuánto trabajaron tus agentes hoy, cuántas sesiones abriste y cuánto tiempo estuviste en modo flow.

**Datos**
- Crea `src/lib/dailyStats.ts` con un reducer **puro** y testeado (`tests/dailyStats.test.ts`). Por día local (`YYYY-MM-DD`) guarda:
  - `agentWorkingMs`: suma de todas las sesiones que estuvieron en `working`.
  - `peakConcurrent`: el máximo de agentes trabajando a la vez.
  - `sessionsOpened`: cuántos ids de sesión nuevos aparecieron ese día.
  - `flowFocusMs`: tiempo con sesión de foco activa.
  - `musicMs`: tiempo con música sonando.
  - `blockedCount`: cuántas veces un agente quedó esperándote.
- Casos que deben estar cubiertos por tests:
  - Un tramo que cruza la medianoche se reparte entre los dos días.
  - Cerrar Velox con agentes trabajando no deja tramos abiertos eternos (corta al cerrar, o al volver con un tope razonable).
  - Se guardan los últimos 30 días.
- Persistencia en `localStorage`, con la clave `velox.dailyStats.v1`.

**Recolector** (`src/lib/dailyStatsRecorder.ts`)
- Se suscribe a `subscribeAmbient`: `agents` le da las transiciones y `musicPlaying` la música.
- Lee el foco de Flow desde `src/hooks/useFlow.ts` (`focusEndsAt`). Puedes leerlo, pero no editar `FlowMusic.tsx`.
- Guarda en disco con throttle (por ejemplo cada 30 s y en `beforeunload`).
- Se arranca una sola vez desde `App.tsx` o `main.tsx` (1–2 líneas).

**UI** (`src/components/DailyStatsModal.tsx`, componente nuevo)
- Arriba, tarjetas de hoy: horas de agentes trabajando, sesiones abiertas, minutos en flow, pico de agentes simultáneos y música.
- Abajo, un gráfico de barras de los últimos 7 días hecho a mano en SVG, sin librerías nuevas, con tooltip al pasar el mouse.
- Que siga el estilo visual de `UsageModal.tsx` (clases, tokens, modo claro y oscuro) y que se lea bien.
- Cómo se abre:
  - Con un atajo **Ctrl+Shift+D**, escuchado en tu propio componente host montado en `App.tsx`. No toques `shortcuts.ts` ni `ShortcutsModal`. Antes revisa que el atajo no lo use otra cosa en `App.tsx` o `shortcuts.ts`.
  - Con un botón "Tu día" dentro de `UsageModal.tsx`. Ese archivo no está en la zona prohibida, pero el cambio tiene que ser mínimo.
- Textos en `en.ts` y `es.ts` (bloque al final).

## Parte 2 · Auditoría del reemplazo de Tailscale (solo leer, sin cambiar código)
La red P2P propia de Velox (iroh, invitaciones `velox://`, identidad y relay) entró en el commit `9493b4e`. Busca bugs antes de que llegue el PR del Iturra.
- **No edites nada en `src-tauri/src/team/` ni en `TeamSettingsSection`:** el Iturra también los tocó y chocaríamos. Solo lees y reportas.
- Qué revisar:
  - `src-tauri/src/team/` (`client.rs`, `server.rs`, `identity.rs`, `framing.rs`, `protocol.rs`, `delivery.rs`, `summary.rs`, `hub.rs`, `api.rs`), `src/lib/teamInvite.ts`, `src/hooks/useTeam.ts` y `src/components/team/TeamSettingsSection.tsx`.
  - Puedes usar `git show 9493b4e --stat` para ver el alcance.
- En qué fijarte:
  - Autenticación de peers e invitaciones: que no se puedan reusar ni falsificar, que expiren, y qué pasa si alguien adivina el Peer ID.
  - Que el framing aguante mensajes grandes, cortados o maliciosos, con límites de tamaño.
  - Reconexión y caída del relay, y tareas que se cuelgan sin timeout.
  - `unwrap`/`expect` que puedan tumbar la app, y fugas de tareas o conexiones.
  - Datos sensibles en los logs.
  - El flujo de UI cuando la invitación es inválida.
- Corre los tests de Rust del módulo con la toolchain GNU y el target compartido, y anota el resultado:
  `$env:CARGO_TARGET_DIR="D:\Workspace\velox\src-tauri\target-lanes"; cargo +stable-x86_64-pc-windows-gnu test --manifest-path src-tauri/Cargo.toml team`
- El informe va en `docs/briefs/carril-c-auditoria-p2p.md`. Cada hallazgo lleva severidad (alta, media o baja), `archivo:línea`, el escenario concreto que lo rompe y el arreglo propuesto. Pon los más graves primero y separa los confirmados de los sospechosos.

## Entrega
- Parte 1: escribe `docs/briefs/carril-c-resultado.md`, commitea y avísale al líder.
- Parte 2: commitea el informe y avísale al líder con `velox msg "f3357f11" "..."`.
