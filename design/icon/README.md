# Icono de Velox

Un zorro cuyas orejas forman la V (*Vulpes velox* es el zorro veloz).

| Dibujo | Estado |
|---|---|
| `11j-zorro-blanco` | **En uso.** Para 16, 24 y 32 px se usa `11j-chico`, con el zorro, los ojos y la nariz más grandes |
| `11a-afinado`, `11e-con-la-cinta` | Probados. Sus versiones para tamaños chicos son `11a-chico` y `11e-chico` |
| `11b-mejillas-claras`, `11c-ojos-claros`, `11h-contraluz`, `11i-dentro-del-eclipse`, `11k-cinta-sobre-lila` | Guardados |

## Cambiar de icono

```
node scripts/build-icons.mjs 11j-zorro-blanco 11j-chico
```

El primer dibujo se usa desde 48 px y el segundo en los tamaños chicos (es opcional). El comando regenera:

- `src-tauri/icons/`: programa, barra de tareas, accesos directos y notificaciones.
- `src/assets/velox-icon.svg`: el logo dentro de la app.
- `landing/public/favicon.svg`: la landing.
- `public/mobile/`: el icono del teléfono, a sangre porque cada teléfono lo recorta a su manera. Necesita un dibujo con fondo.
