import { HALO_PRODUCT_NAME } from "@t3tools/shared/haloProductName";

/**
 * Halo in the app's own page, which `vite/haloIndexHtml.halo.ts` marks. Upstream tests have no
 * such page and keep reading upstream's name. Read at module load, before `startI18n` runs.
 */
export function haloBaseName(): string {
  return typeof document !== "undefined" && document.documentElement?.dataset.haloApp !== undefined
    ? HALO_PRODUCT_NAME
    : "T3 Code";
}
