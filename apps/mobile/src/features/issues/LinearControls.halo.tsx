import { useGT } from "gt-react-native";
import { useMemo } from "react";
import { ListFilterMenu } from "../layout/workspace/ListFilterMenu";
import { LinearFailure, type LinearChoice } from "./linearApi.halo";

export function useLinearError() {
  const gt = useGT();
  return (error: unknown) => {
    switch (error instanceof LinearFailure ? error.reason : null) {
      case "access":
        return gt`Check your Linear API key, team access, and permissions.`;
      case "rate":
        return gt`Linear’s rate limit was reached. Try again later.`;
      case "storage":
        return gt`Couldn’t save the key on this iPhone.`;
      case "conflict":
        return gt`This issue changed in Linear. Copy your edits and reopen it before saving.`;
      default:
        return gt`Linear couldn’t confirm the request. Refresh before trying again.`;
    }
  };
}

export function usePriorities() {
  const gt = useGT();
  const none = gt`No priority`;
  const urgent = gt`Urgent`;
  const high = gt`High`;
  const medium = gt`Medium`;
  const low = gt`Low`;
  return useMemo(
    () => [
      { id: "0", name: none },
      { id: "1", name: urgent },
      { id: "2", name: high },
      { id: "3", name: medium },
      { id: "4", name: low },
    ],
    [none, urgent, high, medium, low],
  );
}

export function LinearMenu({
  title,
  value,
  choices,
  empty,
  loading,
  onChange,
}: {
  title: string;
  value: string;
  choices: readonly LinearChoice[];
  empty?: string;
  loading?: boolean;
  onChange: (value: string) => void;
}) {
  const gt = useGT();
  const selected = choices.find((item) => item.id === value);
  const label = selected?.name ?? title;
  return (
    <ListFilterMenu
      label={label}
      accessibilityLabel={title === label ? title : [title, label].join(", ")}
      active={Boolean(value)}
      actions={[
        ...(empty ? [{ id: "clear", title: empty }] : []),
        ...choices.map((item) => ({
          id: item.id,
          title: item.name,
          state: item.id === value ? ("on" as const) : ("off" as const),
        })),
        ...(loading
          ? [{ id: "loading", title: gt`Loading…`, attributes: { disabled: true } }]
          : []),
      ]}
      onSelect={(id) => onChange(id === "clear" ? "" : id)}
    />
  );
}
