export const HALO_SIDEBAR_DEFAULT_WIDTH = 19.5 * 16;

// Matches --thread-details-panel-width + 12px card gap (284px-368px) so the
// center of the lane between both side columns aligns with the full window center.
const HALO_SIDEBAR_AUTO_MIN_WIDTH = 280;
const HALO_SIDEBAR_AUTO_MAX_WIDTH = 368;
const HALO_SIDEBAR_AUTO_VIEWPORT_RATIO = 0.21;

/**
 * Scales the default sidebar width with the window when the user has not dragged a custom width,
 * giving chat titles more room on wider displays while staying compact on smaller windows.
 */
export function resolveHaloSidebarDefaultWidth(viewportWidth: number): number {
  if (!Number.isFinite(viewportWidth) || viewportWidth <= 0) {
    return HALO_SIDEBAR_DEFAULT_WIDTH;
  }
  return Math.round(
    Math.min(
      HALO_SIDEBAR_AUTO_MAX_WIDTH,
      Math.max(HALO_SIDEBAR_AUTO_MIN_WIDTH, viewportWidth * HALO_SIDEBAR_AUTO_VIEWPORT_RATIO),
    ),
  );
}

/**
 * Centers the chat column in the visible lane between the sidebar and an inline details card
 * rather than across the full canvas, avoiding a wide empty gutter on the left.
 */
export function resolveHaloChatCenterLeft(
  containerWidth: number,
  normalWidth: number,
  detailsCard: { readonly left: number } | null,
): number {
  const laneSpan = detailsCard ? detailsCard.left : containerWidth;
  return (laneSpan - normalWidth) / 2;
}

/**
 * Upstream reserves a stand-in lane for a hidden details card during panel transitions, which
 * assumes the chat centers across the whole canvas. Halo centers it in the lane beside the card,
 * so it keeps its settled layout through transitions instead.
 */
export const HALO_SKIPS_TRANSITION_CARD_LANE = true;
