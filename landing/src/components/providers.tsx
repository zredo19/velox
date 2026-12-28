import React, { createContext, useCallback, useContext, useEffect, useState } from "react";
import { SmoothScrollProvider } from "@/components/motion/SmoothScrollProvider";
import { CustomCursor } from "@/components/motion/CustomCursor";
import { FluidCursorCanvas } from "@/components/motion/FluidCursorCanvas";
import { ScrollProgressRail } from "@/components/motion/ScrollProgressRail";
import { META } from "@/data/seo";
import { LOCALE_PATHS, type Locale } from "@/lib/locale";

export type { Locale };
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

export function AppProviders({
  initialLocale,
  children,
}: {
  initialLocale: Locale;
  children: React.ReactNode;
}) {
  const [locale, setLocaleState] = useState<Locale>(initialLocale);

  useEffect(() => {
    document.documentElement.lang = locale;
    document.title = META[locale].title;
    document
      .querySelector('meta[name="description"]')
      ?.setAttribute("content", META[locale].description);
  }, [locale]);

  /** Switches in place, keeping the scroll position, and leaves the URL of that language. */
  const setLocale = useCallback((next: Locale) => {
    setLocaleState(next);
    window.history.replaceState(null, "", LOCALE_PATHS[next] + window.location.hash);
  }, []);

  const toggleLocale = useCallback(
    () => setLocale(locale === "es" ? "en" : "es"),
    [locale, setLocale],
  );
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
