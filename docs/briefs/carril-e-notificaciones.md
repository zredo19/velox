# Carril E · Las notificaciones de Windows deben decir "Velox", no "Windows PowerShell"

Sesión `be82fb65` · rama `feat/notif-velox` · worktree `D:\Workspace\velox-wt\notif` (ya creado desde `main`).
Líder: sesión "Lider" (`f3357f11`). Las reglas comunes están en `docs/briefs/carriles-dic11.md` (zona prohibida del PR del Iturra, checks y cómo reportar).

## El problema (captura: `docs/briefs/bug-notif-powershell.png`)
Cuando un agente termina, el toast de Windows sale con el ícono y el nombre de **"Windows PowerShell"**. El usuario quiere que salga como **Velox**: el nombre "Velox", el ícono de Velox y un aspecto más bonito.

## Causa probable (verifícala antes de arreglar)
- El frontend usa `sendNotification` de `@tauri-apps/plugin-notification` (`src/hooks/useAttentionNotifications.ts`, cerca de la línea 88). El backend registra `tauri_plugin_notification::init()` en `src-tauri/src/lib.rs:107`.
- En Windows, el plugin le pone el `app_id` (identifier `dev.velox.ade` de `tauri.conf.json`) al toast **solo si el exe no corre desde `target\debug` o `target\release`**. Si corre desde ahí, cae en el AppUserModelID de PowerShell. Velox corre justamente desde `src-tauri\target\release\velox.exe`, así que sale "Windows PowerShell". Confírmalo leyendo el código del plugin en `~/.cargo/registry`.

## Qué hacer
1. Haz que los toasts salgan con **nombre "Velox" e ícono de Velox** aunque el exe corra desde `target\release`, sin que el usuario tenga que instalar nada. Por ejemplo:
   - Registrar un AUMID propio en HKCU (`Software\Classes\AppUserModelId\<id>` con `DisplayName=Velox` e `IconUri` apuntando a un PNG del ícono que Velox deje en su carpeta de datos).
   - Llamar `SetCurrentProcessExplicitAppUserModelID` al arrancar.
   - Mandar el toast con ese AUMID, ya sea desde un comando Rust propio (con `tauri-winrt-notification`/`windows`, que ya están en el árbol de dependencias) o como mejor quede.
   - Usa la solución más simple y robusta. Si cambias de mecanismo, el **click en la notificación tiene que seguir abriendo la sesión** (hoy usa `onAction` + `extra.sessionId`).
2. **"Colores más bonitos":** el fondo del toast lo define Windows según su tema, y eso no se puede cambiar.
   - Lo que sí se puede: poner el logo de Velox (`appLogoOverride`, recortado en círculo si queda bien) y, si suma, una imagen o color de marca y un texto de atribución.
   - Que se vea limpio y profesional, no recargado.
   - En el resultado, explícale al líder qué se puede y qué no.
3. Los textos de la notificación ya existen en i18n. Si agregas alguno, va en `en.ts` y `es.ts` (bloque al final con `// ---- Carril E ----`).

## Zona prohibida, ojo
- El PR del Iturra toca `src-tauri/src/lib.rs`, `src-tauri/Cargo.toml` y `src-tauri/src/commands/system.rs`.
- En `lib.rs`, a lo más una línea por cada comando nuevo y una línea de init. En `Cargo.toml`, solo si es imprescindible. No toques `commands/system.rs`.
- Pon tu código en un módulo nuevo (por ejemplo `src-tauri/src/notify/` o `src-tauri/src/commands/notify.rs`).

## Checks
- `pnpm build` y `node --test tests/*.test.ts` pasan.
- Para el chequeo de Rust: `$env:CARGO_TARGET_DIR="D:\Workspace\velox\src-tauri\target-lanes"; cargo +stable-x86_64-pc-windows-gnu check --manifest-path src-tauri/Cargo.toml`. Si escribes lógica testeable, agrega tests unitarios.
- No corras `build-release.ps1`: el líder compila e instala.
- Commits en Conventional Commits, **sin atribución de IA** (nada de "Co-Authored-By").

## Entrega
- Escribe `docs/briefs/carril-e-resultado.md` con la causa confirmada, qué cambiaste, cómo probarlo y qué no probaste.
- Commitea en `feat/notif-velox` y avísale al líder: `velox msg "f3357f11" "Carril E listo: <resumen>. Rama feat/notif-velox, commit <sha>."`
