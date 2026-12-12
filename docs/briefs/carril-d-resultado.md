# Carril D · Resultado

## Cambio de plan (aprobado por el líder)
La cuenta de Cloudflare que tiene la zona `exotype.cl` es la misma donde ya vive el Worker **`velox-mobile`** del Iturra (`velox-mobile.srdip12.workers.dev`). Desplegar la página temporal con ese nombre habría pisado su app real. El líder eligió la **opción A**: conectar el dominio al Worker existente, sin desplegar nada ni tocar su código ni su configuración.

## Lo que quedó creado
- **Dominio custom** `veloxmovil.exotype.cl` → Worker `velox-mobile`, entorno Producción. Se agregó en el dashboard, en Workers y Pages → velox-mobile → Dominios → Añadir dominio. No se tocaron otros Workers, registros DNS ni la configuración de la zona.
- **Token de API** "velox-mobile deploy (GitHub Actions)", hecho con la plantilla "Editar Cloudflare Workers" y limitado a la cuenta del dueño de `exotype.cl`. Permisos de zona solo para `exotype.cl`: Workers Routes Edit, DNS Edit y Zone Read. Sin caducidad y sin filtro de IP. El usuario hizo el clic en "Crear token" y luego en "Copiar", para que el valor no pasara por el agente. Se validó con `/user/tokens/verify` (estado `active`).
- **Secrets en `zredo19/velox`:** `CLOUDFLARE_API_TOKEN` (desde el portapapeles, que después se limpió) y `CLOUDFLARE_ACCOUNT_ID`. Los valores no quedaron escritos en ningún lado.
- **Repo (rama `ci/deploy-mobile`, sin push):**
  - `deploy/mobile/wrangler.jsonc`: `name: velox-mobile`, assets en `./dist` y la ruta `custom_domain` `veloxmovil.exotype.cl`, para que un deploy no borre el dominio.
  - `.github/workflows/deploy-mobile.yml`: corre con `workflow_dispatch` y con push a `main` (en las rutas del brief). Hace checkout, pnpm 11, Node 24, `pnpm install --frozen-lockfile`, el build (`TODO(Iturra)`) y despliega con `cloudflare/wrangler-action@v3` usando los dos secrets. Si `src/mobile/` no existe, se salta el build **y el deploy** y termina en verde.
  - `docs/briefs/carril-d-para-iturra.md`.
- **No se hizo `wrangler deploy` local.** Era innecesario con la opción A y habría reemplazado el bundle del Iturra.

## Verificación
- `https://veloxmovil.exotype.cl` devuelve HTTP 200 con `<title>Velox Mobile</title>`. El HTML es idéntico (mismo md5) al de `velox-mobile.srdip12.workers.dev`.
- TLS: el certificado `CN=exotype.cl`, emitido por Google Trust Services (WE1), es válido hasta el 2027-02-09 y la cadena verifica.
- `gh secret list --repo zredo19/velox` muestra los dos secrets.
- El YAML del workflow se parsea bien. Todavía no se ha ejecutado en Actions: no hay push.
