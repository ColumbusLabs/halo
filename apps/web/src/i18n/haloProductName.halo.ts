import { haloProductName } from "@t3tools/shared/haloProductName";
import { getI18nCache, getI18nConfig } from "gt-i18n/internal";

import { DEFAULT_LOCALE } from "./locales";

type Catalog = Readonly<Record<string, unknown>>;

let installed = false;

/**
 * Halo's wording for text no catalog holds. It is upstream's text until the app starts, so
 * upstream tests, which never start it, keep reading what upstream wrote.
 */
export function haloAppText(text: string): string {
  return installed ? haloProductName(text) : text;
}

/** False in tests that never start the app. */
export function isHaloApp(): boolean {
  return installed;
}

function rewrite(node: unknown, keepBare: boolean): unknown {
  if (typeof node === "string") return haloProductName(node, { keepBare });
  if (Array.isArray(node)) {
    const next = node.map((child) => rewrite(child, keepBare));
    return next.some((child, index) => child !== node[index]) ? next : node;
  }
  if (node === null || typeof node !== "object") return node;
  const entries = Object.entries(node);
  const next = entries.map(([key, child]) => [key, rewrite(child, keepBare)] as const);
  return next.some(([, child], index) => child !== entries[index]![1])
    ? Object.fromEntries(next)
    : node;
}

function rewriteEntry(key: string, value: unknown, english: Catalog): unknown {
  return rewrite(value, JSON.stringify(english[key] ?? value).includes("T3 team"));
}

let englishSource: Promise<Catalog> | undefined;
function loadEnglishSource(): Promise<Catalog> {
  return (englishSource ??= import("./translations/en.json").then(
    (module) => module.default as Catalog,
  ));
}

/** Wraps GT's catalog loader so every translation names the product Halo. */
export function haloCatalogLoader(load: (locale: string) => Promise<unknown>) {
  return async (locale: string): Promise<unknown> => {
    if (!installed || locale === DEFAULT_LOCALE) return load(locale);
    const [catalog, english] = await Promise.all([load(locale), loadEnglishSource()]);
    return Object.fromEntries(
      Object.entries(catalog as Catalog).map(([key, value]) => [
        key,
        rewriteEntry(key, value, english),
      ]),
    );
  };
}

/**
 * GT renders English from the source and never reads a catalog for it. Halo's English differs
 * from the source, so this makes GT treat English as a translation of the entries that change.
 * Call it after `initializeGT`; `haloProductName.halo.browser.test.tsx` guards the GT internals.
 */
export function installHaloProductName(): void {
  installed = true;

  const config = getI18nConfig();
  const requiresTranslation = config.requiresTranslation.bind(config);
  config.requiresTranslation = (options) =>
    options?.locale === DEFAULT_LOCALE || requiresTranslation(options);

  let wording: Promise<Catalog> | undefined;
  let loadedWording: Catalog | undefined;
  const cache = getI18nCache();
  const loadTranslations = cache.loadTranslations.bind(cache);
  const getLoadedTranslations = cache.getLoadedTranslations.bind(cache);
  cache.loadTranslations = (locale) => {
    if (locale !== DEFAULT_LOCALE) return loadTranslations(locale);
    wording ??= loadEnglishSource().then((english) => {
      const changed = Object.entries(english).flatMap(([key, value]) => {
        const next = rewriteEntry(key, value, english);
        return next === value ? [] : [[key, next] as const];
      });
      loadedWording = Object.fromEntries(changed);
      return loadedWording;
    });
    return wording as ReturnType<typeof loadTranslations>;
  };
  cache.getLoadedTranslations = (locale) =>
    locale === DEFAULT_LOCALE
      ? (loadedWording as ReturnType<typeof getLoadedTranslations>)
      : getLoadedTranslations(locale);
}
