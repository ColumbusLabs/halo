declare module "virtual:halo-english-wording" {
  /** English entries whose wording Halo changes. */
  export const wording: Readonly<Record<string, unknown>>;
  /** Entries that keep a bare "T3", as in "the T3 team". */
  export const keepBareKeys: ReadonlyArray<string>;
}
