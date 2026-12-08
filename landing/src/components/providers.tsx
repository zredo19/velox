import React, { createContext, useCallback, useContext, useEffect, useState } from "react";
import { SmoothScrollProvider } from "@/components/motion/SmoothScrollProvider";
import { CustomCursor } from "@/components/motion/CustomCursor";
import { FluidCursorCanvas } from "@/components/motion/FluidCursorCanvas";
import { ScrollProgressRail } from "@/components/motion/ScrollProgressRail";

export type Locale = "es" | "en";
export type Theme = "light" | "dark";

/** Bilingual string: Spanish is the default locale, English is opt-in. */
export type L10n = { es: string; en: string };

interface AppContextValue {
  locale: Locale;
  setLocale: (locale: Locale) => void;
  toggleLocale: () => void;
  /** Velox landing is single-theme (lavender paper); kept for ported components. */
  theme: Theme;
}

const AppContext = createContext<AppContextValue | null>(null);

export const LOCALE_KEY = "velox-landing-locale";

function readInitialLocale(): Locale {
  if (typeof window === "undefined") return "es";
  try {
    const q = new URLSearchParams(window.location.search).get("lang");
    if (q === "en" || q === "es") return q;
    const saved = window.localStorage.getItem(LOCALE_KEY);
    if (saved === "en" || saved === "es") return saved;
  } catch {
    // storage unavailable (private mode)
  }
  return "es";
}

const META: Record<Locale, { title: string; description: string }> = {
  es: {
    title: "Velox — Workspace nativo en Rust para agentes de IA en paralelo",
    description:
      "Corre Claude Code, Antigravity, Codex y OpenCode en un solo escritorio nativo en Rust: sesiones que hibernan a 0 MB, aislamiento con Job Objects de Windows, gateway MCP compartido y terminales WebGL.",
  },
  en: {
    title: "Velox — Native Rust workspace for parallel AI coding agents",
    description:
      "Run Claude Code, Antigravity, Codex and OpenCode in one native Rust desktop workspace with 0 MB session hibernation, Windows Job Objects isolation, a shared MCP gateway and WebGL terminals.",
  },
};

export function AppProviders({ children }: { children: React.ReactNode }) {
  const [locale, setLocaleState] = useState<Locale>(readInitialLocale);

  useEffect(() => {
    document.documentElement.lang = locale;
    document.title = META[locale].title;
    document
      .querySelector('meta[name="description"]')
      ?.setAttribute("content", META[locale].description);
  }, [locale]);

  const setLocale = useCallback((next: Locale) => {
    setLocaleState(next);
    try {
      window.localStorage.setItem(LOCALE_KEY, next);
    } catch {
      // ignore
    }
  }, []);

  const toggleLocale = useCallback(() => {
    setLocaleState((prev) => {
      const next = prev === "es" ? "en" : "es";
      try {
        window.localStorage.setItem(LOCALE_KEY, next);
      } catch {
        // ignore
      }
      return next;
    });
  }, []);

  return (
    <AppContext.Provider value={{ locale, setLocale, toggleLocale, theme: "light" }}>
      <SmoothScrollProvider>
        {children}
        <FluidCursorCanvas />
        <CustomCursor />
        <ScrollProgressRail />
      </SmoothScrollProvider>
    </AppContext.Provider>
  );
}

export function useApp() {
  const ctx = useContext(AppContext);
  if (!ctx) throw new Error("useApp must be used inside AppProviders");
  return ctx;
}

/** Pick the active-locale variant of a bilingual string. */
export function useT() {
  const { locale } = useApp();
  return useCallback((s: L10n) => s[locale], [locale]);
}
