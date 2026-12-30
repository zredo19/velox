# Publicar Velox Móvil (Cloudflare Pages / GitHub Pages)

Para controlar Velox desde el teléfono **fuera de casa** (sin VPN ni Tailscale), solo necesitas publicar la PWA estática en un hosting HTTPS gratuito. El sitio publicado **no tiene backend ni guarda secretos**: el navegador de tu teléfono se conecta directo a tu PC mediante **iroh (WebAssembly)** con cifrado de punta a punta.

> Mientras estés en la misma red Wi-Fi, Velox también sirve la PWA localmente desde tu PC (`http://<ip-local>:43140/mobile`). Publicar la PWA solo es necesario para conectarte desde fuera de casa y para instalarla por HTTPS con notificaciones.

---

## 1. Generar el build publicable

En la raíz del repositorio:

```bash
pnpm install --frozen-lockfile
pnpm build:mobile
```

Esto genera la carpeta `dist-mobile/` lista para subir como sitio estático:

- `index.html` y `assets/*` (incluye el módulo `.wasm` de iroh cuando está compilado en `src/mobile/iroh/pkg/`)
- `manifest.webmanifest`, `sw.js` e íconos con rutas relativas (`base: "./"`), compatibles tanto con raíz (`/`) como con subruta (`/<repo>/`)
- `_headers` (Cloudflare Pages): asegura `Content-Type: application/wasm` para los `.wasm` y `Cache-Control: no-cache` para `sw.js`
- `.nojekyll` (GitHub Pages): evita que Jekyll procese o ignore archivos del build

---

## 2. Opción A — Cloudflare Pages

### Desde Git (recomendado)

1. Entra a **Cloudflare Dashboard → Workers & Pages → Create → Pages → Connect to Git**.
2. Selecciona tu fork o repositorio de Velox.
3. Configura el build:
   - **Build command:** `pnpm build:mobile`
   - **Build output directory:** `dist-mobile`
   - **Variable de entorno (si hace falta):** `NODE_VERSION = 20`
4. Haz clic en **Save and Deploy**.

Cloudflare aplicará automáticamente `dist-mobile/_headers` para servir los archivos `.wasm` con MIME `application/wasm`.

### Subida manual (sin conectar Git)

Después de correr `pnpm build:mobile` en tu PC:

```bash
npx wrangler pages deploy dist-mobile --project-name velox-mobile
```

(También puedes arrastrar la carpeta `dist-mobile/` en **Pages → Direct Upload**.)

Al terminar obtendrás una URL HTTPS como:

```text
https://velox-mobile.pages.dev
```

---

## 3. Opción B — GitHub Pages

### Con GitHub Actions (recomendado)

1. En tu repositorio de GitHub ve a **Settings → Pages** y en **Source** elige **GitHub Actions**.
2. Crea `.github/workflows/deploy-mobile.yml` en tu fork (nota: en este repositorio ya existe un `.github/workflows/deploy-mobile.yml` con un *placeholder* sin terminar que apunta a Cloudflare Workers `velox-mobile`, no a GitHub Pages):

```yaml
name: Deploy Velox Mobile PWA

on:
  push:
    branches: [main]
  workflow_dispatch:

permissions:
  contents: read
  pages: write
  id-token: write

concurrency:
  group: pages
  cancel-in-progress: true

jobs:
  build:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: pnpm/action-setup@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 20
          cache: pnpm
      - run: pnpm install --frozen-lockfile
      - run: pnpm build:mobile
      - uses: actions/upload-pages-artifact@v3
        with:
          path: dist-mobile

  deploy:
    needs: build
    runs-on: ubuntu-latest
    environment:
      name: github-pages
      url: ${{ steps.deployment.outputs.page_url }}
    steps:
      - id: deployment
        uses: actions/deploy-pages@v4
```

GitHub Pages sirve `.wasm` con `application/wasm` automáticamente y el archivo `dist-mobile/.nojekyll` asegura que no interfiera Jekyll. Al terminar obtendrás una URL HTTPS como:

```text
https://<tu-usuario>.github.io/<tu-repo>/
```

---

## 4. Configurar `webAppUrl` en Velox de escritorio

1. Abre Velox en tu PC y ve a **Ajustes → Móvil** (*Settings → Mobile*).
2. Activa **Usar Velox desde el teléfono** y verifica que **Acceso remoto** esté encendido y muestre estado **En línea**.
3. En **URL de la app web** (`webAppUrl`), pega tu URL HTTPS publicada y pulsa **Guardar**:
   - **Cloudflare Pages:** `https://velox-mobile.pages.dev`
   - **GitHub Pages:** `https://<tu-usuario>.github.io/<tu-repo>/`
   - *(Déjalo vacío si prefieres emparejar solo por Wi-Fi local.)*
4. Pulsa **Emparejar teléfono**. El QR y el botón **Copiar enlace** generarán una URL con la forma:

```text
https://<tu-app-web>#pair=<CODIGO>&pc=<ENDPOINT_ID>&relay=<RELAY>&name=<NOMBRE_PC>
```

5. Escanea el QR con la cámara del teléfono (o abre el enlace copiado). La app se emparejará automáticamente por iroh y podrás elegir **"Agregar a la pantalla de inicio"** para instalarla como PWA con soporte de notificaciones.

---

## 5. Notas de seguridad y privacidad

- **El hosting estático nunca recibe tus credenciales:** el código de emparejamiento y el `EndpointId` viajan en el fragmento `#...` de la URL (que los navegadores nunca envían al servidor HTTP) y la PWA lo borra de la barra de direcciones al abrirse.
- **Cifrado de punta a punta:** una vez cargada la PWA, toda la comunicación (emparejamiento, sesiones, salida de terminal y prompts) va cifrada de extremo a extremo por iroh entre el teléfono y tu PC.
- **Identidad local en el teléfono:** el token, el `EndpointId` de tu PC y la clave privada iroh del teléfono se guardan únicamente en `localStorage` del dispositivo. Puedes revocar cualquier teléfono al instante desde **Ajustes → Móvil → Teléfonos emparejados**.
