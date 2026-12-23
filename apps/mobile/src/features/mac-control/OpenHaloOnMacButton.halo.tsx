import type { EnvironmentConnectionPhase } from "@t3tools/client-runtime/connection";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useGT } from "gt-react-native";
import { View } from "react-native";

import { AppText } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { cn } from "../../lib/cn";
import { useOpenHaloOnMac } from "./useOpenHaloOnMac.halo";

export function OpenHaloOnMacButton(props: {
  readonly environmentId: EnvironmentId;
  readonly phase: EnvironmentConnectionPhase;
  readonly compact?: boolean;
  readonly className?: string;
}) {
  const gt = useGT();
  const { available, busy, notice, error, open } = useOpenHaloOnMac(
    props.environmentId,
    props.phase,
  );

  if (!available) return null;

  const label = busy ? gt`Opening…` : gt`Open Halo on Mac`;

  return (
    <View className={cn("gap-1", props.className)}>
      <Button
        label={label}
        accessibilityLabel={label}
        icon="play.fill"
        tone="primary"
        size={props.compact ? "compact" : "default"}
        disabled={busy}
        loading={busy}
        onPress={() => {
          void open();
        }}
      />
      {error ? (
        <AppText className="text-xs text-danger-foreground" numberOfLines={1}>
          {error}
        </AppText>
      ) : notice ? (
        <AppText className="text-xs text-foreground-muted" numberOfLines={1}>
          {notice}
        </AppText>
      ) : null}
    </View>
  );
}
