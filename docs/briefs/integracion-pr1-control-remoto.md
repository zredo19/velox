# Encargo: integrar todo en `main` + modo "control total" entre compañeros

Eres la sesión **Velox trabajo**. Rodolfo quiere que su compañero Benjamín (GitHub `SrDip12`)
solo tenga que hacer `git pull` en `zredo19/velox` y quede con **todo**: su propio PR, Velox
Online, la mensajería entre sesiones, los arreglos de persistencia/ícono y una opción nueva de
control total. Trabaja sola de principio a fin; responde y documenta en español.

## Reglas duras

- **Nunca cierres ni mates el Velox que está corriendo** (`D:\Workspace\velox\src-tauri\target\release\velox.exe`).
  Ahí viven todas las sesiones, incluida tú. Tampoco sobrescribas ese exe: compila con tu propio
  `CARGO_TARGET_DIR` (por ejemplo `D:\Workspace\velox\src-tauri\target-integ`).
- **No toques** `D:\Workspace\velox-wt\persist` ni `D:\Workspace\velox-online\*` (worktrees de otras
  sesiones). Solo léelos.
- Trabaja en un worktree tuyo: `D:\Workspace\velox-wt\integ`, rama `integ/main`.
- Sin `--force`, sin reescribir `github/main`, sin `--no-verify`. No subas secretos ni carpetas `target*`.
- Las pruebas con la app las haces en **instancias aisladas** (ver `docs/online/TESTING.md` y los
  scripts de `scripts/`), nunca en el Velox de Rodolfo.

## Situación del repo (ya investigada)

- Remoto: `github` → `https://github.com/zredo19/velox.git`.
- **`github/main` (7a710d1) NO comparte historia con las ramas locales.** Es un commit único cuyo
  contenido es igual al commit local `73e91b9` ("wip: snapshot…"), salvo `docs/briefs/diseno-resultado.md`.
  O sea: todo el trabajo local posterior a `73e91b9` hay que trasladarlo encima de `github/main`.
- **PR #1 de SrDip12** (base `main`, head `SrDip12:main`, 3 commits, último `0b0d9c5`): temas
  animados, Command Palette, code-splitting, listener `pty-output` multiplexado, coalescing en
  `TerminalPane`, `rust-toolchain.toml`. 33 archivos, todo frontend salvo el toolchain.
  Tráelo con `git fetch github pull/1/head:pr-1`.
- **`feat/velox-online` (27f351a)**: Velox Online (team hub, WebSocket, MCP `velox-team`, UI de equipo)
  + mensajería directa entre sesiones (rama `feat/session-messaging`, ya mergeada ahí).
  Rango a trasladar: `73e91b9..feat/velox-online`.
- **`fix/session-persistence`** (worktree `velox-wt\persist`): la sesión **velox 1** la está
  terminando ahora (persistencia de sesiones, `links.rs`, hooks de Claude/agy, ícono). Todavía no
  hace commit. Espera a que la rama tenga commits nuevos sobre `30da208` y exista su informe
  (`docs/briefs/persistencia-icono-resultado.md` o similar). Mientras, avanza con lo demás.
  Puedes ver cómo va con `git -C D:\Workspace\velox-wt\persist log` / `status`. No le escribas.
  Ojo: esa rama y la de mensajería tocan los mismos archivos (arranque de PTY, identidad de sesión,
  `session/manager.rs`, `pty/manager.rs`, `lib.rs`). Conserva las dos funcionalidades.

## Parte 1: integración

1. Crea `integ/main` desde `github/main` y mergea `pr-1` **conservando los commits de SrDip12**
   (así el PR #1 aparece como mergeado cuando se haga push).
2. Traslada el trabajo local `73e91b9..feat/velox-online` encima (`git rebase --rebase-merges --onto`
   o cherry-picks; elige lo que deje la historia más limpia). Después, `fix/session-persistence`
   cuando velox 1 termine.
3. Conflictos esperables: `src/lib/tauri.ts`, `TerminalPane.tsx`, `Sidebar.tsx`, `SettingsModal.tsx`,
   `TitleBar.tsx`, `App.tsx`, `useSessions.ts`. Regla: **se quedan ambas cosas.** Las optimizaciones y
   temas de Benjamín, y la UI de equipo/vista remota/toasts de mensajería. Cuidado especial:
   - El listener `pty-output` multiplexado del PR no puede romper la vista remota de sesiones del
     compañero (snapshot inicial + bytes en vivo + escala sin redimensionar).
   - Los modales que el PR vuelve lazy deben seguir mostrando la sección Team en Ajustes.
   - El coalescing de output y la deduplicación de resize no pueden romper el tamaño fijo
     (cols/rows del dueño) de la vista remota.
4. Validación completa con tu `CARGO_TARGET_DIR`: `cargo test`, `cargo clippy -- -D warnings`,
   `pnpm build` y `cargo build --release`. Todo en verde.

## Parte 2: modo "control total" (aceptar automáticamente al compañero)

Hoy toda tarea que llega de otro PC muestra una tarjeta Accept/Reject (`team/hub.rs`, cerca de
`auto_approve_local`; config en `domain/config.rs`; UI en `src/components/team/TeamSettingsSection.tsx`).
Eso se mantiene como **comportamiento por defecto**. Mañana Rodolfo no va a estar y Benjamín quiere
seguir trabajando, así que se agrega:

- **Ajustes → Team, por cada compañero:** un interruptor **"Control total"** (apagado por defecto).
- **Tiene que ser mutuo:** solo se activa si **los dos** lo encendieron, cada uno para el otro.
  Cada Velox le comunica al otro su estado por el WebSocket (en el handshake y cuando cambia).
  En la UI se ve "Activo" o "Esperando a que <nombre> lo active".
- **Con el modo activo, entre esos dos compañeros:**
  - Las tareas (`team_send_task` y "Send task" en la UI) se entregan **directo**, sin tarjeta. Quedan
    registradas en un historial visible y salen como toast ("Benjamin → velox 1: …").
  - **Puede escribir directo en las sesiones compartidas del otro:** la vista remota deja de ser solo
    lectura y el teclado va a la terminal del dueño. Eso le da control real: responder diálogos de
    permisos de Claude/agy, Ctrl+C, flechas, Enter. Aquí no se filtran las teclas de control, porque
    ese es el punto, pero solo con el modo activo. Las tareas siguen saneadas como hoy.
  - Si la sesión destino está dormida, se despierta como en la mensajería local.
- **Límites que no se negocian:**
  - Solo afecta a las sesiones que el dueño compartió con el botón de transmisión. Lo no compartido
    sigue siendo invisible e inaccesible.
  - Apagar el interruptor (cualquiera de los dos) corta el control al instante, incluso con una vista
    remota abierta.
  - Siempre visible: un indicador en la barra de título ("Benjamin tiene control total") cuando el
    modo está activo.
  - Token y reglas de Tailscale sin cambios. Los mensajes de control desde un compañero sin el modo
    activo se rechazan en el backend (no basta con ocultarlo en la UI).
- **Tests:** unitarios para la lógica mutua (las 4 combinaciones de encendido y apagado y el cambio en
  caliente) y un test en `tests/team_tests.rs` con dos hubs: con el modo activo la tarea se entrega
  sin aprobación y el input remoto llega; sin el modo activo se rechaza.
- **Prueba real** con dos instancias aisladas (como en `docs/online/TESTING.md`): encender en una sola
  instancia no cambia nada; encender en las dos hace que una tarea llegue directo y que el teclado
  remoto funcione; apagar corta el acceso.

## Parte 3: entrega

1. Actualiza `docs/online/SETUP.md` y `README.md`: qué hace "Control total", cómo activarlo y cómo
   Benjamín actualiza (`git pull`, `pnpm install`, `pnpm tauri build` o `pnpm tauri dev`). Aclara que
   el MCP `velox-team` y el comando `velox` ahora se registran solos al arrancar.
2. Cuando **todo** esté en verde, incluida la rama de velox 1 ya integrada: `git push github integ/main:main`
   (fast-forward desde `github/main`; si no lo es, detente y explica por qué). Verifica con
   `gh pr view 1` que el PR quedó como mergeado. Si no se cerró solo, mergéalo desde `gh` sin
   reescribir historia.
3. No subas las ramas `online/lane-*`, `feat/*` ni `fix/*`; solo `main`.
4. Deja el informe en `docs/briefs/integracion-resultado.md` (en el repo y en el commit), con:
   qué entró, conflictos y cómo los resolviste, tests, qué probaste en las instancias aisladas,
   el commit final de `main` y los pasos exactos para Rodolfo (cambiar al exe nuevo) y para Benjamín.
5. Termina con un resumen corto en español en tu terminal.
