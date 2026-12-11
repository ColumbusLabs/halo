import { OPTIONAL_NAVIGATION_ENTRIES } from "@t3tools/client-runtime/navigation-entries";

type OptionalNavigationEntry = (typeof OPTIONAL_NAVIGATION_ENTRIES)[number];

/** Halo opens Usage from the thread details panel header rather than the sidebar footer. */
export const HALO_OPTIONAL_NAVIGATION_ENTRIES = OPTIONAL_NAVIGATION_ENTRIES.filter(
  (entry): entry is Exclude<OptionalNavigationEntry, "usage"> => entry !== "usage",
);
