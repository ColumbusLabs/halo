// The app's `gt-react`, which `vite/haloGtReact.halo.ts` swaps in for every import of it in
// `src`. It is gt-react except for `getGT` and `getMessages`: since GT samsara.21 they render
// English straight from the source, so text resolved outside React would name T3 Code.
import type { GT, M } from "gt-i18n";
import { createGT, createMessages } from "gt-i18n/internal";
import { getGT as gtGetGT, getLocale, getMessages as gtGetMessages } from "gt-react";

import { haloEnglishLookup, isHaloApp } from "./haloProductName.halo";
import { DEFAULT_LOCALE } from "./locales";

export * from "gt-react";

function haloEnglishParams() {
  return isHaloApp() && getLocale() === DEFAULT_LOCALE
    ? { getLocale: () => DEFAULT_LOCALE, lookupTranslation: haloEnglishLookup }
    : null;
}

export async function getGT(): Promise<GT> {
  const params = haloEnglishParams();
  return params ? createGT(params) : gtGetGT();
}

export async function getMessages(): Promise<M> {
  const params = haloEnglishParams();
  return params ? createMessages(params) : gtGetMessages();
}
