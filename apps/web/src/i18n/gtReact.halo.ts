// The app's `gt-react`, which `vite/haloGtReact.halo.ts` swaps in for every import of it in
// `src`. It is gt-react except for `getGT`, `getMessages`, `useGT` and `useMessages`: since GT
// samsara.21 they render English straight from the source (the hooks only in production
// builds), so the text they resolve would name T3 Code.
import type { GT, M } from "gt-i18n";
import { createGT, createMessages } from "gt-i18n/internal";
import {
  getGT as gtGetGT,
  getLocale,
  getMessages as gtGetMessages,
  useGT as gtUseGT,
  useLocale,
  useMessages as gtUseMessages,
} from "gt-react";

import { haloEnglishLookup, isHaloApp } from "./haloProductName.halo";
import { DEFAULT_LOCALE } from "./locales";

export * from "gt-react";

const englishParams = { getLocale: () => DEFAULT_LOCALE, lookupTranslation: haloEnglishLookup };
let englishGT: GT | undefined;
let englishMessages: M | undefined;

const isHaloEnglish = (locale: string) => isHaloApp() && locale === DEFAULT_LOCALE;
const haloGT = () => (englishGT ??= createGT(englishParams));
const haloMessages = () => (englishMessages ??= createMessages(englishParams));

export async function getGT(): Promise<GT> {
  return isHaloEnglish(getLocale()) ? haloGT() : gtGetGT();
}

export async function getMessages(): Promise<M> {
  return isHaloEnglish(getLocale()) ? haloMessages() : gtGetMessages();
}

export function useGT(): GT {
  const gt = gtUseGT();
  const locale = useLocale();
  return isHaloEnglish(locale) ? haloGT() : gt;
}

export function useMessages(): M {
  const m = gtUseMessages();
  const locale = useLocale();
  return isHaloEnglish(locale) ? haloMessages() : m;
}
