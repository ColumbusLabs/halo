import type { ComponentProps } from "react";

import { FloatingWorkingControl } from "./floating-working-control";
import { LiveAccentColorContext } from "./live-activity-dots";
import { modelAccentColor } from "./model-preset-switcher";

/** The pill sits outside the feed, so it needs the chat's model color handed to it as well. */
export function HaloFloatingWorkingControl({
  model,
  provider,
  ...props
}: ComponentProps<typeof FloatingWorkingControl> & {
  readonly model: string;
  readonly provider: { readonly driver: string; readonly accentColor?: string } | undefined;
}) {
  return (
    <LiveAccentColorContext
      value={modelAccentColor(model, provider?.driver, provider?.accentColor)}
    >
      <FloatingWorkingControl {...props} />
    </LiveAccentColorContext>
  );
}
