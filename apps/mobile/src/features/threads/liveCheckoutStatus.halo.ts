import type { EnvironmentQueryView } from "../../state/query";

// A status subscription stays `isPending` for as long as it is open, so pending never means stale here.
export function liveCheckoutStatus<A>(
  query: Pick<EnvironmentQueryView<A>, "data" | "error">,
): A | null {
  return query.error === null ? query.data : null;
}
