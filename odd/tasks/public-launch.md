# Lanzamiento público de Velox

## Pedido original

2026-12-30, textual: "loco me gustaría promocionar velox pq encuentro que es clave, osea publicarlo y subirlo y hacer weas pa q la gente la descargue [...] podriamos poner un tutorial al inicio la primera vez q la gente lo ocupa(pero asi como super corto tipo q salga con una flechita [...] super simple y saltable)".

Después: "si, tmb guarda todo lo otro q me dijiste para hacerlo dsp, otra cosa verifica que la documentación de velox esté bien hecha y concuerde con el codigo realmente".

## Primera tanda (aprobada)

- [x] Archivo `LICENSE` con MIT y metadatos de los paquetes.
- [x] README simple en inglés y español, con el nombre correcto del instalador y capturas.
- [x] Sacar `.atl/` del repo: es un caché local y mostraba rutas del PC.
- [x] Tour inicial de 4 o 5 pasos con flechas, saltable (`feat/first-run-tour`).
- [x] Verificar `docs/features` contra el código (`docs/verify-features`).
- [x] Verificar la documentación técnica contra el código (`docs/verify-technical`).

## Antes de publicar la licencia

- [x] srdip12 aceptó usar MIT el 2026-12-30, por mensaje directo.
- [ ] Dejar constancia pública: que srdip12 comente su acuerdo en el PR.
- [ ] Revisar las licencias de las dependencias y de los skills copiados en `.agents/`.

- [ ] Decidir qué hacer con `docs/briefs/` y `docs/tasks/`: son notas internas con nombres, rutas del PC y detalles de infraestructura. Una búsqueda de claves no encontró secretos.

## Hallazgos de la revisión, sin arreglar

- [ ] La tarjeta de una tarea remota muestra el nombre que declara el otro equipo, sin verificarlo (`src-tauri/src/team/hub.rs`, `handle_incoming_task`). Los permisos sí usan la identidad verificada.
- [ ] La cola de teclas remotas no tiene límite mientras una sesión despierta (`remote_input_queues` en el mismo archivo).

## Después: descarga confiable

- [ ] Firma de código. El instalador v0.3.17 figura como `NotSigned`. Primera opción: postular a SignPath Foundation (gratis para open source, https://signpath.org/terms). Alternativa pagada: Azure Artifact Signing, cerca de US$10 al mes; falta confirmar si acepta personas de Chile.
- [ ] Publicar en winget con `wingetcreate` y automatizar las versiones siguientes. Falta confirmar si exige que el instalador esté firmado.
- [ ] Separar un canal beta del estable: hoy cada merge a `main` les llega a todos.

## Después: promoción

- [ ] Video de 30 a 60 segundos: varios agentes a la vez y sesiones durmiendo.
- [ ] GIF corto arriba del README, sacado del video.
- [ ] Descripción, página web y topics del repo en GitHub.
- [ ] Plantillas de issues, y Discord o GitHub Discussions.
- [ ] Prueba con 5 a 10 conocidos en PC limpios; arreglar lo que falle.
- [ ] Lanzamiento: Show HN, Reddit (revisar las reglas de cada comunidad), X, LinkedIn, Product Hunt, listas "awesome" de Claude Code y comunidades dev de Chile y Latinoamérica.

Mensaje base: "Corre Claude, Codex y otros agentes juntos en Windows sin que te coman la RAM".
