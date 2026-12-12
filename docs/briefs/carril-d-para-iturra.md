# Para el Iturra · app móvil en `veloxmovil.exotype.cl`

- **URL fija:** `https://veloxmovil.exotype.cl`. El dominio ya apunta a **tu Worker `velox-mobile`** (en la cuenta donde está la zona `exotype.cl`) y sirve la app actual con HTTPS. En Velox, reemplaza `velox-mobile.srdip12.workers.dev` por esta URL. workers.dev sigue funcionando, pero no lo uses como URL oficial.
- **Workflow:** `.github/workflows/deploy-mobile.yml` (rama `ci/deploy-mobile`). Se dispara con `workflow_dispatch` y con push a `main` en `src/mobile/**`, `mobile.html`, `public/mobile/**` y `deploy/mobile/**`. Despliega el Worker **`velox-mobile`** con `deploy/mobile/wrangler.jsonc`.
- **Lo que tienes que llenar:** el paso `Build mobile app`, marcado `# TODO(Iturra)`. Pon ahí el comando de build completo, incluido el WASM de iroh. Hoy ese paso termina con `exit 1` a propósito: bórralo cuando pongas tu comando.
  - El build **tiene que salir a `deploy/mobile/dist/`** (con `index.html` y los assets). Ese es el `assets.directory` del `wrangler.jsonc`.
  - Si tu Worker usa otra cosa (un script `main`, otro `compatibility_date`, `not_found_handling`), ajusta `deploy/mobile/wrangler.jsonc`. **No quites** la ruta `custom_domain` de `veloxmovil.exotype.cl`, porque un deploy sin ella desconecta el dominio.
- Mientras `src/mobile/` no exista en `main`, el job se salta el build **y el deploy**, así que nunca pisa tu Worker con algo vacío.
- **Secrets:** `CLOUDFLARE_API_TOKEN` y `CLOUDFLARE_ACCOUNT_ID` ya están en `zredo19/velox`. El token solo tiene permisos de Workers en esa cuenta y de rutas, DNS y lectura en la zona `exotype.cl`.
