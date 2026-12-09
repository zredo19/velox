import { useSyncExternalStore } from "react";
import { detectLocale, format, type Locale } from "./core";
import { en, type MessageKey } from "./en";
import { es } from "./es";

export { detectLocale, format };

/**
 * Tiny i18n layer: two dictionaries (English is the source of keys, Spanish must cover all of
 * them, enforced by its type), a module-level locale store and `useT()` for components.
 * No library: the UI has a few hundred short strings and must not pay for ICU at startup.
 */
export type LocalePreference = "auto" | Locale;
export type { Locale, MessageKey };

const DICTIONARIES: Record<Locale, Record<MessageKey, string>> = { en, es };
const STORAGE_KEY = "velox.locale";

export const LOCALE_OPTIONS: { id: LocalePreference; label: string }[] = [
  { id: "auto", label: "Auto" },
  { id: "en", label: "English" },
  { id: "es", label: "Español" },
];

function systemLanguages(): readonly string[] {
  if (typeof navigator === "undefined") return [];
  return navigator.languages?.length ? navigator.languages : [navigator.language];
}

function loadPreference(): LocalePreference {
  try {
    const raw = globalThis.localStorage?.getItem(STORAGE_KEY);
    if (raw === "auto" || raw === "en" || raw === "es") return raw;
  } catch {
    // Ignore storage errors
  }
  return "auto";
}

let preference: LocalePreference = loadPreference();
let locale: Locale = preference === "auto" ? detectLocale(systemLanguages()) : preference;
const listeners = new Set<() => void>();

export function getLocale(): Locale {
  return locale;
}

export function getLocalePreference(): LocalePreference {
  return preference;
}

export function setLocalePreference(next: LocalePreference): void {
  preference = next;
  try {
    globalThis.localStorage?.setItem(STORAGE_KEY, next);
  } catch {
    // Ignore storage errors
  }
  const resolved = next === "auto" ? detectLocale(systemLanguages()) : next;
  if (resolved === locale) {
    for (const cb of listeners) cb(); // preference changed (e.g. auto ↔ explicit): refresh pickers
    return;
  }
  locale = resolved;
  document.documentElement.lang = locale;
  for (const cb of listeners) cb();
}

/** Translate with the current locale. Prefer `useT()` in components so they re-render on change. */
export function t(key: MessageKey, vars?: Record<string, string | number>): string {
  return format(DICTIONARIES[locale][key] ?? en[key], vars);
}

/** Translate in an explicit locale (tests, previews). */
export function translate(
  target: Locale,
  key: MessageKey,
  vars?: Record<string, string | number>,
): string {
  return format(DICTIONARIES[target][key] ?? en[key], vars);
}

function subscribe(cb: () => void): () => void {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

/**
 * Returns `t` and re-renders the component when the language changes. `t` itself is stable;
 * the returned locale is what changes, so memoized children that receive strings update too.
 */
export function useT(): typeof t {
  useSyncExternalStore(subscribe, getLocale, getLocale);
  return t;
}

/** Current preference ("auto" included), for the language picker. */
export function useLocalePreference(): LocalePreference {
  return useSyncExternalStore(subscribe, getLocalePreference, getLocalePreference);
}

if (typeof document !== "undefined") document.documentElement.lang = locale;
