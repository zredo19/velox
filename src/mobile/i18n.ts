import { useSyncExternalStore } from "react";
import { detectLocale, format, type Locale } from "../i18n/core.ts";
import { mobileEn, mobileEs, type MobileMessageKey } from "./i18nStrings.ts";

export type { Locale, MobileMessageKey };
export type LocalePreference = "auto" | Locale;

const DICTIONARIES: Record<Locale, Record<MobileMessageKey, string>> = {
  en: mobileEn,
  es: mobileEs,
};

const STORAGE_KEY = "velox.locale";

function systemLanguages(): readonly string[] {
  if (typeof navigator === "undefined") return [];
  return navigator.languages?.length ? navigator.languages : [navigator.language];
}

function loadPreference(): LocalePreference {
  try {
    const raw = globalThis.localStorage?.getItem(STORAGE_KEY);
    if (raw === "auto" || raw === "en" || raw === "es") return raw;
  } catch {
    // Ignore storage access errors
  }
  return "auto";
}

let preference: LocalePreference = loadPreference();
let locale: Locale = preference === "auto" ? detectLocale(systemLanguages()) : preference;
const listeners = new Set<() => void>();

export function getMobileLocale(): Locale {
  return locale;
}

export function setMobileLocale(next: LocalePreference): void {
  preference = next;
  try {
    globalThis.localStorage?.setItem(STORAGE_KEY, next);
  } catch {
    // Ignore storage access errors
  }
  const resolved = next === "auto" ? detectLocale(systemLanguages()) : next;
  if (resolved !== locale) {
    locale = resolved;
    if (typeof document !== "undefined") {
      document.documentElement.lang = locale;
    }
  }
  for (const cb of listeners) cb();
}

export function toggleMobileLocale(): void {
  setMobileLocale(locale === "es" ? "en" : "es");
}

export function mt(key: MobileMessageKey, vars?: Record<string, string | number>): string {
  return format(DICTIONARIES[locale][key] ?? mobileEn[key], vars);
}

function subscribe(cb: () => void): () => void {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

export function useMobileT(): typeof mt {
  useSyncExternalStore(subscribe, getMobileLocale, getMobileLocale);
  return mt;
}

if (typeof document !== "undefined") {
  document.documentElement.lang = locale;
}
