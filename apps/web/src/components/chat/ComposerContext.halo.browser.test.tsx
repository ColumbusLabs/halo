import { createMemoryHistory } from "@tanstack/react-router";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { ProjectId, WS_METHODS } from "@t3tools/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import type * as Context from "effect/Context";
import * as Stream from "effect/Stream";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { AppRoot } from "~/AppRoot";
// The draft route loads ChatView lazily; importing it here keeps its first transform out of the test's timeout.
import "~/components/ChatView";
import { DraftId, useComposerDraftStore } from "~/composerDraftStore";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { startI18n, whenLocaleReady } from "../../i18n/runtime";
import { getRouter } from "~/router";
import {
  ENVIRONMENT_ID,
  PROJECT_ID,
  answerRpc,
  installFakeEnvironment,
  threadWithHistory,
  type FakeDriver,
} from "../../../test/fakeEnvironment";
import { render } from "../../../test/render";

// The socket is the only fake layer.
vi.mock(
  "../../../../../packages/client-runtime/src/connection/driver.ts",
  async (importOriginal) => {
    const [actual, { fakeDriver }, Layer] = await Promise.all([
      importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
      import("../../../test/fakeEnvironment"),
      import("effect/Layer"),
    ]);
    return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
  },
);

vi.mock(import("~/rpc/requestLatencyState"), async (original) => ({
  ...(await original()),
  trackRpcRequestSent: () => {},
}));

startI18n();
await whenLocaleReady();

it("keeps checkout, project and branch interactive in a started chat and out of the card", async () => {
  await page.viewport(1680, 1000);
  const thread = threadWithHistory("workspace", 1);
  using _environment = installFakeEnvironment([
    thread,
    { ...threadWithHistory("child", 1), providerSubagentOf: thread.id },
  ]);
  using _status = answerRpc(WS_METHODS.subscribeVcsStatus, () =>
    Stream.concat(
      Stream.make({
        _tag: "snapshot",
        remote: null,
        local: {
          isRepo: true,
          hasPrimaryRemote: true,
          isDefaultRef: true,
          refName: "main",
          hasWorkingTreeChanges: true,
          workingTree: {
            rootPath: "/workspace/render",
            files: [{ path: "index.ts", insertions: 1, deletions: 0 }],
            insertions: 1,
            deletions: 0,
          },
        },
      }),
      Stream.never,
    ),
  );
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
    threadDetailsItems: { branch: true, changes: true },
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, { router: false });
  await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).toBeVisible();
  for (const name of ["Local checkout", "render"]) {
    await page
      .getByTestId("composer-context-strip")
      .getByRole("button", { name, exact: true })
      .click();
    await expect.element(page.getByRole("menuitem", { name: "Copy full path" })).toBeVisible();
    await userEvent.keyboard("{Escape}");
  }
  await page.getByRole("combobox", { name: /^Branch:/ }).click();
  await expect.element(page.getByPlaceholder("Search refs...")).toBeVisible();
  await userEvent.keyboard("{Escape}");
  if (!document.querySelector("[data-thread-details-card]")) {
    await page.getByRole("button", { name: "Toggle thread details panel" }).click();
  }
  await vi.waitFor(() => expect(document.querySelector("[data-halo-thread-usage]")).toBeTruthy());
  const card = document.querySelector("[data-thread-details-card]")!;
  expect(card.querySelector('[data-thread-details-block-id="environment"]')).toBeTruthy();
  expect(card.textContent).not.toContain("Local checkout");
  expect(card.textContent).not.toContain("Changes");
  await vi.waitFor(() => expect(card.textContent).toContain("Commit"));
  await vi.waitFor(() =>
    expect(card.querySelector("[data-thread-relationships-panel]")).toBeTruthy(),
  );
  expect(
    card
      .querySelector("[data-halo-thread-usage]")!
      .compareDocumentPosition(card.querySelector("[data-thread-relationships-panel]")!) &
      Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
  expect(
    document.querySelector('[data-thread-details-block-id="branch"], [data-halo-workspace-folder]'),
  ).toBeNull();
});

it("changes checkout and project from the draft composer", async () => {
  await page.viewport(1440, 900);
  const other = ProjectId.make("other");
  using _environment = installFakeEnvironment([], {
    extraProjects: [{ id: other, title: "Another project" }],
  });
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const draftId = DraftId.make("context-draft");
  useComposerDraftStore
    .getState()
    .setProjectDraftThreadId(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID), draftId);
  useComposerDraftStore.getState().setPrompt(draftId, "Keep this draft");
  const router = getRouter(createMemoryHistory({ initialEntries: [`/draft/${draftId}`] }));
  await router.load();
  await using _app = await render(<AppRoot router={router} />, { router: false });
  await page.getByRole("combobox", { name: "Workspace" }).click();
  await page.getByRole("option", { name: /New worktree/ }).click();
  await vi.waitFor(() =>
    expect(useComposerDraftStore.getState().getDraftSession(draftId)?.envMode).toBe("worktree"),
  );
  const strip = page.getByTestId("composer-context-strip");
  await strip.getByRole("combobox", { name: /^Branch:/ }).click();
  await expect.element(page.getByPlaceholder("Search refs...")).toBeVisible();
  await userEvent.keyboard("{Escape}");
  await strip.getByText("render").click();
  await page.getByRole("option", { name: /Another project/ }).click();
  await vi.waitFor(() =>
    expect(useComposerDraftStore.getState().getDraftSession(draftId)?.projectId).toBe(other),
  );
  expect(useComposerDraftStore.getState().getComposerDraft(draftId)?.prompt).toBe(
    "Keep this draft",
  );
});
