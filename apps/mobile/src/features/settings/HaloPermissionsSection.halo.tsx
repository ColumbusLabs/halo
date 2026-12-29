import type { RuntimeMode } from "@t3tools/contracts/providerPolicy";
import { type Msg, useGT, useMessages } from "gt-react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { ListChoiceRow } from "../../components/ui/ListChoiceRow";
import { SettingsSection } from "./components/SettingsSection";

/** Halo's Permissions page lists every default as its own row. */
export function HaloPermissionsSection(props: {
  readonly choices: ReadonlyArray<{
    readonly mode: RuntimeMode;
    readonly label: string | Msg;
    readonly description: string | Msg;
    readonly disabledReason?: string;
  }>;
  /** Null while the selected targets differ. */
  readonly value: RuntimeMode | null;
  readonly footer: string | undefined;
  readonly pending: boolean;
  readonly disabled: boolean;
  readonly onSelect: (mode: RuntimeMode) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  return (
    <SettingsSection
      title={gt`Default permissions`}
      footer={props.footer}
      trailing={
        !props.pending && props.value === null ? (
          <Text className="px-2 text-sm text-foreground-muted android:px-4">
            {gt({ context: "values differ across targets" })`Mixed`}
          </Text>
        ) : null
      }
    >
      {props.choices.map((choice, index) => (
        <ListChoiceRow
          key={choice.mode}
          label={m(choice.label)}
          description={choice.disabledReason ?? m(choice.description)}
          selected={props.value === choice.mode}
          separated={index > 0}
          disabled={props.disabled || choice.disabledReason !== undefined}
          onPress={() => props.onSelect(choice.mode)}
        />
      ))}
    </SettingsSection>
  );
}
