import { EnvironmentId, ProjectId, ProviderInstanceId, ThreadId } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";

import { captureCloudDraft, resolveCloudProvider } from "./cloudDraft.halo.ts";

const { readComposerDraft, readDraftAttachments, queueComposerDraft } = vi.hoisted(() => ({
  readComposerDraft: vi.fn<() => { text: string; records: readonly unknown[] }>(),
  readDraftAttachments: vi.fn<() => readonly unknown[]>(),
  queueComposerDraft: vi.fn(),
}));

vi.mock("../../state/composerAttachments.ts", () => ({ readDraftAttachments }));
vi.mock("../../state/composerDrafts.ts", () => ({ readComposerDraft }));
vi.mock("../thread/Composer.tsx", () => ({ queueComposerDraft }));

const params = {
  environmentId: EnvironmentId.make("host"),
  projectId: ProjectId.make("project"),
  draftThreadId: ThreadId.make("draft"),
};

it("keeps attachments and host context out of cloud prompts, including a pending chip", () => {
  readComposerDraft.mockReturnValue({ text: "Review this", records: [] });
  readDraftAttachments.mockReturnValue([{}]);
  expect(captureCloudDraft(params).text).toBeNull();
  readDraftAttachments.mockReturnValue([]);
  readComposerDraft.mockReturnValue({ text: "Review this", records: [{}] });
  expect(captureCloudDraft(params).text).toBeNull();
  readComposerDraft.mockReturnValue({ text: "Review [this](t3-context:doc)", records: [] });
  expect(captureCloudDraft(params).text).toBeNull();
});

it("clears only the accepted local draft and preserves edits or attachments made during a send", () => {
  const source = { text: "Review this", records: [] };
  readComposerDraft.mockReturnValue(source);
  readDraftAttachments.mockReturnValue([]);
  const draft = captureCloudDraft(params);
  expect(draft.text).toBe(source.text);
  draft.accepted?.("Changed in Cloud");
  readDraftAttachments.mockReturnValue([{}]);
  draft.accepted?.(source.text);
  readDraftAttachments.mockReturnValue([]);
  readComposerDraft.mockReturnValue({ ...source, text: "Changed locally" });
  draft.accepted?.(source.text);
  expect(queueComposerDraft).not.toHaveBeenCalled();

  const current = captureCloudDraft(params);
  current.accepted?.("Changed locally");
  expect(queueComposerDraft).toHaveBeenCalledWith(
    { environmentId: params.environmentId, threadId: params.draftThreadId },
    "",
  );
});

it("can default to a remaining Codex account only before entering a draft", () => {
  const work = { instanceId: ProviderInstanceId.make("work") };
  const home = { instanceId: ProviderInstanceId.make("personal") };
  expect(resolveCloudProvider([work, home], null, false)).toBeUndefined();
  expect(resolveCloudProvider([work], home.instanceId, false)).toBe(work);
  expect(resolveCloudProvider([work], home.instanceId, true)).toBeUndefined();
  expect(resolveCloudProvider([work], null, true)).toBeUndefined();
  expect(resolveCloudProvider([work, home], work.instanceId, true)).toBe(work);
});
