export type Locale = "es" | "en";

export const SITE_ORIGIN = "https://velox.exotype.cl";

/** Every locale has its own URL, so search engines can index both. */
export const LOCALE_PATHS: Record<Locale, string> = { es: "/", en: "/en/" };

export function localeFromPath(pathname: string): Locale {
  return /(^|\/)en\/?$/.test(pathname) ? "en" : "es";
}