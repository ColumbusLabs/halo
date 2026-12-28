import { useCompactWorkspaceTabs } from "../layout/workspace/useSystemWorkspaceTabBar";
import { useWorkspaceTabControls } from "../layout/workspace/WorkspaceTabsContext";

/**
 * Where the bottom notice sits on iPhone, above the chat bar; null where Halo's tab bar isn't
 * shown. Upstream's hinge position ignores that bar and would put the notice behind it.
 */
export function useHaloPhoneNoticePosition() {
  const compactTabs = useCompactWorkspaceTabs();
  const bottomClearance = useWorkspaceTabControls()?.bottomClearance ?? 0;
  return compactTabs ? { bottom: bottomClearance + 8, left: 20, right: 20 } : null;
}
