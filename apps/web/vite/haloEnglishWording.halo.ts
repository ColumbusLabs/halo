import type { Plugin } from "vite-plus";

import { haloEnglishWording } from "../src/i18n/haloCatalogRewrite.halo";
import english from "../src/i18n/translations/en.json" with { type: "json" };

const ID = "virtual:halo-english-wording";
const RESOLVED_ID = `\0${ID}`;

/**
 * Halo's English entries and the keys that keep a bare "T3", derived from the English catalog
 * at build time so the app never downloads or scans the whole catalog.
 */
export function haloEnglishWordingPlugin(): Plugin {
  let source: string | undefined;
  return {
    name: "halo:english-wording",
    resolveId: (id) => (id === ID ? RESOLVED_ID : undefined),
    load(id) {
      if (id !== RESOLVED_ID) return undefined;
      if (source === undefined) {
        const { wording, keepBareKeys } = haloEnglishWording(english);
        source = [
          `export const wording = ${JSON.stringify(wording)};`,
          `export const keepBareKeys = ${JSON.stringify(keepBareKeys)};`,
        ].join("\n");
      }
      return source;
    },
  };
}
