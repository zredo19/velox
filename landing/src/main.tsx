import { StrictMode } from "react";
import { createRoot, hydrateRoot } from "react-dom/client";
import "./styles/site.css";
import "./styles/velox.css";
import { App } from "./App";
import { localeFromPath } from "./lib/locale";

const rootElement = document.getElementById("root");
if (rootElement) {
  const app = (
    <StrictMode>
      <App initialLocale={localeFromPath(window.location.pathname)} />
    </StrictMode>
  );
  // Production pages are prerendered (scripts/prerender.mjs); the dev server sends an empty root.
  if (rootElement.firstElementChild) hydrateRoot(rootElement, app);
  else createRoot(rootElement).render(app);
}