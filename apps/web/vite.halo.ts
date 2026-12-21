// Upstream tests that check behavior Halo changes on purpose. Each keeps its upstream text so the
// daily sync merges cleanly; Halo's version runs from the *.halo.test.* file next to it.
export const haloSkippedUpstreamTests = [
  // Halo folds only the tool work between replies; see components/chat/haloTurnFolds.halo.ts.
  "src/components/chat/MessagesTimeline.logic.test.ts",
  // Halo titles notifications with the chat; see components/threadNotificationText.halo.ts.
  "src/components/ThreadNotificationCoordinator.badge.browser.test.ts",
  // Halo's sidebar lists chats as its mobile app does (Sidebar.halo.browser.test.tsx).
  "src/components/Sidebar.browser.test.tsx",
  // It steps through chats in a project folder, which starts closed in Halo
  // (Sidebar.shortcuts.halo.browser.test.tsx).
  "src/components/Sidebar.shortcuts.browser.test.tsx",
  // The composer's model chip opens Halo's preset rail; the picker sits behind "All models…".
  "src/components/ChatView.handoffCompaction.browser.test.tsx",
  "src/components/ChatView.modelPick.browser.test.tsx",
  // Also covers Halo's sidebar rows (ChatView.halo.browser.test.tsx).
  "src/components/ChatView.browser.test.tsx",
  // Halo centers chat symmetrically between the sidebar and an inline details card
  // (haloCanvasLayout.halo.test.ts).
  "src/components/chat/chatCanvasLayout.test.ts",
  // Halo keeps the chat's settled layout through panel transitions (canvasStore.halo.test.ts).
  "src/components/chat/canvasStore.test.ts",
  // Halo opens Usage from the thread details header instead of the sidebar footer
  // (SidebarNavigationSettings.halo.browser.test.tsx).
  "src/components/settings/SidebarNavigationSettings.browser.test.tsx",
];

// The same, for single cases of a file whose other cases still hold in Halo.
const haloSkippedUpstreamCases = [
  // Halo opens the last project directly and offers the folder selector inside the draft.
  "normal sidebar, 2 projects, chat.new: picker=true",
  // Halo's approval card shows every choice as a button instead of a menu
  // (HaloPendingApprovalCard.halo.browser.test.tsx).
  "keeps concurrent approvals actionable outside collapsed work and restores settled rows",
];
export const haloTestNamePattern = new RegExp(`^(?!.*(?:${haloSkippedUpstreamCases.join("|")}))`);
