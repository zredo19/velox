# Carril D · Dejar lista `veloxmovil.exotype.cl` (Cloudflare + GitHub)

Sesión `be82fb65` · rama `ci/deploy-mobile` · worktree `D:\Workspace\velox-wt\deploy`.
Líder: sesión "Lider" (`f3357f11`). Usa **winhands** para todo lo que sea dashboard web: el usuario tiene Chrome abierto con Cloudflare y GitHub logueados.

## Contexto
- La app del celu (una PWA) la hizo el Iturra (SrDip12). Hoy está publicada en **su** Cloudflare, en `velox-mobile.srdip12.workers.dev`. El usuario decidió moverla a su dominio: **`veloxmovil.exotype.cl`**.
- La zona `exotype.cl` ya está en Cloudflare (NS `nova`/`rick.ns.cloudflare.com`). El subdominio todavía no existe.
- El código nuevo de la app (con iroh compilado a WASM, sin Tailscale) **aún no está en GitHub**: llega en el próximo PR del Iturra. Por eso hoy no podemos publicar la app real. Este carril deja **toda la infraestructura lista** y una página temporal, para que al llegar el PR solo haya que conectar el build.
- `landing/wrangler.jsonc` sirve de ejemplo de un Worker con assets estáticos.

## Pasos
1. **Worker con página temporal.** Prepáralo en tu worktree, en `deploy/mobile/`:
   - `wrangler.jsonc`, con `name: "velox-mobile"`, `assets.directory: "./dist"` y `routes: [{ "pattern": "veloxmovil.exotype.cl", "custom_domain": true }]`.
   - `dist/index.html`: una página simple, "Velox móvil — muy pronto", con el estilo de Velox.
2. **Token de API de Cloudflare** (vía winhands en Chrome, en la cuenta que tiene la zona `exotype.cl`):
   - Ve a My Profile → API Tokens → Create Token y parte de la plantilla "Edit Cloudflare Workers".
   - Restríngelo a **esa cuenta** y a **la zona `exotype.cl`**. Si hace falta para el dominio custom, agrega los permisos de zona Workers Routes Edit y DNS Edit. Nada más.
   - **Manejo del secreto:** el token no puede quedar escrito en ningún lado (ni en el chat, ni en archivos, ni en el historial de la terminal).
     - Usa el botón "Copy" del dashboard y pásalo directo del portapapeles: `Get-Clipboard | gh secret set CLOUDFLARE_API_TOKEN --repo zredo19/velox`.
     - Después limpia el portapapeles con `Set-Clipboard -Value " "`.
   - Guarda también el Account ID: `gh secret set CLOUDFLARE_ACCOUNT_ID --repo zredo19/velox`.
   - Para tu propio deploy local, usa las variables de entorno solo en ese proceso. No las guardes.
3. **Deploy y dominio:**
   - Corre `npx wrangler deploy` desde `deploy/mobile/`, con `CLOUDFLARE_API_TOKEN` y `CLOUDFLARE_ACCOUNT_ID` en el entorno de ese comando.
   - Si wrangler no puede crear el dominio custom, agrégalo en el dashboard: Workers & Pages → velox-mobile → Settings → Domains & Routes → Add → Custom domain → `veloxmovil.exotype.cl`.
4. **Verifica** que `https://veloxmovil.exotype.cl` responda con la página temporal y un certificado válido. Si tarda unos minutos, espera.
5. **GitHub Action:** crea `.github/workflows/deploy-mobile.yml` en tu rama, sin push.
   - Se dispara con `workflow_dispatch` y con `push` a `main` en los paths `src/mobile/**`, `mobile.html`, `public/mobile/**` y `deploy/mobile/**`.
   - Pasos: checkout, pnpm y Node, `pnpm install --frozen-lockfile`, **build de la app móvil** y deploy con `cloudflare/wrangler-action@v3` usando los dos secrets.
   - El build exacto (incluido el WASM de iroh) lo define el PR del Iturra. Déjalo como un paso claramente marcado `# TODO(Iturra): comando de build de la app móvil → deploy/mobile/dist`.
   - Mientras no exista `src/mobile/` en `main`, el job debe saltarse el build y no fallar.
6. **Nota para el Iturra:** escribe `docs/briefs/carril-d-para-iturra.md`, corto y en español. Debe decir:
   - Que la URL fija es `https://veloxmovil.exotype.cl` y hay que ponerla en Velox en vez de la de workers.dev.
   - Qué comando de build tiene que llenar en el workflow y a qué carpeta debe salir el build.
   - Que los secrets ya están en el repo.

## Reglas
- No toques nada más en Cloudflare: ni otros Workers (la landing incluida), ni los registros DNS existentes, ni configuración de la zona. No borres nada.
- No hagas push a `main`, no hagas merge, y no toques `src/` ni el código del Iturra.
- Commitea en tu rama `ci/deploy-mobile`.
- Si algo pide pagar, cambiar el plan o un permiso amplio, **para y avísale al líder**.

## Entrega
- Escribe `docs/briefs/carril-d-resultado.md`, commitéalo y avísale al líder: `velox msg "f3357f11" "Carril D listo: ..."`.
- El resultado debe decir qué quedó creado (Worker, dominio y secrets, nombrados, pero **nunca** los valores) y cómo se verificó.
