# Velox

**Todos tus agentes de programación en una sola app para Windows.** Usa Claude Code, Antigravity, Codex y OpenCode lado a lado, y deja que los inactivos se duerman para que no ocupen memoria.

[Descargar para Windows](https://github.com/zredo19/velox/releases/latest) · [Página web](https://velox.exotype.cl/) · [Funciones](docs/features/README.md) · [English](README.md)

![Velox con dos agentes abiertos lado a lado](landing/public/work/reel-workspace.webp)

## Qué puedes hacer

- **Abrir cualquier agente en cualquier carpeta.** Pulsa `Ctrl+N`, elige un agente y empieza. Velox encuentra los agentes y cuentas que ya tienes.
- **Liberar memoria.** Las sesiones sin uso durante 20 minutos se duermen y cierran sus procesos. Haz clic en una para seguir la conversación. Puedes cambiar el tiempo o mantener una sesión despierta.
- **Hacer que los agentes trabajen juntos.** Las sesiones pueden enviarse mensajes, y un agente puede crear ayudantes en su propio worktree de Git.
- **Revisar el trabajo.** Mira los cambios, deja comentarios, haz commits y abre pull requests sin salir de la app.
- **Compartir herramientas entre agentes.** Los servidores MCP arrancan cuando un agente los necesita y se detienen cuando no se usan.
- **Seguir desde el celular o con otra persona.** Conecta tu celular con un código QR, o comparte una sesión con una conexión cifrada directa entre equipos. Ambas opciones son opcionales.
- **Dejarlo a tu gusto.** Temas animados, modo claro y oscuro, música y un HUD a pantalla completa.

![Grafo de agentes que se envían mensajes](landing/public/work/reel-graph.webp)

## Instalar

1. Descarga `Velox_<versión>_x64-setup.exe` desde la [última versión](https://github.com/zredo19/velox/releases/latest).
2. Ejecútalo. Velox funciona en Windows 10 y 11 de 64 bits.
3. Abre Velox y elige un agente. Si te falta uno, Velox puede instalarlo.

El instalador aún no tiene firma de código, así que Windows puede mostrar el aviso "Windows protegió su PC". Continúa solo si lo descargaste desde este repositorio: elige **Más información → Ejecutar de todas formas**.

Velox se actualiza solo: busca versiones nuevas en segundo plano y te avisa cuando hay una disponible; la descarga cuando haces clic en Actualizar Velox y la instala al cerrarlo o reiniciarlo. Necesitas tu propia cuenta para cada agente.

## Atajos

| Teclas | Acción |
|---|---|
| `Ctrl+N` | Nueva sesión |
| `Ctrl+K` | Paleta de comandos |
| `Ctrl+1` … `Ctrl+9` | Ir a una sesión |
| `Ctrl+Tab` | Sesión siguiente |
| `Ctrl+Shift+S` | Vista dividida |
| `Ctrl+Shift+D` | Cambios de Git |
| `Ctrl+Shift+H` | Dormir la sesión actual |
| `Ctrl+Shift+T` | Temas |
| `Ctrl+/` | Todos los atajos |

## Compilar desde el código

Necesitas Windows, Node.js, [pnpm](https://pnpm.io/), Rust y los [requisitos de Tauri](https://v2.tauri.app/start/prerequisites/).

```bash
git clone https://github.com/zredo19/velox.git
cd velox
pnpm install
pnpm tauri dev
```

`pnpm tauri build` crea la app. Velox está hecho con Tauri, Rust y React; mira la [arquitectura](docs/ARCHITECTURE.md) y el [mapa de funciones](docs/features/README.md).

## Comentarios

¿Encontraste un error o tienes una idea? [Abre un issue](https://github.com/zredo19/velox/issues). Incluye tu versión de Windows, tu versión de Velox y los pasos para repetir el problema.

## Licencia

[MIT](LICENSE). Los componentes de terceros conservan sus propias licencias. Los nombres y logos de productos pertenecen a sus dueños; Velox es un proyecto independiente, sin afiliación ni respaldo de ellos.
