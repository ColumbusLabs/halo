import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Atom from "effect/reactivity/Atom";

import { refreshableEnvironmentsAtom } from "../../widgets/useSubscriptionUsage";

/** Whether an environment's limits may be refreshed without competing with its thread list. */
export const limitsRefreshReadyAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.make((get) => get(refreshableEnvironmentsAtom).includes(environmentId)).pipe(
    Atom.withLabel(`mobile:limits-refresh-ready:${environmentId}`),
  ),
);
