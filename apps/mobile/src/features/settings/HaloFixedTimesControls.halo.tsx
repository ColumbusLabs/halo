import { DateTimePicker } from "@expo/ui/community/datetime-picker";
import {
  createFixedTimeDraftRow,
  draftFixedTimes,
  MAX_FIXED_TIMES_OF_DAY,
  removeFixedTimeRow,
  suggestNextFixedTime,
  updateFixedTimeRow,
  type FixedTimeDraftRow,
  type FixedTimesSupportState,
} from "@t3tools/contracts/fixedTimes.halo";
import { T, useGT } from "gt-react-native";
import { Platform, Pressable, View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";

export function HaloFixedTimesRows({
  timeOfDay,
  extraTimesOfDay,
  runAtZone,
  fixedTimesSupport,
  disabled,
  openPickerId,
  onOpenPickerIdChange,
  formatTime,
  timePickerValue,
  onChange,
}: {
  readonly timeOfDay: string;
  readonly extraTimesOfDay: ReadonlyArray<FixedTimeDraftRow>;
  readonly runAtZone: string | undefined;
  readonly fixedTimesSupport: FixedTimesSupportState;
  readonly disabled: boolean;
  readonly openPickerId: string | null;
  readonly onOpenPickerIdChange: (id: string | null) => void;
  readonly formatTime: (value: string) => string;
  readonly timePickerValue: (value: string) => Date;
  readonly onChange: (next: {
    readonly timeOfDay: string;
    readonly extraTimesOfDay: ReadonlyArray<FixedTimeDraftRow>;
  }) => void;
}) {
  const gt = useGT();
  const rows: ReadonlyArray<FixedTimeDraftRow> = [
    { id: "primary", value: timeOfDay },
    ...extraTimesOfDay,
  ];
  const hasMultiple = rows.length > 1;
  const canAddTime = fixedTimesSupport === "supported" && rows.length < MAX_FIXED_TIMES_OF_DAY;

  return (
    <>
      {rows.map((row, index) => {
        const label = hasMultiple
          ? gt`Time ${{ number: index + 1 }}`
          : gt({ context: "time of day" })`Time`;
        const formatted = row.value ? formatTime(row.value) : gt`Choose time`;
        const rowAccessibilityLabel = hasMultiple
          ? runAtZone
            ? gt`Time ${{ number: index + 1 }}, ${{ time: formatted }} ${{ zone: runAtZone }}`
            : gt`Time ${{ number: index + 1 }}, ${{ time: formatted }}`
          : runAtZone
            ? gt`Time, ${{ time: formatted }} ${{ zone: runAtZone }}`
            : gt`Time, ${{ time: formatted }}`;

        return (
          <View key={row.id}>
            <View className="min-h-14 flex-row items-center gap-3 border-t border-border-subtle px-4 py-3">
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={rowAccessibilityLabel}
                disabled={disabled}
                onPress={() => onOpenPickerIdChange(openPickerId === row.id ? null : row.id)}
                className="min-w-0 flex-1 flex-row items-center gap-3 active:opacity-70"
              >
                <Text textRole="body" className="text-foreground">
                  {label}
                </Text>
                <Text
                  textRole="footnote"
                  className="min-w-0 flex-1 text-right text-foreground-muted"
                >
                  {formatted}
                  {runAtZone ? ` ${runAtZone}` : ""}
                </Text>
                <SymbolView
                  name="chevron.right"
                  size={14}
                  tintColorClassName="accent-chevron"
                  type="monochrome"
                />
              </Pressable>
              {hasMultiple ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={gt`Remove time ${{ number: index + 1 }}`}
                  disabled={disabled}
                  hitSlop={8}
                  onPress={() => {
                    if (openPickerId === row.id || index === 0) onOpenPickerIdChange(null);
                    onChange(removeFixedTimeRow(timeOfDay, extraTimesOfDay, index));
                  }}
                  className="active:opacity-70"
                >
                  <SymbolView
                    name="trash"
                    size={16}
                    tintColorClassName="accent-danger-foreground"
                  />
                </Pressable>
              ) : null}
            </View>
            {openPickerId === row.id ? (
              <DateTimePicker
                value={timePickerValue(row.value || "09:00")}
                mode="time"
                display={Platform.OS === "ios" ? "spinner" : "default"}
                onDismiss={() => onOpenPickerIdChange(null)}
                onValueChange={(_, selected) => {
                  if (Platform.OS === "android") onOpenPickerIdChange(null);
                  const nextValue = `${String(selected.getHours()).padStart(2, "0")}:${String(selected.getMinutes()).padStart(2, "0")}`;
                  onChange(updateFixedTimeRow(timeOfDay, extraTimesOfDay, index, nextValue));
                }}
              />
            ) : null}
          </View>
        );
      })}
      {canAddTime ? (
        <Pressable
          accessibilityRole="button"
          disabled={disabled}
          onPress={() => {
            if (!canAddTime || disabled) return;
            const nextRow = createFixedTimeDraftRow(
              suggestNextFixedTime(draftFixedTimes(timeOfDay, extraTimesOfDay)),
            );
            onChange({
              timeOfDay,
              extraTimesOfDay: [...extraTimesOfDay, nextRow],
            });
            onOpenPickerIdChange(nextRow.id);
          }}
          className="min-h-14 flex-row items-center gap-3 border-t border-border-subtle px-4 py-3 active:opacity-70"
        >
          <Text textRole="body" className="min-w-0 flex-1 text-foreground">
            <T>Add time</T>
          </Text>
          <SymbolView name="plus" size={16} tintColorClassName="accent-icon" />
        </Pressable>
      ) : null}
      {fixedTimesSupport === "unsupported" && hasMultiple ? (
        <Text className="border-t border-border-subtle px-4 py-3 text-sm text-foreground-muted">
          <T>This environment supports one fixed time per task. Remove extra times to save here.</T>
        </Text>
      ) : null}
    </>
  );
}
