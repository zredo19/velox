# Carril B · Resultado — Tema reactivo Aurora

- **Sesión:** `e02a2cd3`
- **Rama:** `feat/fondo-reactivo`
- **Worktree:** `D:\Workspace\velox-wt\fondo`

## Qué se hizo

1. **Tema nuevo `aurora` ("Aurora" en modo oscuro / "Aurora Mist" en modo claro):**
   - Registrado en `CustomThemeId` (`src/themes/types.ts`), `THEME_MAP` y `THEME_OPTIONS` (`src/themes/registry.ts`), `SCENES` (`src/themes/sceneFactories.ts`) y traducciones `themes.desc.aurora` / `themes.descLight.aurora` en `src/i18n/en.ts` y `src/i18n/es.ts` (bloque `// ---- Carril B ----`).
   - Paletas xterm oscuras y claras con contraste verificado: el modo claro usa papel atmosférico `#E1E8F4` (luminancia `0.802`), texto `#141B2E` (`> 13:1`) y los 16 colores ANSI `>= 4.5:1` (validado por `tests/themes.test.ts`).
   - Ambos bases (`#0B0D14` y `#E1E8F4`) armonizan con los tokens por defecto de `src/index.css` sin necesidad de tocar la zona prohibida.

2. **Puente de señales `ambient` hacia el worker:**
   - Nuevo tipo `SceneAmbientSignals` y método opcional `setAmbient?(signals)` en `Scene` (`src/themes/types.ts`) y `SceneLoop` (`src/themes/shared/sceneLoop.ts`). Las escenas existentes no cambian.
   - Nuevo mensaje `{ type: "ambient", working, blocked, idle, musicPlaying, palette }` en `SceneWorkerRequest` (`src/themes/sceneWorkerProtocol.ts`), manejado y cacheado en `src/themes/sceneWorker.ts` para aplicarse de inmediato al cambiar de tema.
   - En `src/themes/ThemeBackground.tsx`, suscripción a `subscribeAmbient` usando `src/themes/ambientBridge.ts`: deriva conteos con `agentCounts(ambient.agents)`, suprime duplicados por valor y aplica throttle leading + trailing a `250 ms` (máx. 4 mensajes/s), soportando tanto Worker como el fallback en main thread.

3. **Escena reactiva en 4 capas y lógica pura (`auroraMath.ts` + `auroraScene.ts`):**
   - **Capa 0 (`starfield`, `fps: 0`):** campo estático de micro-estrellas / destellos suaves pintado una sola vez por resize.
   - **Capa 1 (`auroraVeil`, `fps: 15`):** 3 cortinas de aurora dibujadas en un buffer offscreen de baja resolución (`<= 320×180`) y escaladas suavemente (sin `ctx.filter: blur`), más un baño cálido suave en borde superior/esquina cuando hay agentes `blocked`.
   - **Capa 2 (`resonanceCore`, `fps: 24`, 3.er canvas):** prisma armónico + anillo de puntos en la zona superior derecha; al ser la 3.ª capa respeta automáticamente `sceneIntensity` (`subtle` / `balanced` / `vivid`).
   - **Capa 3 (`motes`, `fps: 20`):** motas ligeras solo sobre el área de la terminal, cuya densidad, velocidad y matiz cálido reaccionan sin tapar el texto.
   - **Reacciones con interpolación suave (sin saltos):**
     - `working` → sube energía (`0..1` con curva asintótica y tope en `1.0` a partir de 5 agentes), integrando `flowPhase` de forma incremental para evitar saltos de fase.
     - `blocked` → pulso cálido ámbar suave (`~0.42 Hz`) y ondas expansivas tenues en el núcleo.
     - Todo `idle` → calma (velocidad baja, ~12 motas suaves).
     - `musicPlaying` → respiración rítmica suave simulada a `100 BPM` (medio compás + acento suave).
     - `palette` → normalización de luminancia/saturación según modo claro/oscuro y cross-fade suave de `1.5 s` (vuelve a los colores de Aurora al quedar `null` o vacía).
   - **Rendimiento y `SceneMode`:** cero capas a 60 fps; en `slow` solo converge transiciones pendientes y `isDirty` devuelve `false` apenas estabiliza (0 repintados); en `paused` no se ejecuta nada.

## Archivos tocados

### Nuevos
- `src/themes/ambientBridge.ts`
- `src/themes/custom/auroraMath.ts`
- `src/themes/custom/auroraScene.ts`
- `tests/aurora.test.ts`
- `docs/briefs/carril-b-resultado.md`

### Editados
- `src/themes/types.ts`
- `src/themes/sceneWorkerProtocol.ts`
- `src/themes/shared/sceneLoop.ts`
- `src/themes/sceneWorker.ts`
- `src/themes/ThemeBackground.tsx`
- `src/themes/sceneFactories.ts`
- `src/themes/registry.ts`
- `src/i18n/en.ts` (bloque `// ---- Carril B ----` al final)
- `src/i18n/es.ts` (bloque `// ---- Carril B ----` al final)
- `tests/themes.test.ts` (se añadió `"aurora"` a `ALL_THEME_IDS`)

No se tocó ningún archivo de la zona prohibida, ni `src/lib/ambient.ts`, ni `src/App.tsx`, ni código Rust.

## Checks ejecutados

- `node --test tests/*.test.ts` → **95/95 tests pasaron** (incluyendo los tests nuevos en `tests/aurora.test.ts` y las verificaciones de contraste/i18n en `tests/themes.test.ts` y `tests/i18n.test.ts`).
- `pnpm build` (`tsc --noEmit && vite build`) → **exit 0**, bundle generado sin errores (incluye `sceneWorker` y `sceneFactories`).

## Cómo probarlo

1. Al integrar las ramas y compilar Velox, abrir **Temas y fondos** (`Ctrl+Shift+T`) y seleccionar **Aurora** (en modo oscuro o **Aurora Mist** en modo claro) con animación activada.
2. Probar intensidad del fondo (`Sutil` / `Equilibrado` / `Vivo`) para verificar que el núcleo superior derecho se atenúa correctamente y el texto de terminal sigue nítido.
3. Dejar sesiones en `idle` (calma), poner 1–4 agentes en `working` (suben velocidad, brillo y densidad con tope) y provocar un estado `blocked` (aparece el pulso ámbar cálido y ondas suaves).
4. Reproducir música / Spotify (integrado con Carril A): confirmar la respiración rítmica (~100 BPM) y el cross-fade de ~1.5 s hacia los colores de la portada (y retorno suave al pausar/quitar portada).
5. Quitar foco a la ventana (`slow`) y minimizar (`paused`) para confirmar caída de uso de CPU/GPU.

## Qué no se probó

- Prueba visual interactiva dentro de la app Tauri compilada con WebView2 y Spotify real (no se ejecutó `build-release.ps1` ni se integró Carril A en esta rama, según las reglas del carril).

## Dudas / notas para el líder

- No fue necesario tocar `ThemePickerModal.tsx` ni `src/index.css`: el tema aparece solo desde `THEME_OPTIONS` y usa los tokens base de cromo (`#0B0D12` / `#E3EAF4`), que coinciden con las bases de Aurora (`#0B0D14` / `#E1E8F4`).
- Opcional post-merge (después del PR del Iturra): si quieres darle un acento teal propio a la barra/sidebar cuando `[data-agent-theme="aurora"]` esté activo, se puede añadir un bloque CSS pequeño en `src/index.css` con `--velox-accent: #2DD4BF` (oscuro) y `#0B7A75` (claro).
