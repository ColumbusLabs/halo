// Upstream tests that check behavior Halo changes on purpose. Each keeps its upstream text so the
// daily sync merges cleanly; Halo's version runs from the *.halo.test.* file next to it.
export const haloSkippedUpstreamTests = [
  "app.config.test.ts",
  "src/features/connection/ConnectionsNewRouteScreen.test.tsx",
  "src/features/home/useThreadListActions.test.ts",
  "src/features/pull-requests/pullRequestAgentTasks.test.ts",
  "src/features/settings/SettingsServerControlsRouteScreen.test.tsx",
  "src/features/threads/new-task-flow-provider.test.tsx",
  "src/features/threads/pending-thread-feed.test.ts",
  "src/features/threads/threadList.test.ts",
  "src/lib/composerChipPresentation.test.ts",
  "src/lib/filePreview.test.ts",
  "src/lib/layout.test.ts",
  "src/lib/markdownDocument.test.ts",
  "src/lib/markdownInlineFileLinks.test.ts",
  "src/lib/mobileTheme.test.ts",
  "src/state/threadOutboxDelivery.test.ts",
  "src/state/use-composer-drafts.test.ts",
  "src/widgets/SubscriptionUsageCoordinator.test.tsx",
];

export const haloReactTests = [
  "src/native/PacedEnrichedMarkdown.halo.test.tsx",
  "src/features/cloud/useCodexCloud.halo.test.tsx",
  "src/features/connection/ConnectionsNewRouteScreen.halo.test.tsx",
  "src/features/layout/workspace/HaloPhoneTabBar.halo.test.tsx",
  "src/features/settings/HaloProviderUpdatesSection.halo.test.tsx",
  "src/features/settings/SettingsServerControlsRouteScreen.halo.test.tsx",
  "src/features/threads/ComposerAttachmentPopover.test.tsx",
  "src/features/threads/DraftKeyboardDismissSurface.test.tsx",
  "src/features/threads/ModelPresetRail.test.tsx",
  "src/features/threads/ThreadDetailScreen.halo.test.tsx",
  "src/features/threads/environmentModelPresets.halo.test.ts",
  "src/features/threads/haloChatListOnScreen.halo.test.tsx",
  "src/features/threads/ThreadHeaderTitle.test.tsx",
  "src/features/threads/ThreadHeaderUsageRing.test.tsx",
  "src/features/threads/liveCheckoutStatus.halo.test.tsx",
  "src/features/threads/new-task-flow-provider.halo.test.tsx",
  "src/features/threads/use-interrupted-composer-focus.test.tsx",
  "src/features/voice-input/useVoiceInputController.halo.test.tsx",
  "src/lib/filePreview.halo.test.ts",
  "src/widgets/SubscriptionUsageCoordinator.halo.test.tsx",
];

// The same, for single cases of a file whose other cases still hold in Halo. A setup file skips
// them, because `vp run check:changed` replaces any configured name pattern with its own `-t`.
export const haloSkippedUpstreamCases = [
  // Halo's new-chat screen lists every saved Mac, so it has no repository-filtered host list to
  // cache; haloReactCompilerCoverage.halo.test.ts checks the model options.
  "caches the new-task model options and host environments",
];
