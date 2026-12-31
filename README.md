# Velox

**All your AI coding agents in one Windows app.** Run Claude Code, Antigravity, Codex and OpenCode side by side, and let the idle ones sleep so they stop using memory.

[Download for Windows](https://github.com/zredo19/velox/releases/latest) · [Website](https://velox.exotype.cl/) · [Features](docs/features/README.md) · [Español](README.es.md)

![Velox with two agents open side by side](landing/public/work/reel-workspace.webp)

## What you can do

- **Open any agent in any folder.** Press `Ctrl+N`, pick an agent and start. Velox finds the agents and accounts you already have.
- **Free up memory.** Sessions idle for 20 minutes go to sleep and close their processes. Click one to continue its conversation. You can change the time or keep a session awake.
- **Let agents work together.** Sessions can message each other, and an agent can start helpers in their own Git worktree.
- **Review the work.** See changes, leave comments, commit and open pull requests without leaving the app.
- **Share tools between agents.** MCP servers start when an agent needs them and stop when idle.
- **Continue from your phone or with a teammate.** Pair your phone with a QR code, or share a session over an encrypted peer-to-peer connection. Both are optional.
- **Make it yours.** Animated themes, light and dark modes, music and a full-screen HUD.

![Graph of agents sending messages to each other](landing/public/work/reel-graph.webp)

## Install

1. Download `Velox_<version>_x64-setup.exe` from the [latest release](https://github.com/zredo19/velox/releases/latest).
2. Run it. Velox works on 64-bit Windows 10 and 11.
3. Open Velox and pick an agent. If one is missing, Velox can install it for you.

The installer is not code-signed yet, so Windows may show a "Windows protected your PC" warning. Only continue if you downloaded it from this repository: choose **More info → Run anyway**.

Velox updates itself: it checks for new versions in the background and notifies you when one is available; it downloads after you click Update Velox and installs when you close or restart it. You need your own account for each agent.

## Shortcuts

| Keys | Action |
|---|---|
| `Ctrl+N` | New session |
| `Ctrl+K` | Command palette |
| `Ctrl+1` … `Ctrl+9` | Go to a session |
| `Ctrl+Tab` | Next session |
| `Ctrl+Shift+S` | Split view |
| `Ctrl+Shift+D` | Git changes |
| `Ctrl+Shift+H` | Put the current session to sleep |
| `Ctrl+Shift+T` | Themes |
| `Ctrl+/` | All shortcuts |

## Build from source

You need Windows, Node.js, [pnpm](https://pnpm.io/), Rust and the [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/).

```bash
git clone https://github.com/zredo19/velox.git
cd velox
pnpm install
pnpm tauri dev
```

`pnpm tauri build` creates the app. Velox is built with Tauri, Rust and React; see the [architecture](docs/ARCHITECTURE.md) and the [feature map](docs/features/README.md).

## Feedback

Found a bug or have an idea? [Open an issue](https://github.com/zredo19/velox/issues). Include your Windows version, your Velox version and the steps to repeat the problem.

## License

[MIT](LICENSE). Third-party components keep their own licenses. Product names and logos belong to their owners; Velox is an independent project, not affiliated with or endorsed by them.
