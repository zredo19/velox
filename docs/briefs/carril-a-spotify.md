# Carril A · Spotify: letras sincronizadas + colores de la portada

Lee primero `docs/briefs/carriles-dic11.md` (reglas comunes).
Sesión `8031ff57` · rama `feat/spotify-letras-colores` · worktree `D:\Workspace\velox-wt\spotify`.

## Contexto
- Panel: `src/components/SpotifyPanel.tsx`. Estado: `src/hooks/useSpotify.ts`. IPC: `src/lib/spotify.ts` y `src/lib/spotifyWeb.ts`.
- El backend hace todas las llamadas a la Web API: `src-tauri/src/spotify/` y `src-tauri/src/commands/spotify.rs`. Estos archivos son nuestros y nadie más los toca.
- `SpotifyState` trae `track` (name, artists, album, image, durationMs), `playing`, `positionMs` y `positionAt` (epoch ms de la medición). La posición actual es `positionMs + (playing ? Date.now() - positionAt : 0)`.

## 1. Letras sincronizadas
- Fuente: **LRCLIB** (gratis, sin API key): `GET https://lrclib.net/api/get?artist_name=&track_name=&album_name=&duration=<segundos>`. Si no encuentra nada, usa `GET /api/search?track_name=&artist_name=` y elige el resultado con la duración más cercana (±3 s). La respuesta trae `syncedLyrics` (formato LRC), `plainLyrics` e `instrumental`.
- La llamada se hace desde el **backend Rust**, para evitar CORS y CSP. Crea un comando nuevo `spotify_lyrics(artist, track, album, duration_ms)` en `src-tauri/src/spotify/` (por ejemplo `lyrics.rs`), expuesto en `commands/spotify.rs` y registrado en `lib.rs` (una línea).
  - Pon un User-Agent propio: `Velox (https://github.com/zredo19/velox)`.
  - Guarda en caché en memoria por canción (también los "no encontrado"), con un timeout razonable.
  - Usa el cliente HTTP que ya usa el módulo spotify.
- En el frontend, crea `src/lib/lyrics.ts` con funciones **puras** y testeadas (`tests/lyrics.test.ts`):
  - `parseLrc(text)` devuelve `{ timeMs, text }[]` ordenado. Soporta `[mm:ss.xx]`, varias marcas por línea y `[offset:]`, e ignora los tags de metadatos.
  - `activeLineIndex(lines, positionMs)` hace búsqueda binaria.
- La UI vive en `SpotifyPanel`: una vista o pestaña "Letra" (`Lyrics`).
  - Resalta la línea actual y hace auto-scroll suave para centrarla.
  - Si el usuario scrollea a mano, pausa el auto-scroll unos segundos.
  - Al hacer click en una línea, hace `seek` a ese tiempo.
  - Casos a cubrir: cargando, sin letra, instrumental y solo letra plana (sin sync).
  - Refresca con `requestAnimationFrame` solo mientras la vista está visible y sonando. Si no, no corre nada.

## 2. Colores de la portada
- Crea `src/lib/albumPalette.ts` con una función pura testeada (`tests/albumPalette.test.ts`).
  - Recibe los píxeles RGBA (`Uint8ClampedArray`) de la portada reducida a unos 64×64 y devuelve 3 a 5 colores `#rrggbb`, el dominante primero.
  - Usa cuantización simple (median cut o k-means chico).
  - Descarta los casi negros, casi blancos y grises sin saturación cuando hay alternativas.
- Para leer los píxeles, carga `track.image` en un `<img crossOrigin="anonymous">` y dibújalo en un canvas.
  - Si el canvas queda "tainted" por CORS, agrega un comando backend que baje la imagen y la devuelva como data URL o bytes.
  - Haz caché por URL.
- Publica en el contrato, desde `useSpotify.ts` o un módulo chico tuyo:
  - `setAmbient({ albumPalette })` cuando cambia la canción, y `null` si no hay canción.
  - `setAmbient({ musicPlaying })` = Spotify sonando **o** Flow sonando. El estado de Flow está en `src/hooks/useFlow.ts`: lo puedes leer o suscribirte, pero no edites `FlowMusic.tsx`.
- Usa la paleta en el propio panel de Spotify: un degradado suave detrás de la portada o la letra, y el color de acento de la línea activa. Que se lea bien en tema claro y oscuro. Haz transiciones suaves al cambiar de canción.

## Fuera de alcance
- **No toques `src/themes/`.** El fondo animado que usa la paleta es del carril B: tú solo la publicas en `ambient`.
- Nada de análisis de audio (la API de audio-analysis de Spotify ya no está disponible para apps nuevas).

## Entrega
- Escribe `docs/briefs/carril-a-resultado.md`, commitea y avísale al líder con `velox msg "f3357f11" "..."`.
