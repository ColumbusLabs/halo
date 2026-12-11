import type { SVGProps } from "react";

import { HaloGlyph } from "./HaloWordmark.halo";

// Halo shows its own mark everywhere upstream shows T3's.
export function T3Wordmark(props: SVGProps<SVGSVGElement>) {
  return <HaloGlyph {...props} />;
}
