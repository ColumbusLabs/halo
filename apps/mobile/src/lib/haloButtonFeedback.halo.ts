import * as Haptics from "expo-haptics";

/** Fires iOS's soft impact haptic, ignoring environments where native haptics are unavailable. */
export function triggerSoftHaptic(): void {
  const impactAsync = Haptics.impactAsync;
  const softStyle = Haptics.ImpactFeedbackStyle?.Soft;
  if (typeof impactAsync !== "function" || softStyle === undefined) {
    return;
  }
  try {
    const result = impactAsync(softStyle);
    if (result && typeof result.catch === "function") {
      void result.catch(() => undefined);
    }
  } catch {
    // Native haptics are unavailable on web or in mocked test environments.
  }
}

/** Always fires soft haptics; skips one-shot press motion when reduced motion is enabled. */
export function runHaloButtonFeedback(reducedMotion: boolean, animate?: () => void): void {
  triggerSoftHaptic();
  if (!reducedMotion && animate) {
    animate();
  }
}
