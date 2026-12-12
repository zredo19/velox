import { readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

const rootDir = fileURLToPath(new URL(".", import.meta.url));
const outDir = path.resolve(rootDir, "dist-mobile");

const CLOUDFLARE_HEADERS = [
  "/*.wasm",
  "  Content-Type: application/wasm",
  "  Cache-Control: public, max-age=31536000, immutable",
  "",
  "/assets/*.wasm",
  "  Content-Type: application/wasm",
  "  Cache-Control: public, max-age=31536000, immutable",
  "",
  "/sw.js",
  "  Cache-Control: no-cache",
  "",
].join("\n");

/**
 * Adapts the mobile PWA build for static HTTPS hosting (both Cloudflare Pages at `/`
 * and GitHub Pages under `/<repo>/`):
 * - rewrites `/mobile/...` HTML links to relative `./...` paths
 * - emits `index.html` instead of `mobile.html`
 * - updates `manifest.webmanifest` to relative `start_url` / `scope` / icon paths
 * - writes `_headers` (ensuring `application/wasm` on Cloudflare Pages) and `.nojekyll` (for GitHub Pages)
 */
function hostedMobilePwaPlugin(): Plugin {
  return {
    name: "velox-hosted-mobile-pwa",
    transformIndexHtml(html) {
      return html
        .replace(/href="\/mobile\/manifest\.webmanifest"/g, 'href="./manifest.webmanifest"')
        .replace(/href="\/mobile\/icon\.svg"/g, 'href="./icon.svg"')
        .replace(/href="\/mobile\/icon-192\.png"/g, 'href="./icon-192.png"');
    },
    async closeBundle() {
      await rename(path.join(outDir, "mobile.html"), path.join(outDir, "index.html"));

      const manifestPath = path.join(outDir, "manifest.webmanifest");
      try {
        const raw = await readFile(manifestPath, "utf8");
        const manifest = JSON.parse(raw) as {
          start_url?: string;
          scope?: string;
          icons?: Array<{ src?: string; [k: string]: unknown }>;
          [k: string]: unknown;
        };
        manifest.start_url = "./";
        manifest.scope = "./";
        if (Array.isArray(manifest.icons)) {
          manifest.icons = manifest.icons.map((icon) => ({
            ...icon,
            src: typeof icon.src === "string" ? icon.src.replace(/^\/mobile\//, "./") : icon.src,
          }));
        }
        await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
      } catch {
        // Non-fatal if public/mobile/manifest.webmanifest was absent
      }

      await writeFile(path.join(outDir, "_headers"), CLOUDFLARE_HEADERS, "utf8");
      await writeFile(path.join(outDir, ".nojekyll"), "", "utf8");
    },
  };
}

export default defineConfig({
  base: "./",
  publicDir: "public/mobile",
  assetsInclude: ["**/*.wasm"],
  define: {
    "import.meta.env.VITE_MOBILE_HOSTED": JSON.stringify("1"),
  },
  plugins: [react(), tailwindcss(), hostedMobilePwaPlugin()],
  clearScreen: false,
  build: {
    outDir: "dist-mobile",
    emptyOutDir: true,
    target: "es2022",
    rollupOptions: {
      input: {
        mobile: fileURLToPath(new URL("mobile.html", import.meta.url)),
      },
      output: {
        manualChunks(id) {
          if (id.includes("node_modules/react") || id.includes("node_modules/react-dom")) {
            return "react-vendor";
          }
          if (id.includes("node_modules/@xterm/xterm") && !id.endsWith(".css")) return "xterm";
        },
      },
    },
  },
});
