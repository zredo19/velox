import { StrictMode } from "react";
import { renderToString } from "react-dom/server";
import { App } from "./App";
import { renderHead } from "./data/seo";
import { LOCALE_PATHS, SITE_ORIGIN, type Locale } from "./lib/locale";

export { LOCALE_PATHS, SITE_ORIGIN };

export function render(locale: Locale) {
  return {
    head: renderHead(locale),
    html: renderToString(
      <StrictMode>
        <App initialLocale={locale} />
      </StrictMode>,
    ),
  };
}