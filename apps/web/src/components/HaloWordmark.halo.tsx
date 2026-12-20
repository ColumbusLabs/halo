import type { SVGProps } from "react";
import { HALO_GLYPH_PATH, HALO_GLYPH_VIEW_BOX } from "@t3tools/shared/haloProductName";

import { cn } from "../lib/utils";

export function HaloGlyph(props: SVGProps<SVGSVGElement>) {
  return (
    <svg {...props} viewBox={HALO_GLYPH_VIEW_BOX} xmlns="http://www.w3.org/2000/svg">
      <path d={HALO_GLYPH_PATH} fill="currentColor" />
    </svg>
  );
}

export function HaloWordmark({ className }: { readonly className?: string }) {
  const useDefaultSize = !className || /\btext-sm\b/.test(className);
  return (
    <span
      data-halo-wordmark={useDefaultSize ? "default" : "sized"}
      className={cn("inline-flex min-w-0 items-center gap-1.5 leading-none", className)}
    >
      <HaloGlyph className="size-4 shrink-0" aria-hidden />
      <span className="truncate font-medium tracking-tight">{"Halo"}</span>
    </span>
  );
}
