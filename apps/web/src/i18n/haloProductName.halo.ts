import { haloProductName } from "@t3tools/shared/haloProductName";
import {
  createGlobalSingleton,
  getI18nConfig,
  hashContent,
  type CreateGTParams,
  type I18nCache,
} from "gt-i18n/internal";
import { keepBareKeys, wording } from "virtual:halo-english-wording";

import { rewriteHaloCatalogEntry, type HaloCatalog } from "./haloCatalogRewrite.halo";
import { DEFAULT_LOCALE } from "./locales";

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

const keepBare = new Set(keepBareKeys);

// GT's own singletons, under the names gt-i18n and @generaltranslation/react-core register them.
const notInitialized = () => "GT is not initialized";
const i18nCache = createGlobalSingleton<I18nCache>({
  namespace: "i18n",
  key: "i18nCache",
  notInitialized,
});
const translationsSnapshot = createGlobalSingleton<Record<string, Record<string, unknown>>>({
  namespace: "reactCore",
  key: "translationsSnapshot",
  notInitialized,
});

type LookupTranslation = CreateGTParams["lookupTranslation"];

/** Halo's English entry for a message, or none where Halo's English is the source. */
export const haloEnglishLookup: LookupTranslation = (tree, options) =>
  (wording as Record<string, ReturnType<LookupTranslation>>)[
    options.$_hash ?? hashContent(tree, options)
  ];

/** Wraps GT's catalog loader so every translation names the product Halo. */
export function haloCatalogLoader(load: (locale: string) => Promise<unknown>) {
  return async (locale: string): Promise<unknown> => {
    if (!installed || locale === DEFAULT_LOCALE) return load(locale);
    const catalog = (await load(locale)) as HaloCatalog;
    return Object.fromEntries(
      Object.entries(catalog).map(([key, value]) => [
        key,
        rewriteHaloCatalogEntry(value, keepBare.has(key)),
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

  if (!i18nCache.isInitialized()) {
    // Production builds keep no I18nCache: components read a global snapshot that never loads
    // English, so Halo's English goes straight into it.
    const snapshot = translationsSnapshot.get();
    snapshot[DEFAULT_LOCALE] = Object.assign(
      Object.create(null),
      snapshot[DEFAULT_LOCALE],
      wording,
    );
    return;
  }

  const cache = i18nCache.get();
  const loadTranslations = cache.loadTranslations.bind(cache);
  const getLoadedTranslations = cache.getLoadedTranslations.bind(cache);
  cache.loadTranslations = (locale) =>
    locale === DEFAULT_LOCALE
      ? (Promise.resolve(wording) as ReturnType<typeof loadTranslations>)
      : loadTranslations(locale);
  cache.getLoadedTranslations = (locale) =>
    locale === DEFAULT_LOCALE
      ? (wording as ReturnType<typeof getLoadedTranslations>)
      : getLoadedTranslations(locale);
}
