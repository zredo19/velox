# Carriles del 11-dic — reglas comunes

Líder: sesión **"Lider"** (`f3357f11`). Hay 3 carriles en paralelo y el líder los integra en `main`.

| Carril | Sesión | Rama | Worktree | Brief |
|---|---|---|---|---|
| A · Spotify: letras + colores de portada | `8031ff57` | `feat/spotify-letras-colores` | `D:\Workspace\velox-wt\spotify` | `carril-a-spotify.md` |
| B · Fondo animado reactivo | `e02a2cd3` | `feat/fondo-reactivo` | `D:\Workspace\velox-wt\fondo` | `carril-b-fondo.md` |
| C · Estadísticas del día + auditoría P2P | `17114a29` | `feat/stats-dia` | `D:\Workspace\velox-wt\stats` | `carril-c-stats-auditoria.md` |

## 1. Dónde trabajas
- Solo dentro de **tu worktree**, que ya está creado en tu rama. No edites `D:\Workspace\velox` (el checkout de `main`) ni los worktrees de los otros carriles.
- La primera vez, en tu worktree: `pnpm install --frozen-lockfile`.
- Commitea en tu rama con mensajes claros. **No hagas push** y no hagas merge a `main`: eso lo hace el líder.

## 2. Zona prohibida (PR pendiente del Iturra)
El Iturra (SrDip12) tiene un PR grande en camino que toca estas partes. Si las editas, después chocamos:
- `src/components/`: `CommandPalette`, `SettingsModal`, `ShortcutsModal`, `TitleBar`, `Sidebar` (y `sidebar/`), `UsageMeters`, `FlowMusic`, `ThemePickerModal`, `AgentLauncherModal`, `EmptyState`, `team/`.
- `src/lib/`: `shortcuts.ts`, `usage.ts`, `tauri.ts`, `workspaces.ts`. Además `src/hooks/useSessions.ts`, `src/types/ipc.ts`, `src/index.css` y `src/styles/`.
- `src-tauri/src/`: `team/`, `mcp/`, `session/`, `domain/`, `telemetry/`, `commands/mod.rs`, `commands/system.rs`.

**Puntos compartidos permitidos (cambios mínimos):**
- `src/App.tsx`: como máximo unas 10 líneas (montar tu componente o arrancar tu módulo).
- `src/i18n/en.ts` y `src/i18n/es.ts`: agrega tus claves **al final del objeto**, en un bloque con comentario `// ---- Carril X ----`. Todo texto visible va en los dos idiomas (es: español latino neutro).
- `src-tauri/src/lib.rs`: solo una línea por cada comando nuevo en el `invoke_handler`.

## 3. Contrato compartido: `src/lib/ambient.ts`
Ya está en `main`. Es un store chico con:
- `albumPalette`: colores de la portada que suena (los escribe el carril A).
- `musicPlaying`: si hay música sonando (los escribe el carril A).
- `agents`: mapa `sessionId → "working" | "blocked" | "idle" | null` (lo escribe `App.tsx`).

API: `getAmbient()`, `setAmbient(parcial)`, `subscribeAmbient(cb)`, `useAmbient()`, `agentCounts(agents)`.
**No cambies su interfaz.** Si necesitas algo más, pídeselo al líder (ver punto 5).

## 4. Checks antes de dar por terminado
- `pnpm build` (typecheck + bundle) sin errores.
- `node --test tests/*.test.ts`: todos pasan. Agrega tests para tu lógica pura.
- Si tocas Rust: `$env:CARGO_TARGET_DIR="D:\Workspace\velox\src-tauri\target-lanes"; cargo +stable-x86_64-pc-windows-gnu check --manifest-path src-tauri/Cargo.toml`.
  - Nunca uses bare `cargo build --release` ni `scripts/build-release.ps1`: el líder compila e instala el `.exe`.
  - El target dir es compartido: si cargo dice "Blocking waiting for file lock", espera.
- Rendimiento: Velox es un terminal. Nada de loops a 60 fps sin necesidad, y respeta `SceneMode` y la ventana sin foco.

## 5. Cómo reportar
- Al terminar, escribe `docs/briefs/<tu-carril>-resultado.md` en tu worktree y commitéalo. Incluye qué hiciste, los archivos tocados, cómo probarlo, qué no probaste y las dudas.
- Avísale al líder: `velox msg "f3357f11" "Carril X listo: <resumen de 1 línea>. Rama <rama>, commit <sha>."`
- Si te bloqueas o necesitas cambiar el contrato, también le escribes con `velox msg "f3357f11" "..."`.
