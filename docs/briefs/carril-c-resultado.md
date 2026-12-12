# Carril C (Parte 1) — Resultado: Panel "Tu día"

Rama: `feat/stats-dia` · Worktree: `D:\Workspace\velox-wt\stats`

## Qué se hizo

1. **Reducer puro y persistencia (`src/lib/dailyStats.ts` + `tests/dailyStats.test.ts`)**
   - Almacena por día local (`YYYY-MM-DD`) en `localStorage` bajo la clave `velox.dailyStats.v1`:
     - `agentWorkingMs`: suma acumulada del tiempo en estado `working` entre todas las sesiones activas simultáneamente.
     - `peakConcurrent`: máximo de agentes trabajando en paralelo ese día.
     - `sessionsOpened`: cantidad de IDs de sesión distintos aparecidos en estado no nulo ese día (persiste `seenSessionIds` para evitar doble conteo tras reinicios el mismo día e ignora entradas `null` de sesiones cerradas).
     - `flowFocusMs`: tiempo con sesión de foco Flow activa (`focusEndsAt !== null`).
     - `musicMs`: tiempo con música sonando (Spotify vía `ambient.musicPlaying` o Flow vía `useFlow().playing`, combinados sin doble conteo).
     - `blockedCount`: cantidad de transiciones de agentes hacia el estado `blocked`.
   - Casos borde implementados y cubiertos por 12 tests unitarios:
     - Reparto exacto entre días locales al cruzar la medianoche (usando límites locales con `new Date(y, m, d + 1, 0, 0, 0, 0)` para soportar cambios de horario).
     - Cierre limpio (`close` en `beforeunload`/`pagehide`) que cierra tramos abiertos y limpia el checkpoint para evitar horas fantasma al reabrir.
     - Recuperación tras cierre abrupto/crash o suspensión prolongada con tope máximo (`MAX_RECOVERY_GAP_MS = 5 min`), incluyendo reparto si el cierre ocurrió justo antes de medianoche.
     - Retención estricta de los últimos 30 días locales.
     - Tolerancia a saltos de reloj hacia atrás y JSON corrupto en `localStorage`.

2. **Recolector (`src/lib/dailyStatsRecorder.ts`)**
   - Se suscribe a `subscribeAmbient` (`agents` y `musicPlaying`) sin modificar `src/lib/ambient.ts`.
   - Recibe cambios de foco y música de Flow desde `FlowStatsBridge` (leyendo `useFlow()` sin modificar `useFlow.ts` ni `FlowMusic.tsx`).
   - Persiste en `localStorage` con throttle cada 30 s (sin trabajo ni escrituras cuando no hay actividad ni cambios pendientes) y de forma inmediata en `beforeunload`/`pagehide`.
   - Expone también el estado liviano de apertura del modal (`openDailyStats`, `toggleDailyStats`) para desacoplar `UsageModal` y `DailyStatsHost` sin añadir estado ni props en `App.tsx`.

3. **UI (`src/components/DailyStatsModal.tsx`, `src/components/UsageModal.tsx`, `src/App.tsx`, i18n)**
   - Tarjetas de hoy con el estilo visual y tokens de `UsageModal.tsx` (soporte completo para los 12 temas en modo oscuro y claro): tiempo de agentes (con indicador en vivo cuando hay agentes trabajando), sesiones abiertas, foco en Flow, pico simultáneo, música y esperándote (`blockedCount`).
   - Gráfico de barras de los últimos 7 días hecho a mano en SVG (sin dependencias externas), con selector de métrica (`Agentes` / `Flow` / `Música`) y tooltip flotante accesible (mouse y teclado) con el desglose completo de cada día.
   - Atajo global `Ctrl+Shift+D` manejado en `DailyStatsHost` (montado en `App.tsx`) en fase de captura con `preventDefault()` + `stopPropagation()`, de modo que el evento nunca llega a xterm (evitando enviar `^D`/EOF al PTY) sin tocar `shortcuts.ts` ni `ShortcutsModal.tsx`. Verificado que `Ctrl+Shift+D` no estaba en uso en `App.tsx` ni `shortcuts.ts`.
   - Botón "Tu día" / "Your day" en la cabecera de `UsageModal.tsx` (cierra `UsageModal` y abre `DailyStatsModal`).
   - Textos completos en `src/i18n/en.ts` y `src/i18n/es.ts` al final de ambos objetos bajo `// ---- Carril C ----`.

## Archivos tocados

Nuevos:
- `src/lib/dailyStats.ts`
- `src/lib/dailyStatsRecorder.ts`
- `src/components/DailyStatsModal.tsx`
- `tests/dailyStats.test.ts`
- `docs/briefs/carril-c-resultado.md`

Modificados (mínimos, fuera de la zona prohibida):
- `src/App.tsx` (+3 líneas: import y `<DailyStatsHost />`)
- `src/components/UsageModal.tsx` (+14 líneas: botón "Tu día" en el header)
- `src/i18n/en.ts` (+30 líneas al final)
- `src/i18n/es.ts` (+30 líneas al final)

## Verificación ejecutada

- `pnpm build` (`tsc --noEmit && vite build`): OK sin errores.
- `node --test tests/*.test.ts`: 99/99 tests pasando (incluidos los 12 nuevos de `tests/dailyStats.test.ts` y el check de paridad de claves/placeholders en `tests/i18n.test.ts`).

## Cómo probarlo

1. Abrir Velox y presionar `Ctrl+Shift+D` (desde el terminal o cualquier vista fuera de un input) o abrir el modal de uso y hacer clic en **Tu día** / **Your day**.
2. Poner a trabajar uno o más agentes, iniciar una sesión de foco Flow y/o reproducir música; abrir el panel y verificar las tarjetas de hoy y el indicador en vivo.
3. Pasar el mouse (o tabular con teclado) sobre las 7 barras del gráfico SVG y cambiar entre las pestañas `Agentes`, `Flow` y `Música`.
4. Alternar entre modo claro y modo oscuro para comprobar contraste y tokens.
5. Opcionalmente inspeccionar `localStorage.getItem("velox.dailyStats.v1")` en DevTools antes y después de cerrar Velox para verificar que `open` queda en `null` al cerrar limpiamente.

## Qué no se probó

- Prueba manual interactiva dentro de la ventana nativa de Tauri (no se corrió `build-release.ps1` ni `velox.exe` por reglas de carril).
- Integración en vivo con `ambient.musicPlaying` escrito desde Spotify (Carril A corre en paralelo); la suscripción a `ambient.musicPlaying` quedó conectada según el contrato de `src/lib/ambient.ts` y además se combina con `useFlow().playing`.

## Notas / dudas para integración

- Cuando se integren todos los carriles (y el PR del Iturra), conviene añadir `"d"` a `VELOX_CTRL_SHIFT_KEYS` en `src/lib/shortcuts.ts` y documentar `Ctrl+Shift+D` en `ShortcutsModal.tsx` si se desea que aparezca listado en la ayuda de atajos. Mientras tanto, el listener en fase de captura con `stopPropagation()` en `DailyStatsHost` evita que xterm reciba `Ctrl+D`.
- Si Carril A decide escribir también Flow music en `ambient.musicPlaying`, no habrá doble conteo porque `dailyStatsRecorder.ts` combina ambas señales como un único booleano (`ambientMusicPlaying || flowMusicPlaying`).
