import { useAtomValue } from "@effect/atom-react";
import { useFocusEffect } from "@react-navigation/native";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { useCallback } from "react";

import { appAtomRegistry } from "../../state/atom-registry";
import { mobilePreferencesAtom, saveMobilePreferences } from "../../state/preferences";

/** Records the focused chat's model so the Chats header keeps showing that provider's usage. */
export function useRememberOpenedChatModel(
  environmentId: EnvironmentId,
  modelSelection: ModelSelection | null | undefined,
) {
  const preferencesLoaded = AsyncResult.isSuccess(useAtomValue(mobilePreferencesAtom));
  const instanceId = modelSelection?.instanceId;
  const model = modelSelection?.model;

  useFocusEffect(
    useCallback(() => {
      if (!preferencesLoaded || !environmentId || !instanceId || !model) return;
      const preferences = appAtomRegistry.get(mobilePreferencesAtom);
      if (!AsyncResult.isSuccess(preferences)) return;
      const last = preferences.value.lastOpenedChatModel;
      if (
        last?.environmentId === environmentId &&
        last.instanceId === instanceId &&
        last.model === model
      ) {
        return;
      }
      void runAtomCommand(appAtomRegistry, saveMobilePreferences, {
        lastOpenedChatModel: { environmentId, instanceId, model },
      });
    }, [environmentId, instanceId, model, preferencesLoaded]),
  );
}
