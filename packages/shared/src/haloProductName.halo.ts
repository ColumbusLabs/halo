export const HALO_PRODUCT_NAME = "Halo";

export const HALO_GLYPH_VIEW_BOX = "0 0 120 120";
export const HALO_GLYPH_PATH =
  "M28 103C9 90 2 73 4 55C7 27 30 8 60 8C91 8 113 28 116 55C118 74 108 92 93 105C105 89 109 72 105 58C100 39 82 26 60 26C38 26 23 40 16 59C10 76 15 91 28 103Z M60 38C62 56 69 61 89 65C69 68 62 74 60 95C58 74 51 68 31 65C51 61 58 56 60 38Z M44 72C31 82 31 90 44 89C65 88 91 76 95 64C98 57 91 54 81 55C98 51 106 58 102 68C95 82 68 95 43 97C23 98 22 86 44 72Z";

const PRODUCT_NAME = /T3[  -]Code(?=s?(?![A-Za-z]))/g;
// T3 Connect, T3 Chat, the T3 team and T3 Tools are services and people that are still T3's.
const BARE_NAME = /\bT3\b(?![  -](?:Connect|Chat|team|Tools))/g;

/**
 * T3 Code's copy as a Halo user reads it. Lowercase `t3` (the command, `~/.t3`, the `t3code`
 * scheme) never matches. `keepBare` leaves a lone "T3" for translations of a sentence about
 * T3's team, where word order hides it from the lookahead.
 */
export function haloProductName(text: string, options?: { readonly keepBare?: boolean }): string {
  const renamed = text.replace(PRODUCT_NAME, HALO_PRODUCT_NAME);
  return options?.keepBare ? renamed : renamed.replace(BARE_NAME, HALO_PRODUCT_NAME);
}
