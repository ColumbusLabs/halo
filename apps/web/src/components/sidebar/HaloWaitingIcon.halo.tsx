import { CircleDashedIcon } from "lucide-react";

/** Mobile's `circle.dashed.inset.filled`: a chat waiting on its agents, in its lead model's color. */
export function HaloWaitingIcon({
  className,
  color,
}: {
  readonly className: string;
  readonly color?: string | undefined;
}) {
  return (
    <CircleDashedIcon
      aria-hidden
      data-halo-waiting-icon
      className={className}
      style={color === undefined ? undefined : { color }}
    >
      <circle cx="12" cy="12" r="5" fill="currentColor" stroke="none" />
    </CircleDashedIcon>
  );
}
