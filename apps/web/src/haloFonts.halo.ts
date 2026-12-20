const HALO_DEFAULT_SANS_FAMILY = '"Instrument Sans"';

export const HALO_SYSTEM_SANS_FONT_STACK =
  '-apple-system, BlinkMacSystemFont, "Inter Variable", "Segoe UI", system-ui, sans-serif';

export const HALO_DEFAULT_PROMPT_FONT_SIZE = "0.9375rem";

export function withHaloDefaultSansStack(baseStack: string): string {
  return `${HALO_DEFAULT_SANS_FAMILY}, ${baseStack}`;
}
