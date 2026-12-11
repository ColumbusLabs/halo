import { FilmIcon } from "lucide-react";
import { part, plural, useGT } from "gt-react";

/** The collapsed phone composer has no strip, so a staged video shows here instead of vanishing. */
export function HaloCollapsedVideoBadge(props: {
  readonly count: number;
  readonly onExpand: () => void;
}) {
  const gt = useGT();
  if (props.count === 0) return null;
  const { count } = props;
  return (
    <button
      type="button"
      data-halo-collapsed-videos="true"
      className="flex h-7 shrink-0 items-center gap-1 rounded-md border border-border/70 bg-muted/60 px-1.5 text-xs text-muted-foreground tabular-nums"
      onPointerDown={(event) => event.preventDefault()}
      onClick={props.onExpand}
      aria-label={gt`${plural({ count }, { one: "1 video attached", other: part`${{ count }} videos attached` })}`}
    >
      <FilmIcon aria-hidden className="size-3.5" />
      {count > 1 ? count : null}
    </button>
  );
}
