import { useAtomValue } from "@effect/atom-react";
import {
  atomCommandFailureMessage,
  isAtomCommandInterrupted,
} from "@t3tools/client-runtime/state/runtime";
import { getMessages, useGT } from "gt-react-native";
import { useState } from "react";
import { Platform } from "react-native";

import * as Dialog from "../../components/ui/Dialog";
import { useEnvironmentServerConfig } from "../../state/entities";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { SettingsSection } from "./components/SettingsSection";
import { SettingsSwitchRow } from "./components/SettingsSwitchRow";
import { useSettingsEnvironmentFilter, type SettingsTarget } from "./settings-environment-filter";

/** Halo's own push alerts, sent by each server's watcher. Only iPhones receive them. */
export function HaloPhoneAlertsSection() {
  if (Platform.OS !== "ios") return null;
  return <PhoneAlertServers />;
}

function PhoneAlertServers() {
  const { availableTargets } = useSettingsEnvironmentFilter();
  return availableTargets.map((target) => (
    <PhoneAlertServer key={target.environmentId} environment={target} />
  ));
}

function PhoneAlertServer({ environment }: { readonly environment: SettingsTarget }) {
  const gt = useGT();
  const environmentId = environment.environmentId;
  const onlyWhenDone = useEnvironmentServerConfig(environmentId)?.settings.haloNotifyOnlyWhenDone;
  const canUpdate = useAtomValue(serverEnvironment.updateSettings.permissionAtom(environmentId));
  const updateSettings = useAtomCommand(serverEnvironment.updateSettings, "phone alerts");
  const [saving, setSaving] = useState(false);

  return (
    <SettingsSection title={environment.label}>
      <SettingsSwitchRow
        icon="bell.badge"
        label={gt`Only when finished or waiting on you`}
        subtitle={gt`Stays quiet while subagents or background work are still running. Applies to every iPhone on this server.`}
        value={onlyWhenDone === true}
        disabled={!canUpdate || saving || onlyWhenDone === undefined}
        onValueChange={async (haloNotifyOnlyWhenDone) => {
          setSaving(true);
          const result = await updateSettings({
            environmentId,
            input: { patch: { haloNotifyOnlyWhenDone } },
          });
          setSaving(false);
          if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
            const resolveMessage = await getMessages();
            Dialog.alert(
              gt`Could not save settings`,
              atomCommandFailureMessage(result, resolveMessage),
            );
          }
        }}
      />
    </SettingsSection>
  );
}
