import { useAtomValue } from "@effect/atom-react";
import {
  atomCommandFailureMessage,
  isAtomCommandInterrupted,
  runAtomCommand,
} from "@t3tools/client-runtime/state/runtime";
import { msg } from "gt-i18n";
import { Platform } from "nitro-ui-core";
import { useState } from "react";

import { m as mNow, useMessages } from "../../i18n/messages.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { serverEnvironment } from "../../state/server.ts";
import { GroupedSection } from "../../ui/Grouped.tsx";
import { showAlert } from "../../ui/uikit.ts";
import { ToggleRow } from "./controls.tsx";
import { type SettingsTarget, settingsTargetsAtom } from "./EnvironmentPicker.tsx";

/** Halo's own push alerts, sent by each server's watcher. Only iPhones receive them. */
export function HaloPhoneAlertsSection() {
  if (Platform.OS !== "ios") return null;
  return <PhoneAlertServers />;
}

function PhoneAlertServers() {
  const targets = useAtomValue(settingsTargetsAtom);
  return targets.map((target) => <PhoneAlertServer key={target.environmentId} target={target} />);
}

function PhoneAlertServer(props: { readonly target: SettingsTarget }) {
  const m = useMessages();
  const environmentId = props.target.environmentId;
  const onlyWhenDone = useAtomValue(serverEnvironment.configValueAtom(environmentId))?.settings
    .haloNotifyOnlyWhenDone;
  const canUpdate = useAtomValue(serverEnvironment.updateSettings.permissionAtom(environmentId));
  const [saving, setSaving] = useState(false);

  return (
    <GroupedSection title={props.target.label}>
      <ToggleRow
        title={m(msg("Only when finished or waiting on you"))}
        description={m(
          msg(
            "Stays quiet while subagents or background work are still running. Applies to every iPhone on this server.",
          ),
        )}
        value={onlyWhenDone === true}
        disabled={!canUpdate || saving || onlyWhenDone === undefined}
        onChange={async (haloNotifyOnlyWhenDone) => {
          setSaving(true);
          const result = await runAtomCommand(appAtomRegistry, serverEnvironment.updateSettings, {
            environmentId,
            input: { patch: { haloNotifyOnlyWhenDone } },
          });
          setSaving(false);
          if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
            void showAlert(
              mNow(msg("Could not save settings")),
              atomCommandFailureMessage(result, mNow),
            );
          }
        }}
      />
    </GroupedSection>
  );
}
