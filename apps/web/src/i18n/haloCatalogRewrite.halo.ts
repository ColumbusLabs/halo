import { haloProductName } from "@t3tools/shared/haloProductName";

export type HaloCatalog = Readonly<Record<string, unknown>>;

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

/** An entry with Halo's name. `keepBare` leaves a bare "T3", as in "the T3 team", alone. */
export function rewriteHaloCatalogEntry(value: unknown, keepBare: boolean): unknown {
  return rewrite(value, keepBare);
}

/** What the app needs from the English catalog, worked out once at build time. */
export function haloEnglishWording(english: HaloCatalog) {
  const keepBareKeys = Object.keys(english).filter((key) =>
    JSON.stringify(english[key]).includes("T3 team"),
  );
  const keepBare = new Set(keepBareKeys);
  const wording = Object.fromEntries(
    Object.entries(english).flatMap(([key, value]) => {
      const next = rewrite(value, keepBare.has(key));
      return next === value ? [] : [[key, next] as const];
    }),
  );
  return { wording, keepBareKeys };
}
