import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

const host = process.env.TAURI_DEV_HOST;

export default defineConfig({
  plugins: [react(), tailwindcss()],
  worker: {
    format: "es",
  },
  clearScreen: false,
  build: {
    target: "es2022",
    rollupOptions: {
      input: {
        main: fileURLToPath(new URL("index.html", import.meta.url)),
        mobile: fileURLToPath(new URL("mobile.html", import.meta.url)),
      },
      output: {
        manualChunks(id) {
          if (id.includes("node_modules/react") || id.includes("node_modules/react-dom")) {
            return "react-vendor";
          }
          if (id.includes("@tauri-apps/")) return "tauri";
          // xterm core is shared by the lazy terminal panes; without its own chunk Rollup folds it
          // into whatever small shared module comes first (it used to ship as "shortcuts-*.js").
          // The stylesheet is imported eagerly by the entry: keep it out, or the entry would
          // statically import (and load) the whole xterm chunk just for its CSS.
          if (id.includes("node_modules/@xterm/xterm") && !id.endsWith(".css")) return "xterm";
        },
      },
    },
  },
  server: {
    port: 1420,
    strictPort: true,
    host: host || false,
    hmr: host
      ? {
          protocol: "ws",
          host,
          port: 1421,
        }
      : undefined,
    watch: {
      ignored: ["**/src-tauri/**"],
    },
  },
});
