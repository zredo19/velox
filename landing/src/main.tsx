import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./styles/site.css";
import "./styles/velox.css";
import { App } from "./App";

const rootElement = document.getElementById("root");
if (rootElement) {
  createRoot(rootElement).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
}
