import * as Effect from "effect/Effect";

import * as DesktopAppSettings from "../settings/DesktopAppSettings.ts";

// Halo publishes only the stable feed, so a Nightly track carried over from T3 Code would never
// find an update. Settings hide the track picker for the same reason.
export const haloPinStableUpdateChannel = Effect.gen(function* () {
  const desktopSettings = yield* DesktopAppSettings.DesktopAppSettings;
  const settings = yield* desktopSettings.get;
  if (settings.updateChannel !== "nightly") return;
  yield* desktopSettings.setUpdateChannel("latest").pipe(Effect.ignore);
}).pipe(Effect.withSpan("desktop.halo.pinStableUpdateChannel"));
