import * as NodeURL from "node:url";

import type { Plugin } from "vite-plus";

const SHIM = NodeURL.fileURLToPath(new URL("../src/i18n/gtReact.halo.ts", import.meta.url));
const SOURCE = NodeURL.fileURLToPath(new URL("../src/", import.meta.url));

/**
 * Points the app's `gt-react` imports at `src/i18n/gtReact.halo.ts`, so upstream code that
 * resolves text with `useGT()`, `useMessages()`, `getGT()` or `getMessages()` gets Halo's
 * English. Only the shim itself reads the real package.
 */
export function haloGtReactPlugin(): Plugin {
  return {
    name: "halo:gt-react",
    enforce: "pre",
    resolveId(id, importer) {
      if (id !== "gt-react" || !importer) return undefined;
      const path = importer.split("?")[0]!;
      return path.startsWith(SOURCE) && path !== SHIM ? SHIM : undefined;
    },
  };
}
