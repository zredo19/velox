import assert from "node:assert/strict";
import test from "node:test";
import { en } from "../src/i18n/en.ts";
import { es } from "../src/i18n/es.ts";
import { detectLocale, format } from "../src/i18n/core.ts";

const translate = (
  locale: "en" | "es",
  key: keyof typeof en,
  vars?: Record<string, string | number>,
) => format((locale === "es" ? es : en)[key], vars);

const placeholders = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();

test("every English key has a Spanish translation with the same placeholders", () => {
  for (const key of Object.keys(en) as (keyof typeof en)[]) {
    const translated = es[key];
    assert.ok(translated && translated.trim(), `missing es for ${key}`);
    assert.deepEqual(placeholders(translated), placeholders(en[key]), `placeholders differ for ${key}`);
  }
  assert.deepEqual(Object.keys(es).sort(), Object.keys(en).sort(), "es has keys that en lacks");
});

test("format fills placeholders and leaves unknown ones visible", () => {
  assert.equal(format("Copy path: {path}", { path: "C:\\x" }), "Copy path: C:\\x");
  assert.equal(format("{count} watching", { count: 3 }), "3 watching");
  assert.equal(format("Hi {name}"), "Hi {name}");
  assert.equal(format("Hi {name}", { other: 1 }), "Hi {name}");
});

test("detectLocale maps any Spanish variant to es and defaults to en", () => {
  assert.equal(detectLocale(["es-CL", "en-US"]), "es");
  assert.equal(detectLocale(["es"]), "es");
  assert.equal(detectLocale(["en-GB", "es-ES"]), "en");
  assert.equal(detectLocale(["fr-FR", "es-MX"]), "es");
  assert.equal(detectLocale(["de-DE"]), "en");
  assert.equal(detectLocale([]), "en");
});

test("translate uses the requested locale", () => {
  assert.equal(translate("es", "titlebar.search"), "Buscar…");
  assert.equal(translate("en", "titlebar.search"), "Search…");
  assert.equal(translate("es", "titlebar.fullControl.one", { peer: "Ana" }), "Ana tiene control total");
});
