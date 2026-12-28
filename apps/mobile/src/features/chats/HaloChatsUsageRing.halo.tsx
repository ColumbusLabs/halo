import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { use, useEffect, useEffectEvent } from "react";

import { useNowMinuteMs } from "../../lib/clock";
import { mobilePreferencesAtom } from "../../state/preferences";
import { environmentPresentations } from "../../state/presentation";
import { environmentThreadShells } from "../../state/threads";
import { useStickyComposerModelSelection } from "../../state/use-composer-drafts";
import { refreshableEnvironmentsAtom } from "../../widgets/useSubscriptionUsage";
import { ThreadHeaderUsageRing } from "../threads/ThreadHeaderUsageRing";
import { refreshEnvironmentLimits } from "../usage/usageLimitsRefresh";
import { selectChatTabHeaderUsage } from "./chatTabUsage.halo";

/** The Chats header's usage ring, subscribed on its own so its updates don't re-render the list. */
export function HaloChatsUsageRing(props: { readonly onPress: () => void }) {
  const now = useNowMinuteMs();
  const registry = use(RegistryContext);
  const presentations = useAtomValue(environmentPresentations.presentationsWithProvidersAtom);
  const threads = useAtomValue(environmentThreadShells.quietThreadShellsAtom);
  const stickyModelSelection = useStickyComposerModelSelection();
  const preferences = useAtomValue(mobilePreferencesAtom);
  const refreshable = useAtomValue(refreshableEnvironmentsAtom);
  const saved = AsyncResult.isSuccess(preferences) ? preferences.value : undefined;
  const hiddenUsageLimitWindows = saved?.hiddenUsageLimitWindows;
  const hiddenWindows =
    hiddenUsageLimitWindows && hiddenUsageLimitWindows.length > 0
      ? new Set(hiddenUsageLimitWindows)
      : undefined;
  const { usage, refreshEnvironmentIds } = selectChatTabHeaderUsage({
    presentations,
    threads,
    lastOpenedChatModel: saved?.lastOpenedChatModel,
    stickyModelSelection,
    preferredEnvironmentId: saved?.lastThreadProject
      ? EnvironmentId.make(saved.lastThreadProject.environmentId)
      : null,
    providerOrder: saved?.usageLimitsProviderOrder,
    hiddenWindows,
    now,
  });
  const readyEnvironmentIds = refreshEnvironmentIds.filter((id) => refreshable.includes(id));
  const refreshKey =
    readyEnvironmentIds.length > 0 ? `${now}:${readyEnvironmentIds.join("\0")}` : null;
  const refreshChatTabLimits = useEffectEvent(() => {
    for (const environmentId of readyEnvironmentIds) {
      void refreshEnvironmentLimits(registry, environmentId, { automatic: true });
    }
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- refreshes missing or expired usage limits once the environment's thread list has loaded so the header ring stays populated
  useEffect(() => {
    if (refreshKey === null) return;
    refreshChatTabLimits();
  }, [refreshKey]);

  return (
    <ThreadHeaderUsageRing
      percent={usage?.percent ?? null}
      windowLabel={usage?.windowLabel}
      driver={usage?.driver}
      onPress={props.onPress}
    />
  );
}
