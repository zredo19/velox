# Carril E · Resultado

## Causa confirmada
En `tauri-plugin-notification` 2.8.1 (`src/desktop.rs`, `build()`), el `app_id` (`dev.velox.ade`) se asigna solo si la carpeta del exe **no** termina en `\target\debug` ni en `\target\release`. Si termina ahí, `notify-rust` usa `Toast::POWERSHELL_APP_ID` de `tauri-winrt-notification`. Velox corre desde `src-tauri\target\release\velox.exe`, por eso el toast sale como "Windows PowerShell".

## Qué cambié
- **`src-tauri/src/commands/notify.rs`** (módulo nuevo):
  - `init(app)`: se llama una vez al arrancar. Escribe el ícono de Velox (`icons/128x128.png`, embebido en el exe) en `%LOCALAPPDATA%\dev.velox.ade\notification-icon.png`. Después registra el AUMID en `HKCU\Software\Classes\AppUserModelId\dev.velox.ade`, con `DisplayName=Velox` e `IconUri` apuntando a ese PNG. Si algo falla, no rompe nada y queda un warning en el log. No pide instalar nada ni permisos de admin.
  - El comando `notify_attention(title, body, sessionId)` arma el XML del toast y lo muestra con `CreateToastNotifierWithId("dev.velox.ade")`. Al hacer click emite `velox://notification-activated` con `{ sessionId }`. El texto se escapa para XML.
  - Tests unitarios: escapado, caracteres de control, forma del XML y URIs `file:///`.
- **`src/hooks/useAttentionNotifications.ts`**:
  - En Windows llama a `notify_attention`. Si falla (u otro SO), vuelve a `sendNotification` del plugin, igual que antes.
  - El click sigue abriendo la sesión: escucha el evento nuevo y conserva `onAction` para el fallback. Ambos pasan por la misma función `openFromNotification`.
- **`lib.rs`**: 2 líneas, el comando en `generate_handler!` y `commands::notify::init(&handle)` en `setup`.
- **`commands/mod.rs`**: `pub mod notify;`.
- **`Cargo.toml`**: es imprescindible tocarlo. Agregué los features `Data_Xml_Dom`, `Foundation` y `UI_Notifications` del crate `windows` (ya era dependencia) y `windows-registry = "0.6"` (ya estaba en `Cargo.lock`, no se descarga nada nuevo).
- No usé `SetCurrentProcessExplicitAppUserModelID`. No hace falta para el toast, y cambiar el AUMID del proceso puede separar la ventana del acceso anclado en la barra de tareas (íconos duplicados).

## Aspecto ("colores más bonitos")
- **Se puede:**
  - Nombre "Velox" con su ícono en la cabecera del toast (vía registro).
  - El logo de Velox recortado en círculo como `appLogoOverride`: el halo del glifo queda bien en círculo.
  - Título en una sola línea y el cuerpo debajo.
  - Sonido estándar de notificación.
- **No se puede:** cambiar el fondo, los colores ni la tipografía del toast. Los define Windows según el tema claro u oscuro y el color de énfasis del usuario.
- **Lo descarté:**
  - Imagen "hero" o banner de marca: recargaba un aviso que sale seguido.
  - Texto de atribución: repetía "Velox", que ya está en la cabecera.

## Checks
- `pnpm build`: OK.
- `node --test tests/*.test.ts`: 124/124 OK.
- `cargo test --lib commands::notify` (toolchain GNU, `target-lanes`): 5/5 OK, sin warnings en el módulo nuevo.

## Cómo probarlo
1. El líder compila e instala con `build-release.ps1`; luego cierra y abre Velox.
2. Deja una sesión con un agente trabajando, cambia a otra ventana y espera a que termine. El toast debe decir **Velox**, llevar su ícono en la cabecera y el logo circular a la izquierda.
3. Haz click en el toast mientras está en pantalla: debe traer Velox al frente y abrir esa sesión.
4. Para revisar el registro: `reg query HKCU\Software\Classes\AppUserModelId\dev.velox.ade`.

## Lo que no probé
- No vi el toast real en pantalla: no corrí `build-release` ni abrí Velox (lo hace el líder).
- El click sobre un toast que ya está en el Centro de actividades sigue sin abrir la sesión. Pasaba igual antes, porque un exe sin instalar no tiene activador COM.
- Windows puede guardar en caché el nombre y el ícono de un AUMID. Si en la primera prueba aparece genérico, debería corregirse al registrarse de nuevo en el siguiente arranque.
