import { createMemoryHistory } from "@tanstack/react-router";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import type * as Context from "effect/Context";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { AppRoot } from "~/AppRoot";
// The route loads ChatView lazily; importing it here keeps its first transform out of the timeout.
import "~/components/ChatView";
import { useComposerDraftStore } from "~/composerDraftStore";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { collectInlineContextIds } from "~/lib/composerContextReferences";
import { getRouter } from "~/router";
import {
  ENVIRONMENT_ID,
  installFakeEnvironment,
  threadWithHistory,
  type FakeDriver,
} from "../../test/fakeEnvironment";
import { render } from "../../test/render";

// A 1x1 PNG: pictures go through image intake, which decodes them.
const PNG_BYTES = Uint8Array.from(
  atob(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  ),
  (char) => char.charCodeAt(0),
);

// The socket is the only fake layer of the app.
vi.mock("../../../../packages/client-runtime/src/connection/driver.ts", async (importOriginal) => {
  const [actual, { fakeDriver }, Layer] = await Promise.all([
    importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
    import("../../test/fakeEnvironment"),
    import("effect/Layer"),
  ]);
  return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
});
vi.mock(import("~/rpc/requestLatencyState"), async (original) => ({
  ...(await original()),
  trackRpcRequestSent: () => {},
}));

it("keeps pictures and videos in the strip and links only documents from the prompt", async () => {
  await page.viewport(1200, 900);
  const thread = threadWithHistory("thread-halo-media", 1);
  using _environment = installFakeEnvironment([thread], { acceptCommands: true });
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, { router: false });
  await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).toBeVisible();

  const draft = () =>
    useComposerDraftStore.getState().getComposerDraft(scopeThreadRef(ENVIRONMENT_ID, thread.id));
  const editor = page.getByTestId("composer-editor");
  await userEvent.click(editor);
  await userEvent.keyboard("Look at this");
  await vi.waitFor(() => expect(draft()?.prompt).toBe("Look at this"));

  const attachButton = page.getByRole("button", { name: "Attach files", exact: true });
  await expect.element(attachButton).toBeVisible();
  expect(attachButton.element().querySelector(".lucide-plus")).not.toBeNull();
  const input = document.querySelector<HTMLInputElement>('input[type="file"]')!;

  await userEvent.upload(input, new File([PNG_BYTES], "shot.png", { type: "image/png" }));
  await expect.element(page.getByRole("button", { name: "Preview shot.png" })).toBeVisible();
  await userEvent.upload(
    input,
    new File([new Uint8Array([1, 2, 3])], "clip.mp4", { type: "video/mp4" }),
  );
  await vi.waitFor(() => expect(draft()?.files.map((file) => file.name)).toEqual(["clip.mp4"]));
  expect(draft()?.prompt).toBe("Look at this");
  await expect.element(page.getByRole("button", { name: "Play clip.mp4" })).toBeVisible();

  // Typing reconciles the draft against its chips; the unchipped video has to survive that.
  await userEvent.click(editor);
  await userEvent.keyboard("{End} please");
  await vi.waitFor(() => expect(draft()?.prompt).toBe("Look at this please"));
  expect(draft()?.images.map((image) => image.name)).toEqual(["shot.png"]);
  expect(draft()?.files.map((file) => file.name)).toEqual(["clip.mp4"]);

  await userEvent.upload(input, new File(["%PDF-1.4"], "report.pdf", { type: "application/pdf" }));
  await vi.waitFor(() => expect(collectInlineContextIds(draft()?.prompt ?? "")).toHaveLength(1));
  const report = draft()!.files.find((file) => file.name === "report.pdf")!;
  expect(draft()?.prompt).toContain(`report.pdf](t3-context://v1/file/`);
  expect(collectInlineContextIds(draft()!.prompt)[0]).toContain(report.id);
});
