import {
  createFixedTimeDraftRow,
  MAX_FIXED_TIMES_OF_DAY,
  removeFixedTimeRow,
  updateFixedTimeRow,
  type FixedTimeDraftRow,
  type FixedTimesSupportState,
} from "@t3tools/contracts/fixedTimes.halo";
import { T, useGT } from "gt-react";
import { PlusIcon, Trash2Icon } from "lucide-react";

import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Label } from "../ui/label";

export function HaloFixedTimesControls({
  timeOfDay,
  extraTimesOfDay,
  runAtZone,
  fixedTimesSupport,
  disabled,
  onChange,
}: {
  readonly timeOfDay: string;
  readonly extraTimesOfDay: ReadonlyArray<FixedTimeDraftRow>;
  readonly runAtZone: string | undefined;
  readonly fixedTimesSupport: FixedTimesSupportState;
  readonly disabled: boolean;
  readonly onChange: (next: {
    readonly timeOfDay: string;
    readonly extraTimesOfDay: ReadonlyArray<FixedTimeDraftRow>;
  }) => void;
}) {
  const gt = useGT();
  const hasMultiple = extraTimesOfDay.length > 0;
  const totalTimes = 1 + extraTimesOfDay.length;
  const canAddTime = fixedTimesSupport === "supported" && totalTimes < MAX_FIXED_TIMES_OF_DAY;
  const zoneId = runAtZone === undefined ? undefined : "scheduled-task-time-zone";
  const addTime = () => {
    if (!canAddTime || disabled) return;
    onChange({
      timeOfDay,
      extraTimesOfDay: [...extraTimesOfDay, createFixedTimeDraftRow("")],
    });
  };

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <Label htmlFor="scheduled-task-time">
          <T>Run at</T>
        </Label>
        <Input
          type="time"
          id="scheduled-task-time"
          aria-describedby={zoneId}
          nativeInput
          disabled={disabled}
          className="w-32"
          value={timeOfDay}
          onChange={(event) =>
            onChange(updateFixedTimeRow(timeOfDay, extraTimesOfDay, 0, event.target.value))
          }
        />
        {hasMultiple ? (
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            disabled={disabled}
            aria-label={gt`Remove time ${{ number: 1 }}`}
            onClick={() => onChange(removeFixedTimeRow(timeOfDay, extraTimesOfDay, 0))}
          >
            <Trash2Icon />
          </Button>
        ) : null}
        {runAtZone === undefined ? null : (
          <span id="scheduled-task-time-zone" className="text-xs text-muted-foreground">
            {runAtZone}
          </span>
        )}
        {canAddTime && !hasMultiple ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="shrink-0"
            disabled={disabled}
            onClick={addTime}
          >
            <PlusIcon />
            <T>Add time</T>
          </Button>
        ) : null}
      </div>

      {extraTimesOfDay.map((row, index) => (
        <div key={row.id} className="flex flex-wrap items-center gap-2">
          <Input
            type="time"
            aria-label={gt`Run time ${{ number: index + 2 }}`}
            aria-describedby={zoneId}
            nativeInput
            disabled={disabled}
            className="w-32"
            value={row.value}
            onChange={(event) =>
              onChange(
                updateFixedTimeRow(timeOfDay, extraTimesOfDay, index + 1, event.target.value),
              )
            }
          />
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            disabled={disabled}
            aria-label={gt`Remove time ${{ number: index + 2 }}`}
            onClick={() => onChange(removeFixedTimeRow(timeOfDay, extraTimesOfDay, index + 1))}
          >
            <Trash2Icon />
          </Button>
        </div>
      ))}

      {canAddTime && hasMultiple ? (
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="shrink-0"
          disabled={disabled}
          onClick={addTime}
        >
          <PlusIcon />
          <T>Add time</T>
        </Button>
      ) : null}

      {fixedTimesSupport === "unsupported" && hasMultiple ? (
        <p className="text-xs text-muted-foreground" role="status">
          <T>This environment supports one fixed time per task. Remove extra times to save here.</T>
        </p>
      ) : null}
    </div>
  );
}
