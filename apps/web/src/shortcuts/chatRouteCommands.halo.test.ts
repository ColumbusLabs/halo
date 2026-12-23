import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { AnyRouter } from "@tanstack/react-router";
import { describe, expect, it, vi } from "vite-plus/test";

import * as commandPalette from "../commandPaletteBus";
import * as newThread from "../hooks/useHandleNewThread";
import * as settings from "../hooks/useSettings";
import * as storage from "../hooks/useLocalStorage";
import * as entities from "../state/entities";
import * as projectsState from "../state/projects";
import * as Atom from "effect/reactivity/Atom";
import type { Project } from "../types";
import { installChatRouteCommands } from "./chatRouteCommands";
import * as dispatcher from "./dispatcher";

function project(id: string): Project {
  return {
    id: ProjectId.make(id),
    environmentId: EnvironmentId.make("local"),
    title: id,
    workspaceRoot: `/projects/${id}`,
    repositoryIdentity: null,
    defaultModelSelection: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    scripts: [],
  };
}

describe("new thread commands", () => {
  it("opens the last-used project directly when several projects are available", () => {
    using _settings = vi.spyOn(settings, "getClientSettings").mockReturnValue({
      ...DEFAULT_CLIENT_SETTINGS,
    });
    using _projects = vi
      .spyOn(entities, "readProjects")
      .mockReturnValue([project("active"), project("idle")]);
    using _ready = vi
      .spyOn(projectsState, "defaultProjectFallbackReadyAtom")
      .mockReturnValue(Atom.make(true));
    using storedProject = vi.spyOn(storage, "getLocalStorageItem").mockReturnValue("local:active");
    using openPicker = vi.spyOn(commandPalette, "openCommandPalette").mockImplementation(() => {});
    const handleNewThread = vi.fn(async () => {});
    using _handler = vi
      .spyOn(newThread, "createNewThreadHandler")
      .mockReturnValue(handleNewThread as never);
    using register = vi.spyOn(dispatcher, "registerCommands").mockReturnValue(() => {});
    const router = { state: { matches: [] } } as unknown as AnyRouter;
    using stack = new DisposableStack();
    stack.defer(installChatRouteCommands(router));
    const commands = register.mock.calls[0]![0];
    const event = {
      preventDefault: vi.fn(),
      stopPropagation: vi.fn(),
    } as unknown as KeyboardEvent;

    storedProject.mockReturnValue("local:idle");
    commands["chat.new"]!(event);

    expect(openPicker).not.toHaveBeenCalled();
    expect(handleNewThread).toHaveBeenCalledExactlyOnceWith({
      environmentId: "local",
      projectId: "idle",
    });
  });
});

it("uses the only open folder instead of the archived folder being viewed", async () => {
  using _settings = vi
    .spyOn(settings, "getClientSettings")
    .mockReturnValue(DEFAULT_CLIENT_SETTINGS);
  using _projects = vi
    .spyOn(entities, "readProjects")
    .mockReturnValue([
      project("open"),
      { ...project("old"), archivedAt: "2026-01-02T00:00:00.000Z" },
    ]);
  const handleNewThread = vi.fn(async () => {});
  const { startHaloNewChat } = await import("./startHaloNewChat.halo");
  const { mSource } = await import("gt-react");
  await startHaloNewChat(
    {
      activeThread: {
        environmentId: EnvironmentId.make("local"),
        projectId: ProjectId.make("old"),
      },
      activeDraftThread: null,
      defaultProjectRef: null,
      handleNewThread,
    },
    mSource,
  );
  expect(handleNewThread).toHaveBeenCalledExactlyOnceWith({
    environmentId: "local",
    projectId: "open",
  });
});
