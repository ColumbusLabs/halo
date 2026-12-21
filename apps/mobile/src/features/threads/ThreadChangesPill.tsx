import { formatDiffCount } from "@t3tools/client-runtime/diff-count";
import { part, plural, useGT } from "gt-react-native";
import { Pressable } from "react-native";
import { AppText as Text } from "../../components/ui/AppText";
import type { ThreadChangeSummary } from "./thread-changes-summary";

export function ThreadChangesPill(props: {
  readonly summary: ThreadChangeSummary;
  readonly onPress: () => void;
}) {
  const gt = useGT();
  const { count, additions, deletions, kind } = props.summary;
  const files = gt`${plural({ count }, { one: part`${{ count }} file`, other: part`${{ count }} files` })}`;
  const insertions = formatDiffCount(additions);
  const removals = formatDiffCount(deletions);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={[
        gt`Review changes`,
        kind === "working-tree" ? gt`Working tree` : gt`Turn changes`,
        files,
        `+${insertions}`,
        `−${removals}`,
      ].join(", ")}
      className="h-11 max-w-full flex-row items-center justify-center gap-1.5 px-3.5 active:opacity-70"
      onPress={props.onPress}
    >
      <Text className="shrink font-t3-medium text-xs text-foreground" numberOfLines={1}>
        {files}
      </Text>
      <Text
        className="font-t3-medium text-xs tabular-nums text-adaptive-emerald-700-300"
        numberOfLines={1}
      >
        +{insertions}
      </Text>
      <Text
        className="font-t3-medium text-xs tabular-nums text-adaptive-rose-700-300"
        numberOfLines={1}
      >
        −{removals}
      </Text>
    </Pressable>
  );
}
