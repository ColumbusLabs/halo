import { useAtomValue } from "@effect/atom-react";
import { useNavigation } from "@react-navigation/native";
import {
  type HiddenSettingsState,
  isHiddenSettingsPhrase,
} from "@t3tools/client-runtime/hidden-settings";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { Keyboard } from "react-native";

import { mobilePreferencesAtom, saveMobilePreferences } from "../../state/preferences";
import { useAtomCommand } from "../../state/use-atom-command";
import { openSettings } from "./settings-navigation";

// Halo's feed never folds background updates, so its hidden section would hold a dead switch.
const HALO_HAS_HIDDEN_SETTINGS: boolean = false;

export function useHiddenSettingsState(): HiddenSettingsState {
  const preferences = useAtomValue(mobilePreferencesAtom);
  const saved = AsyncResult.isSuccess(preferences) ? preferences.value : {};
  return {
    hiddenSettingsUnlocked: saved.hiddenSettingsUnlocked === true,
    foldBackgroundUpdates: saved.foldBackgroundUpdates === true,
  };
}

/** Opens the hidden Labs section when a settings search is its phrase. True when it did. */
export function useOpenHiddenSettings() {
  const navigation = useNavigation();
  const savePreferences = useAtomCommand(saveMobilePreferences);
  return (query: string): boolean => {
    if (!HALO_HAS_HIDDEN_SETTINGS || !isHiddenSettingsPhrase(query)) return false;
    void savePreferences({ hiddenSettingsUnlocked: true });
    Keyboard.dismiss();
    openSettings(navigation, "SettingsLabs");
    return true;
  };
}
