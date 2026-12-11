import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "@xterm/xterm/css/xterm.css";
import "../index.css";
import "./mobile.css";
import { MobileApp } from "./MobileApp.tsx";

// Register the minimal service worker only on HTTPS so plain HTTP LAN access never logs SW errors.
if (
  typeof window !== "undefined" &&
  window.isSecureContext &&
  window.location.protocol === "https:" &&
  "serviceWorker" in navigator
) {
  window.addEventListener("load", () => {
    void navigator.serviceWorker.register("/mobile/sw.js").catch(() => {
      // Non-fatal: PWA still runs normally without a service worker
    });
  });
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <MobileApp />
  </StrictMode>,
);
