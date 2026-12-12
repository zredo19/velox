# Carril B · Fondo animado que reacciona a los agentes y a la música

Lee primero `docs/briefs/carriles-dic11.md` (reglas comunes).
Sesión `e02a2cd3` · rama `feat/fondo-reactivo` · worktree `D:\Workspace\velox-wt\fondo`.

## Contexto
- El sistema de escenas está en `src/themes/`. Lo principal:
  - `types.ts`: las interfaces `Scene` y `SceneLayer` (con `fps`, `box()`, `isDirty`, `draw`) y `SceneMode`: `live`, `slow` (ventana sin foco) y `paused`.
  - `registry.ts`: temas, `THEME_OPTIONS` y paletas xterm.
  - `sceneFactories.ts`: mapa id → `createXScene(mode)`.
  - `sceneWorker.ts` y `sceneWorkerProtocol.ts`: las escenas se dibujan en un **Worker** con `OffscreenCanvas`.
  - `ThemeBackground.tsx`: monta el worker y le manda `init`, `switch`, `resize` y `mode`.
  - `sceneIntensity.ts`: opacidad de la escena y del emblema.
  - Hay ejemplos en `custom/customScenes.ts`, `claude/`, `agy/`, `codex/`, `opencode/` y `shared/`.
- El selector de temas (`ThemePickerModal.tsx`) es del Iturra. Lee `THEME_OPTIONS` del registry, así que agregar el tema ahí debería bastar. **No edites `ThemePickerModal.tsx`.** Si es imprescindible, avísale al líder antes.

## Qué hacer
1. **Un tema nuevo con escena animada reactiva**, con variantes oscura y clara. El nombre lo eliges tú (por ejemplo "Pulso" o "Aurora"). Va en un archivo propio, por ejemplo `src/themes/custom/pulseScene.ts`, registrado en `sceneFactories.ts` y `registry.ts` (`AgentThemeId`/`CustomThemeId`, metadatos, swatches y paleta xterm legible).
2. **Señales del contrato hacia el worker:**
   - En `ThemeBackground.tsx`, suscríbete a `subscribeAmbient` y manda al worker un mensaje nuevo `{ type: "ambient", working, blocked, idle, musicPlaying, palette }`. Agrégalo a `sceneWorkerProtocol.ts`.
   - Manda el mensaje solo cuando algo cambie, y como máximo unas 4 veces por segundo.
   - Para los conteos usa `agentCounts(ambient.agents)`.
   - En el worker, pásalo a la escena con un método opcional `setAmbient?(signals)` en la interfaz `Scene` (`types.ts`). Las escenas que no lo implementan no cambian.
3. **Cómo reacciona la escena** (con interpolación suave, nada de saltos):
   - Agentes `working` → más energía: velocidad, densidad o brillo, con un tope.
   - Agentes `blocked` (te están esperando) → un pulso cálido y suave de "atención". Que se note, pero sin molestar.
   - Todo `idle` → calma.
   - `musicPlaying` → una respiración rítmica suave (no hay análisis de audio, así que simúlala a unos 90–110 bpm).
   - `palette` (colores de la portada de Spotify) → si existe, la escena toma esos colores con un cross-fade de ~1.5 s. Si no, usa los colores del tema.
4. **Rendimiento y legibilidad:**
   - Respeta `SceneMode`: en `slow` dibuja el estado actual sin animar caro, y en `paused` no dibuja nada.
   - Usa `isDirty` para no repintar si nada cambió, y separa en capas lo estático de lo que se mueve.
   - Nada que tape el texto de la terminal. Respeta `sceneIntensity`.
   - Que se vea bien en modo claro y oscuro.
5. **Tests:** amplía `tests/themes.test.ts` o crea uno nuevo. Al menos:
   - El tema nuevo está registrado y tiene escena en los dos modos.
   - La lógica pura de interpolación y mapeo de señales (sácala a funciones puras) da lo esperado.

## Fuera de alcance
- No toques Spotify (`SpotifyPanel`, `useSpotify`, `spotify*.ts`): la paleta te llega por `ambient`.
- No cambies los temas existentes, salvo lo mínimo para que compile el método opcional nuevo.

## Entrega
- Escribe `docs/briefs/carril-b-resultado.md`, commitea y avísale al líder con `velox msg "f3357f11" "..."`.
