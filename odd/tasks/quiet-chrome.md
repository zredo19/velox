# Quiet chrome

Pedido original (28-12-2026), con las capturas descritas entre corchetes:

> broder está weno esto [fila elegida, blanca] pero no me gusta q sea color blanco cuando esté en modo oscuro, y cuando esté modo claro tampoco(la idea es q se adapte al color del fondo(q sea transparente o q se yo como estaba antes pero q igual se note en cual estamos)), además la animación al pasarme a otra conversación lo primero q sale blanco es esto [botones al pasar el mouse] la idea es q salga dsp de la animación no antes eso y mientras va bajando se vea como la diferencia entendis, [bichitos pixelados al pie] estos iconos los dejaste igual, te dije q los cambiaras pq no van con la estética de velox, otra cosa cuando una sesión pase a ser (anterior) la idea es q se cierre pq molesta caleta), los botones blanco lo mismo [botón Nueva] no se si me gustan tanto yo los cambiaría, [mascota pixelada del fondo] y los iconos estos tampoco pegan con el diseño nuevo de velox minimalista, arregla eso además de q se borren solas las worktrees una vez q se integre todo para q no molesten ni consuman espacio(eso dijo el iturra q lo hizo pero verifica denuevo)

- [x] Fila elegida, botones e iconos del pie sin blanco ni pixeles (`feat/quiet-chrome`)
- [x] Filas de una línea como el sidebar del TikTok, y todas las cuentas en la barra de arriba (pedido el mismo día)
- [x] Mascotas del fondo (`feat/quiet-mascots`, trabajador)
- [x] Cerrar sesiones "(anterior)" y borrar worktrees integrados (`feat/auto-cleanup`, trabajador). El código Rust falta compilarlo y probarlo en el CI
- [x] Integrado en `feat/quiet-chrome`
- [ ] PR a `main`: CI y `/code-review medium` (espera el sí del usuario)
