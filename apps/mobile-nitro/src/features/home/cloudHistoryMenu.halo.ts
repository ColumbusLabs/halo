import { useAtomValue } from "@effect/atom-react";
import { msg } from "gt-i18n";
import { useMessages } from "../../i18n/messages.ts";
import { openTabDetail } from "../../navigation/rootNavigation.ts";
import { settingsTargetsAtom } from "../settings/EnvironmentPicker.tsx";

export function useCloudHistoryMenu() {
  const m = useMessages();
  const hosts = useAtomValue(settingsTargetsAtom).filter(
    (host) => host.serverConfig.haloCodexCloud,
  );
  const title = m(msg("Codex Cloud"));
  const items = hosts.map(({ environmentId, label }) => ({
    id: `codex-cloud-${environmentId}`,
    title: label,
    subtitle: m(msg("Cloud history")),
    icon: "cloud",
    onPress: () => openTabDetail("Chats", "CodexCloud", { environmentId, projectId: null }),
  }));
  const only = items[0];
  if (!only) return {};
  if (items.length === 1) {
    return {
      actions: { items: [{ id: only.id, title, systemImage: "cloud" }], onSelect: only.onPress },
    };
  }
  return { menus: [{ id: "codex-cloud", title, icon: "cloud", items }] };
}
