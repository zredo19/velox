// Writes one complete HTML page per language, plus 404.html and sitemap.xml, so crawlers and
// link previews get the real content without running JavaScript.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const dist = join(root, "dist");
const ssr = join(root, "dist-ssr");
const { render, LOCALE_PATHS, SITE_ORIGIN } = await import(pathToFileURL(join(ssr, "entry-server.js")).href);

const template = readFileSync(join(dist, "index.html"), "utf8");
const SEO = /<!--seo:start-->[\s\S]*?<!--seo:end-->/;
const ROOT = '<div id="root"></div>';
if (!SEO.test(template) || !template.includes(ROOT)) throw new Error("prerender: index.html markers not found");

for (const [locale, path] of Object.entries(LOCALE_PATHS)) {
  const { head, html } = render(locale);
  const page = template
    .replace(/<html lang="[^"]*"/, `<html lang="${locale}"`)
    .replace(SEO, () => head)
    .replace(ROOT, () => `<div id="root">${html}</div>`);
  const file = join(dist, path, "index.html");
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, page);
  console.log(`prerendered ${path} (${Math.round(page.length / 1024)} kB)`);
}

const alternates = Object.entries(LOCALE_PATHS)
  .map(([l, p]) => `    <xhtml:link rel="alternate" hreflang="${l}" href="${SITE_ORIGIN}${p}"/>`)
  .concat(`    <xhtml:link rel="alternate" hreflang="x-default" href="${SITE_ORIGIN}${LOCALE_PATHS.es}"/>`)
  .join("\n");
const lastmod = new Date().toISOString().slice(0, 10);
writeFileSync(
  join(dist, "sitemap.xml"),
  `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">
${Object.values(LOCALE_PATHS)
  .map((p) => `  <url>\n    <loc>${SITE_ORIGIN}${p}</loc>\n    <lastmod>${lastmod}</lastmod>\n${alternates}\n  </url>`)
  .join("\n")}
</urlset>
`,
);
rmSync(ssr, { recursive: true, force: true });