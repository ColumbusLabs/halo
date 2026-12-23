import { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Cause from "effect/Cause";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import type { ComposerImageAttachment } from "~/composerDraftStore";
import { render } from "../../../test/render";
import {
  CodexCloudDialogHost,
  CodexCloudLauncher,
  openCodexCloud,
} from "./CodexCloudLauncher.halo";

const actions = vi.hoisted(() => ({
  send: vi.fn(),
  archive: vi.fn(),
  stop: vi.fn(),
  rebound: false,
  images: true,
  upload: vi.fn(),
  uploads: new Map<string, string>(),
}));
vi.mock("../../lib/attachmentUploadQueue", () => ({
  startAttachmentUpload: actions.upload,
  retryAttachmentUpload: actions.upload,
  awaitAttachmentUploads: async () => {},
  readAttachmentUpload: (id: string) => (actions.uploads.has(id) ? { status: "ready" } : undefined),
  releaseAttachmentUpload: (id: string) => actions.uploads.delete(id),
  getUploadedAttachments: ({ images }: { images: ComposerImageAttachment[] }) =>
    images.every((image) => actions.uploads.has(image.id))
      ? images.map(({ id, name, type, mimeType, sizeBytes }) => ({
          id: actions.uploads.get(id),
          name,
          type,
          mimeType,
          sizeBytes,
        }))
      : null,
}));
vi.mock("../../state/environments", () => ({
  usePrimaryEnvironmentId: () => "machine-1",
  readEnvironment: () => ({ serverConfig: { haloCodexCloudImages: actions.images } }),
  useEnvironment: () => ({ serverConfig: { haloCodexCloudImages: actions.images } }),
  useEnvironments: () => ({
    environments: [
      {
        environmentId: "machine-1",
        label: "Laptop",
        connection: { phase: "connected" },
        serverConfig: {
          haloCodexCloud: true,
          haloCodexCloudImages: actions.images,
          settings: {
            providerInstances: {
              "codex-work": { driver: "codex", enabled: true },
              "codex-disabled": { driver: "codex", enabled: true },
            },
            projectSettingsOverrides: {
              repo: { providerInstances: { "codex-disabled": { enabled: false } } },
            },
          },
        },
      },
    ],
  }),
  useEnvironmentProviders: () =>
    new Map([
      [
        "machine-1",
        [
          { driver: "codex", enabled: true, installed: true, instanceId: "codex-work" },
          { driver: "codex", enabled: true, installed: true, instanceId: "codex-disabled" },
          { driver: "claude", enabled: true, installed: true, instanceId: "claude" },
        ],
      ],
    ]),
}));
vi.mock("../../state/entities", () => ({
  useProjects: () => [
    { environmentId: "machine-1", id: "repo", title: "Project", workspaceRoot: "/private/local" },
  ],
}));
vi.mock("../../hooks/useSettings", () => ({ useClientSettings: () => "locale" }));
vi.mock("../../connection/runtime", () => ({ connectionAtomRuntime: {} }));
vi.mock("../../state/use-atom-command", () => ({
  useAtomCommand: (command: { run: unknown }) => command.run,
}));
vi.mock("@t3tools/client-runtime/state/codexCloud", async (original) => {
  const actual = await original<typeof import("@t3tools/client-runtime/state/codexCloud")>();
  const { Atom, AsyncResult } = await import("effect/reactivity");
  const allowed = Atom.make(true);
  const command = (run: unknown) => ({ permissionAtom: () => allowed, run });
  const availability = Atom.make(
    AsyncResult.success({ available: true, repository: "org/repo", binding: "binding-1" }),
  );
  const changed = Atom.make(
    AsyncResult.success({ available: true, repository: "org/other", binding: "binding-2" }),
  );
  const active = {
    id: "running",
    repository: "org/repo",
    providerInstanceId: "codex-work",
    status: "running",
    title: "Live session",
    updatedAt: "2026-12-01T00:00:00Z",
    archived: false,
    canStop: true,
    turnId: "turn-a",
    canSend: false,
    items: [],
  };
  const archived = {
    ...active,
    id: "past",
    status: "completed",
    title: "Past session",
    archived: true,
    canStop: false,
  };
  const history = Atom.make(AsyncResult.success([active, archived]));
  const live = Atom.make(AsyncResult.success(active));
  const past = Atom.make(AsyncResult.success(archived));
  const session = Atom.make(
    AsyncResult.success({
      id: "run-1",
      repository: "org/repo",
      providerInstanceId: "codex-work",
      status: "completed",
      canSend: true,
      title: "Remote task",
      items: [
        { id: "request", kind: "user", text: "Check formatting", imageNames: ["sheet.png"] },
        { id: "reply", kind: "assistant", text: "Cloud reply" },
      ],
    }),
  );
  return {
    ...actual,
    createCodexCloudEnvironmentAtoms: () => ({
      availability: () => (actions.rebound ? changed : availability),
      list: () => history,
      session: ({ input }: { input: { id: string } }) =>
        input.id === "running" ? live : input.id === "past" ? past : session,
      send: command(actions.send),
      archive: command(actions.archive),
      stop: command(actions.stop),
    }),
  };
});

it("keeps a failed cloud draft and its command ID across reopening, then follows up only on the resulting remote session", async () => {
  actions.uploads.clear();
  actions.upload.mockReset().mockImplementation(({ image, environmentId }) => {
    actions.uploads.set(image.id, `${environmentId}-upload-${actions.upload.mock.calls.length}`);
  });
  actions.send
    .mockReset()
    .mockResolvedValueOnce(AsyncResult.failure(Cause.fail({ detail: "Connection dropped" })))
    .mockResolvedValue(AsyncResult.success({ id: "run-1" }));
  const project = {
    environmentId: EnvironmentId.make("machine-1"),
    projectId: ProjectId.make("repo"),
  };
  await using screen = await render(
    <>
      <CodexCloudLauncher project={project} />
      <CodexCloudDialogHost />
    </>,
  );
  const launcher = screen.getByRole("button", { name: "Codex Cloud" });
  await launcher.click();
  const message = page.getByRole("textbox", { name: "Message Codex Cloud" });
  const send = page.getByRole("button", { name: "Send to Codex Cloud" });
  const modelInput = page.getByRole("textbox", { name: "Model" });
  await modelInput.fill("model-1");
  const saved = page.getByRole("checkbox", { name: "Use a saved Codex environment" });
  await saved.click();
  await message.fill("temporary");
  await message.clear();
  await expect.element(modelInput).toHaveValue("model-1");
  await expect.element(saved).toBeChecked();
  await saved.click();
  const png = Uint8Array.from(
    atob(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
    ),
    (char) => char.charCodeAt(0),
  );
  const image = (name: string) => new File([png], name, { type: "image/png" });
  const input = page.getByLabelText("Files to attach");
  await userEvent.upload(input, [image("sheet.png"), image("private.png")]);
  await page.getByRole("button", { name: "Remove private.png" }).click();
  await expect.element(send).toBeDisabled();
  expect(actions.upload).not.toHaveBeenCalled();
  await message.fill("Check formatting");
  await page.getByRole("checkbox", { name: "Use a saved Codex environment" }).click();
  await expect.element(send).toBeDisabled();
  await page.getByRole("textbox", { name: "Environment ID" }).fill("env-2");
  await page.getByRole("textbox", { name: "Model" }).fill("model-1");
  await send.click();
  await expect.element(page.getByRole("alert")).toHaveTextContent("Connection dropped");
  await page.getByRole("button", { name: "Close" }).click();
  actions.images = false;
  try {
    await launcher.click();
    await expect
      .element(page.getByRole("alert"))
      .toHaveTextContent("This server does not support images in Codex Cloud.");
    await expect.element(send).toBeDisabled();
    await expect
      .element(page.getByRole("button", { name: "Attach images" }))
      .not.toBeInTheDocument();
    await page.getByRole("button", { name: "Close" }).click();
  } finally {
    actions.images = true;
  }
  await launcher.click();
  await expect.element(message).toHaveValue("Check formatting");
  await expect.element(page.getByRole("img", { name: "sheet.png" })).toBeVisible();
  await send.click();
  await expect.element(page.getByText("Cloud reply")).toBeVisible();
  await expect.element(page.getByRole("log").getByText("sheet.png")).toBeVisible();
  expect(actions.upload).toHaveBeenCalledTimes(1);
  expect(actions.uploads.size).toBe(0);
  const uploaded = {
    id: "machine-1-upload-1",
    type: "image",
    name: "sheet.png",
    mimeType: "image/png",
    sizeBytes: png.length,
  };
  expect(actions.send.mock.calls[0]?.[0]).toEqual({
    environmentId: "machine-1",
    input: {
      commandId: expect.any(String),
      text: "Check formatting",
      images: [uploaded],
      target: {
        type: "new",
        projectId: "repo",
        providerInstanceId: "codex-work",
        repository: "org/repo",
        binding: "binding-1",
        environmentId: "env-2",
        model: "model-1",
      },
    },
  });
  expect(actions.send.mock.calls[1]).toEqual(actions.send.mock.calls[0]);
  await message.fill("And tests?");
  const paste = (file: File) => {
    const clipboardData = new DataTransfer();
    clipboardData.items.add(file);
    message
      .element()
      .dispatchEvent(
        new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }),
      );
  };
  paste(new File(["%PDF"], "report.pdf", { type: "application/pdf" }));
  await expect.element(page.getByText(/PNG, JPEG/)).toBeVisible();
  paste(image("test.png"));
  await expect.element(page.getByRole("button", { name: "Remove test.png" })).toBeVisible();
  actions.upload.mockImplementationOnce(() => {});
  await send.click();
  await expect
    .element(page.getByRole("alert"))
    .toHaveTextContent("Retry or remove failed uploads before sending.");
  expect(actions.send).toHaveBeenCalledTimes(2);
  await send.click();
  await expect.element(message).toHaveValue("");
  expect(actions.send.mock.calls[2]?.[0]).toEqual({
    environmentId: "machine-1",
    input: {
      commandId: expect.any(String),
      text: "And tests?",
      images: [{ ...uploaded, name: "test.png", id: "machine-1-upload-3" }],
      target: { type: "existing", id: "run-1" },
    },
  });
  await page.getByRole("button", { name: "Close" }).click();
});

it("seeds initial draft prompt and providerInstanceId and clears draft on send", async () => {
  actions.send.mockReset().mockResolvedValueOnce(AsyncResult.success({ id: "run-1" }));
  const onSent = vi.fn();
  const project = {
    environmentId: EnvironmentId.make("machine-1"),
    projectId: ProjectId.make("repo"),
  };
  await using _screen = await render(<CodexCloudDialogHost />);
  openCodexCloud(project, true, {
    initialPrompt: "Ship this from draft",
    providerInstanceId: ProviderInstanceId.make("codex-work"),
    onSent,
  });
  const message = page.getByRole("textbox", { name: "Message Codex Cloud" });
  await expect.element(message).toHaveValue("Ship this from draft");
  await page.getByRole("button", { name: "Send to Codex Cloud" }).click();
  await expect.element(page.getByText("Cloud reply")).toBeVisible();
  expect(onSent).toHaveBeenCalledTimes(1);
  expect(actions.send.mock.calls[0]?.[0]).toMatchObject({
    environmentId: "machine-1",
    input: {
      text: "Ship this from draft",
      target: {
        type: "new",
        projectId: "repo",
        providerInstanceId: "codex-work",
      },
    },
  });
  await page.getByRole("button", { name: "Close" }).click();
});

it("keeps the draft across a destination change but requires a new command for the new account", async () => {
  actions.send
    .mockReset()
    .mockResolvedValueOnce(AsyncResult.failure(Cause.fail({ detail: "Account changed" })))
    .mockResolvedValueOnce(AsyncResult.success({ id: "run-1" }));
  const project = {
    environmentId: EnvironmentId.make("machine-1"),
    projectId: ProjectId.make("repo"),
  };
  await using _screen = await render(<CodexCloudDialogHost />);
  openCodexCloud(project, true);
  const message = page.getByRole("textbox", { name: "Message Codex Cloud" });
  const model = page.getByRole("textbox", { name: "Model" });
  const send = page.getByRole("button", { name: "Send to Codex Cloud" });
  try {
    await message.fill("Keep this draft");
    await model.fill("model-2");
    await send.click();
    await expect.element(page.getByRole("alert")).toHaveTextContent("Account changed");
    actions.rebound = true;
    openCodexCloud();
    await expect.element(page.getByRole("button", { name: /Live session/ })).toBeVisible();
    openCodexCloud(project, true);
    await expect.element(page.getByText("org/other")).toBeVisible();
    await expect.element(message).toHaveValue("Keep this draft");
    await expect.element(model).toHaveValue("model-2");
    expect(actions.send).toHaveBeenCalledTimes(1);
    await send.click();
    await expect.element(page.getByText("Cloud reply")).toBeVisible();
    const [first, next] = actions.send.mock.calls.map(([request]) => request.input);
    expect(next.commandId).not.toBe(first.commandId);
    expect(next.target).toMatchObject({ repository: "org/other", binding: "binding-2" });
  } finally {
    actions.rebound = false;
    await page.getByRole("button", { name: "Close" }).click();
  }
});

it("requires explicit confirmation to interrupt the selected session and keeps archived history read-only until restored", async () => {
  actions.stop.mockReset().mockResolvedValue(AsyncResult.success({ id: "running" }));
  actions.archive.mockReset().mockResolvedValue(AsyncResult.success({ id: "past" }));
  const project = {
    environmentId: EnvironmentId.make("machine-1"),
    projectId: ProjectId.make("repo"),
  };
  await using screen = await render(
    <>
      <CodexCloudLauncher project={project} />
      <CodexCloudDialogHost />
    </>,
  );
  await screen.getByRole("button", { name: "Codex Cloud" }).click();
  const history = page.getByRole("button", { name: "History" });
  await history.click();
  await page.getByRole("button", { name: /Live session/ }).click();
  const stop = page.getByRole("button", { name: "Stop", exact: true });
  await stop.click();
  await expect
    .element(page.getByRole("alert"))
    .toHaveTextContent(
      "Stopping the CLI may leave the cloud task running. Check Codex before trying again.",
    );
  await page.getByRole("button", { name: "Cancel" }).click();
  expect(actions.stop).not.toHaveBeenCalled();
  await stop.click();
  await page.getByRole("button", { name: "Confirm stop" }).click();
  expect(actions.stop).toHaveBeenCalledExactlyOnceWith({
    environmentId: "machine-1",
    input: { id: "running", turnId: "turn-a" },
  });
  await history.click();
  await page.getByRole("button", { name: "Archived" }).click();
  await page.getByRole("button", { name: /Past session/ }).click();
  await expect
    .element(page.getByRole("textbox", { name: "Message Codex Cloud" }))
    .not.toBeInTheDocument();
  await page.getByRole("button", { name: "Unarchive" }).click();
  expect(actions.archive).toHaveBeenCalledExactlyOnceWith({
    environmentId: "machine-1",
    input: { id: "past", archived: false },
  });
  await page.getByRole("button", { name: "Close" }).click();
});

it("seeds initial draft prompt and providerInstanceId and clears draft on send", async () => {
  actions.send.mockReset().mockResolvedValueOnce(AsyncResult.success({ id: "run-1" }));
  const onSent = vi.fn();
  const project = {
    environmentId: EnvironmentId.make("machine-1"),
    projectId: ProjectId.make("repo"),
  };
  await using _screen = await render(<CodexCloudDialogHost />);
  openCodexCloud(project, true, {
    initialPrompt: "Ship this from draft",
    providerInstanceId: ProviderInstanceId.make("codex-work"),
    onSent,
  });
  const message = page.getByRole("textbox", { name: "Message Codex Cloud" });
  await expect.element(message).toHaveValue("Ship this from draft");
  await page.getByRole("button", { name: "Send to Codex Cloud" }).click();
  await expect.element(page.getByText("Cloud reply")).toBeVisible();
  expect(onSent).toHaveBeenCalledTimes(1);
  expect(actions.send.mock.calls[0]?.[0]).toMatchObject({
    environmentId: "machine-1",
    input: {
      text: "Ship this from draft",
      target: {
        type: "new",
        projectId: "repo",
        providerInstanceId: "codex-work",
      },
    },
  });
  await page.getByRole("button", { name: "Close" }).click();
});
