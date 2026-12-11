/** Pure i18n helpers (no React, no DOM), shared by the store in `index.ts` and the tests. */
export type Locale = "en" | "es";

/** System language → supported locale (anything Spanish → es, everything else → en). */
export function detectLocale(languages: readonly string[] | undefined): Locale {
  for (const lang of languages ?? []) {
    const base = lang.toLowerCase().split("-")[0];
    if (base === "es") return "es";
    if (base === "en") return "en";
  }
  return "en";
}

/** Fills `{name}` placeholders. Unknown placeholders are left as is, so typos stay visible. */
export function format(template: string, vars?: Record<string, string | number>): string {
  if (!vars) return template;
  return template.replace(/\{(\w+)\}/g, (match, name: string) =>
    name in vars ? String(vars[name]) : match,
  );
}
