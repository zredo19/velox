# Carril A · Resultado — Spotify: letras sincronizadas + colores de portada

Rama: `feat/spotify-letras-colores` · Worktree: `D:\Workspace\velox-wt\spotify`

## Qué se hizo

### 1. Letras sincronizadas (LRCLIB)
- **Backend Rust (`src-tauri/src/spotify/lyrics.rs`, `mod.rs`, `commands/spotify.rs`, `lib.rs`):**
  - Nuevo comando IPC `spotify_lyrics(artist, track, album, duration_ms)` que consulta primero `GET https://lrclib.net/api/get` (con `artist_name`, `track_name`, `album_name` opcional y `duration` en segundos cuando está en `1..=3600`) y, si devuelve `404`/`400`, hace fallback a `GET https://lrclib.net/api/search?track_name=&artist_name=` eligiendo el mejor resultado dentro de `±3 s` (priorizando letra sincronizada > plana > instrumental y menor diferencia de duración). Si Spotify entrega varios artistas separados por coma y no hay match, reintenta `/api/search` con el artista principal.
  - Reutiliza `SpotifyService.http` con `User-Agent: Velox (https://github.com/zredo19/velox)` y timeout de `8 s`.
  - Caché en memoria (`LyricsCache`, hasta 256 entradas) que almacena tanto aciertos como "no encontrado" (TTL de 30 min para misses; errores transitorios de red no se cachean).
- **Lógica pura frontend (`src/lib/lyrics.ts` + `tests/lyrics.test.ts`):**
  - `parseLrc(text)`: devuelve `{ timeMs, text }[]` ordenado, soporta `[mm:ss.xx]`, `[mm:ss.xxx]`, `[mm:ss.x]`, `[mm:ss:xx]`, `[mm:ss]`, múltiples marcas de tiempo por línea, `[offset:+/-ms]` (en cualquier posición del archivo), limpia marcas inline `<mm:ss.xx>` e ignora etiquetas de metadatos (`[ar:]`, `[ti:]`, etc.).
  - `activeLineIndex(lines, positionMs)`: búsqueda binaria `O(log n)`.
- **UI en `src/components/SpotifyPanel.tsx`:**
  - Nueva pestaña **"Letra"** (`Lyrics`) junto a `Playlists` y `Me gusta` (con claves bilingües en `src/i18n/en.ts` y `src/i18n/es.ts` bajo `// ---- Carril A ----`).
  - Resalta la línea activa y la centra con auto-scroll suave (respetando `prefers-reduced-motion`).
  - Al scrollear manualmente (rueda, touch, scrollbar o teclado) pausa el auto-scroll por 5 segundos y muestra el botón flotante *"Seguir letra"* / *"Follow lyrics"*.
  - Al hacer clic en una línea hace `spotifySeek(line.timeMs)` y reanuda el seguimiento.
  - Cubre todos los estados: sin canción, cargando, error con reintentar, instrumental, sin letra y letra plana (sin sincronización).
  - Usa `requestAnimationFrame` solo cuando la vista está montada, reproduciendo, con letra sincronizada, ventana visible y con foco; si la ventana pierde el foco pero sigue visible usa un único `setTimeout` hasta la siguiente línea; si está oculta, pausada o cerrada, no corre ningún loop ni timer.

### 2. Colores de la portada + contrato `ambient`
- **Cuantización pura (`src/lib/albumPalette.ts` + `tests/albumPalette.test.ts`):**
  - `extractAlbumPalette(rgba)` implementa *median cut* sobre los píxeles RGBA (`~64×64`), descarta casi negros, casi blancos y grises sin saturación cuando hay alternativas cromáticas, cae a tonos medios/grises en portadas monocromáticas y devuelve siempre de 3 a 5 colores `#rrggbb` con el dominante primero (o `[]` si no hay píxeles opacos).
  - Helpers puros `readableAccent(hex, mode)` (contraste WCAG AA+ ≥ 5:1 contra superficies claras y oscuras de Velox) y `paletteBackdrop(palette, mode)`.
- **Lectura de píxeles + fallback CORS (`src/lib/albumArt.ts` + `spotify_cover_data_url`):**
  - Carga `track.image` en `<img crossOrigin="anonymous">` y la dibuja en un `<canvas>` `64×64`, con caché por URL (hasta 128 entradas) y deduplicación de solicitudes concurrentes.
  - Si el canvas queda *tainted* por CORS o falla la carga directa, hace fallback al comando Rust `spotify_cover_data_url(url)` que valida estrictamente que el host sea HTTPS de Spotify CDN (`*.scdn.co` / `*.spotifycdn.com`), limita el tamaño a 2 MB y devuelve un `data:image/...;base64,...`.
- **Publicación en `src/lib/ambient.ts` (`src/hooks/useSpotify.ts` + `src/hooks/useFlow.ts`):**
  - Sin modificar `src/lib/ambient.ts` ni `FlowMusic.tsx` ni `App.tsx`.
  - Se exportaron `getFlowState()` y `subscribeFlow()` en `src/hooks/useFlow.ts` para que `useSpotify.ts` publique `setAmbient({ musicPlaying: spotifyPlaying || flowPlaying })` apenas cambia cualquiera de los dos.
  - Publica `setAmbient({ albumPalette })` al cambiar la canción y `null` cuando no hay canción (con guarda de secuencia para evitar condiciones de carrera).
- **Paleta aplicada en `SpotifyPanel.tsx`:**
  - Degradado suave con crossfade (`700 ms`) detrás de `NowPlaying` y `LyricsView` al cambiar de canción, y color de acento legible (`readableAccent`) en la línea activa, barra de progreso y controles, adaptado reactivamente a modo claro y oscuro (`data-color-mode`).

## Archivos tocados

### Nuevos
- `src-tauri/src/spotify/lyrics.rs`
- `src/lib/lyrics.ts`
- `src/lib/albumPalette.ts`
- `src/lib/albumArt.ts`
- `tests/lyrics.test.ts`
- `tests/albumPalette.test.ts`
- `docs/briefs/carril-a-resultado.md`

### Modificados
- `src-tauri/src/spotify/mod.rs` (registra módulo `lyrics`, exporta `SpotifyLyrics`, agrega `lyrics_cache` en `SpotifyService`)
- `src-tauri/src/commands/spotify.rs` (comandos `spotify_lyrics` y `spotify_cover_data_url`)
- `src-tauri/src/lib.rs` (2 líneas en `invoke_handler`, una por comando nuevo)
- `src/lib/spotify.ts` (tipo `SpotifyLyrics` y métodos `lyrics` y `coverDataUrl`)
- `src/hooks/useFlow.ts` (exporta `getFlowState` y `subscribeFlow`)
- `src/hooks/useSpotify.ts` (publica `albumPalette` y `musicPlaying` al store `ambient`)
- `src/components/SpotifyPanel.tsx` (pestaña Letra, sincronización, auto-scroll, seek y paleta con crossfade)
- `src/i18n/en.ts` y `src/i18n/es.ts` (bloque `// ---- Carril A ----` al final)

Ningún archivo de la zona prohibida ni `src/themes/` ni `src/lib/ambient.ts` fue modificado.

## Checks ejecutados

- `pnpm build` (`tsc --noEmit && vite build`): OK sin errores.
- `node --test tests/*.test.ts`: **104/104** tests OK (incluye `lyrics.test.ts`, `albumPalette.test.ts` e `i18n.test.ts`).
- `$env:CARGO_TARGET_DIR="D:\Workspace\velox\src-tauri\target-lanes"; cargo +stable-x86_64-pc-windows-gnu check --manifest-path src-tauri/Cargo.toml`: OK (0 errores, 0 warnings).
- `cargo +stable-x86_64-pc-windows-gnu test --manifest-path src-tauri/Cargo.toml --lib spotify::lyrics`: **5/5** tests OK.

## Cómo probarlo (cuando el Líder compile el binario integrado)

1. Abrir el panel de música → pestaña **Spotify** y reproducir una canción con letra sincronizada (por ejemplo una canción conocida).
2. Cambiar a la pestaña **Letra** (`Lyrics`): verificar que resalta la línea actual, centra con auto-scroll suave, que al hacer clic en cualquier verso salta a ese segundo, y que al scrollear con la rueda aparece el botón *"Seguir letra"* y pausa el auto-scroll ~5 s.
3. Probar una canción instrumental, una canción con solo letra plana y una sin letra en LRCLIB para ver cada estado.
4. Cambiar de canción con portadas de colores distintos y alternar modo claro/oscuro (`Ctrl+Shift+L`): comprobar la transición suave del degradado y la legibilidad del acento en ambos modos.
5. Verificar en Carril B / C (o inspeccionando `getAmbient()`) que `albumPalette` cambia por canción (`null` al detener/sin canción) y `musicPlaying` es `true` tanto con Spotify como con Modo Flow.

## Qué no se probó

- Prueba manual en vivo dentro del WebView de Velox contra una cuenta de Spotify activa y respuestas reales de `lrclib.net` / `i.scdn.co` (no se compiló ni instaló el `.exe` por indicación del brief).

## Dudas / notas para el Líder

- Ningún bloqueo ni cambio al contrato `src/lib/ambient.ts`.
- Se agregó el comando extra `spotify_cover_data_url` (registrado en `lib.rs` junto a `spotify_lyrics`) como fallback CORS para el canvas, restringido exclusivamente a hosts HTTPS de Spotify (`*.scdn.co` y `*.spotifycdn.com`) con tope de 2 MB.
- `src/hooks/useFlow.ts` solo sumó dos exports de lectura/suscripción (`getFlowState`, `subscribeFlow`) sin tocar `FlowMusic.tsx` ni `App.tsx`.

---

## Bug letra (corrección tras prueba real en `velox.exe`)

### Causa raíz de los 3 síntomas

`FlowPanel` se monta dentro de `<FlowMusicButton />`, que es descendiente DOM directo del `<header>` de `TitleBar.tsx` (`<header className="velox-titlebar ... whitespace-nowrap">`). Como `white-space` se hereda en CSS y `FlowPanel` no lo restablecía, todo `SpotifyPanel` heredaba `white-space: nowrap`.

1. **La letra se iba hacia el lado (barra de scroll horizontal):** cada verso sincronizado en `LyricsView` se renderizaba como `<button className="w-full ...">` sin `block` ni `flex`. En HTML/CSS, `<button>` es `display: inline-block` por defecto; bajo `white-space: nowrap` heredado del `<header>`, los 28 botones de `"Si Estás Pensando Mal de Mí"` (cada uno de `width: 100%`) se alinearon **uno al lado del otro en una sola fila horizontal** de ~9.200 px de ancho en lugar de apilarse en vertical. Según la especificación de CSS Overflow, `overflow-y: auto` convierte `overflow-x: visible` en `overflow-x: auto`, haciendo aparecer la barra horizontal minúscula abajo a la izquierda.
2. **Se quedaba pegada en una sola línea ("No calculé mis intenciones"):** como los 28 versos compartían la misma coordenada vertical (`y = 32px`, sin overflow vertical: `scrollHeight <= clientHeight`), en el minuto `1:45` el índice activo sí había avanzado al verso 11 (`"Un aspirante a conseguir"`, por eso el verso 0 aparecía gris atenuado `isPast`), pero los versos 1..27 estaban miles de píxeles fuera de pantalla a la derecha y `scrollTo({ top })` siempre quedaba en `0`.
3. **"Seguir letra" no hacía nada:** al hacer clic, `resumeAutoScroll` llamaba a `scrollTo({ top: targetTop })` sobre un contenedor sin recorrido vertical (`maxScroll === 0`, con `scrollTop` ya en `0`), por lo que el botón no movía nada. Además, el cálculo con `row.offsetTop` era sensible a contenedores intermedios y el timer sin foco no se reprogramaba al hacer `seek`.

### Qué se cambió

- **`src/components/SpotifyPanel.tsx`:**
  - Se restableció `whitespace-normal` en los contenedores raíz de `SpotifyPanel` (`AppSetupView`, `LoginView`, fallback y panel principal) y en `LyricsView`, aislando el panel del `whitespace-nowrap` heredado de `TitleBar`.
  - En `LyricsView` (sincronizada): el contenedor scrolleable usa `overflow-y-auto overflow-x-hidden whitespace-normal`, los versos viven dentro de un `<div className="flex flex-col gap-1 px-3.5 pt-12 pb-36">` y cada `<button>` lleva explícitamente `block w-full shrink-0 text-left whitespace-normal break-words`. La vista de letra plana también suma `overflow-x-hidden whitespace-normal` y `break-words`.
  - El centrado ahora usa `computeCenteredScrollTop(...)` a partir de `getBoundingClientRect()` (inmune a `offsetParent`) y hace snap inmediato al abrir la pestaña a mitad de canción, luego scroll suave en avances y al pulsar **"Seguir letra"** (con un contador `followNonce` que ejecuta el scroll tras el commit de React y recomputa el índice activo más reciente).
  - Se agregó `sp.positionAt` a las dependencias del loop de sincronización para reprogramar el timer sin foco tras un `seek`, y `pauseAutoScroll` ignora rueda/scroll si la letra entra entera sin overflow.
- **`src/lib/lyrics.ts` y `src/hooks/useSpotify.ts`:**
  - Se extrajeron funciones puras testeadas: `interpolatedPositionMs` (con guarda para `positionAt <= 0`), `activeLineAtTime` y `computeCenteredScrollTop`. `spotifyPosition` delega en `interpolatedPositionMs`.
- **`tests/lyrics.test.ts`:**
  - Tests con el LRC real de *"Si Estás Pensando Mal de Mí"* (Los Bunkers) validando avance hasta `1:45` (verso 11), pausas e instrumental, guarda de `positionAt === 0`, centrado vertical y recentrado tras scroll manual ("Seguir letra"), y guarda estructural contra la regresión de `whitespace-nowrap` / `inline-block` en `LyricsView`.

### Verificación

- `node --test tests/*.test.ts`: **130/130** tests OK (incluye los nuevos tests de regresión en `tests/lyrics.test.ts`).
- `pnpm build` (`tsc --noEmit && vite build`): OK sin errores.
- No se modificó Rust ni ningún archivo de la zona prohibida (`TitleBar.tsx` y `FlowMusic.tsx` intactos).

