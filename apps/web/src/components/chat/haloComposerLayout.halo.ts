/** Halo names permissions in the composer row (Antigravity-style), never in the context strip. */
export const HALO_PERMISSIONS_IN_COMPOSER_ROW = true;
/** Footer controls: model chip right after "+", permissions pushed to the right next to mic/send. */
export const HALO_FOOTER_CONTROLS_CLASS = "justify-between";
/** With a context row, the shell becomes a single-border matte tray: strip on top, the card inset below. */
export const HALO_COMPOSER_TRAY_CLASS =
  "data-context-row:flex data-context-row:flex-col data-context-row:rounded-[1.25rem] data-context-row:border data-context-row:border-(--chat-composer-contrast-outline) data-context-row:bg-(--halo-composer-tray-surface,var(--chat-composer-glass-surface)) data-context-row:p-1 data-context-row:[&>div:has([data-slot=composer-context-strip])]:order-first";
/** The card inside the tray uses a smaller radius and drops its duplicate border and glass glare. */
export const HALO_COMPOSER_TRAY_HOST_CLASS =
  "group-data-context-row/composer-surface:rounded-xl group-data-context-row/composer-surface:shadow-none group-data-context-row/composer-surface:before:rounded-xl group-data-context-row/composer-surface:before:[backdrop-filter:none] group-data-context-row/composer-surface:before:[-webkit-backdrop-filter:none] group-data-context-row/composer-surface:after:border-transparent group-data-context-row/composer-surface:after:shadow-none";
/** The strip sits on the tray, not on page glass, and lists items left to right. */
export const HALO_CONTEXT_STRIP_CLASS =
  "bg-transparent! [backdrop-filter:none]! [-webkit-backdrop-filter:none]! gap-3 px-2 pt-1 pb-1.5";
/** Strip groups never stretch, so items stay packed to the left like Antigravity's. */
export const HALO_CONTEXT_STRIP_GROUP_CLASS = "flex-none";
export const HALO_CONTEXT_STRIP_BRANCH_CLASS = "@xl/composer-surface:ml-0";
