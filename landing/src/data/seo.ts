import { LOCALE_PATHS, SITE_ORIGIN, type Locale } from "@/lib/locale";
import { FAQ, GITHUB_RELEASES_URL, GITHUB_REPO_URL, VELOX_MODULES } from "@/data/velox";

export const META: Record<Locale, { title: string; description: string; ogLocale: string; ogImage: string; ogAlt: string }> = {
  es: {
    title: "Velox: todos tus agentes de IA en un escritorio | Windows",
    description:
      "Corre Claude Code, Antigravity, Codex y OpenCode en paralelo en Windows. Sesiones que duermen a 0 MB, Git, conectores MCP y control desde el celular.",
    ogLocale: "es_CL",
    ogImage: `${SITE_ORIGIN}/og.jpg`,
    ogAlt: "Velox con el mapa de sesiones de agentes abierto",
  },
  en: {
    title: "Velox: all your AI coding agents in one desktop | Windows",
    description:
      "Run Claude Code, Antigravity, Codex and OpenCode in parallel on Windows. Sessions that sleep at 0 MB, Git review, MCP connectors and phone control.",
    ogLocale: "en_US",
    ogImage: `${SITE_ORIGIN}/og-en.jpg`,
    ogAlt: "Velox with the agent session map open",
  },
};

const esc = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

function jsonLd(locale: Locale): string {
  const url = SITE_ORIGIN + LOCALE_PATHS[locale];
  const graph = [
    {
      "@type": "WebSite",
      "@id": `${SITE_ORIGIN}/#website`,
      url: `${SITE_ORIGIN}/`,
      name: "Velox",
      inLanguage: ["es", "en"],
    },
    {
      "@type": "SoftwareApplication",
      "@id": `${SITE_ORIGIN}/#app`,
      name: "Velox",
      url,
      description: META[locale].description,
      applicationCategory: "DeveloperApplication",
      operatingSystem: "Windows 10, Windows 11",
      downloadUrl: GITHUB_RELEASES_URL,
      sameAs: [GITHUB_REPO_URL],
      image: META[locale].ogImage,
      screenshot: `${SITE_ORIGIN}/work/reel-workspace.webp`,
      featureList: VELOX_MODULES.map((m) => m.title[locale]),
      offers: { "@type": "Offer", price: "0", priceCurrency: "USD" },
    },
    {
      "@type": "FAQPage",
      "@id": `${url}#faq`,
      inLanguage: locale,
      mainEntity: FAQ.map((f) => ({
        "@type": "Question",
        name: f.q[locale],
        acceptedAnswer: { "@type": "Answer", text: f.a[locale] },
      })),
    },
  ];
  return JSON.stringify({ "@context": "https://schema.org", "@graph": graph }).replace(/</g, "\\u003c");
}

/** Everything in <head> that depends on the language. Used by the prerender step. */
export function renderHead(locale: Locale): string {
  const m = META[locale];
  const other: Locale = locale === "es" ? "en" : "es";
  const url = SITE_ORIGIN + LOCALE_PATHS[locale];
  return [
    `<title>${esc(m.title)}</title>`,
    `<meta name="description" content="${esc(m.description)}" />`,
    `<meta name="robots" content="index, follow, max-image-preview:large" />`,
    `<link rel="canonical" href="${url}" />`,
    `<link rel="alternate" hreflang="es" href="${SITE_ORIGIN}${LOCALE_PATHS.es}" />`,
    `<link rel="alternate" hreflang="en" href="${SITE_ORIGIN}${LOCALE_PATHS.en}" />`,
    `<link rel="alternate" hreflang="x-default" href="${SITE_ORIGIN}${LOCALE_PATHS.es}" />`,
    `<meta property="og:type" content="website" />`,
    `<meta property="og:site_name" content="Velox" />`,
    `<meta property="og:url" content="${url}" />`,
    `<meta property="og:title" content="${esc(m.title)}" />`,
    `<meta property="og:description" content="${esc(m.description)}" />`,
    `<meta property="og:image" content="${m.ogImage}" />`,
    `<meta property="og:image:width" content="1200" />`,
    `<meta property="og:image:height" content="630" />`,
    `<meta property="og:image:alt" content="${esc(m.ogAlt)}" />`,
    `<meta property="og:locale" content="${m.ogLocale}" />`,
    `<meta property="og:locale:alternate" content="${META[other].ogLocale}" />`,
    `<meta name="twitter:card" content="summary_large_image" />`,
    `<script type="application/ld+json">${jsonLd(locale)}</script>`,
  ].join("\n    ");
}