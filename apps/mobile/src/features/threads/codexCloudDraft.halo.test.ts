import { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { describe, expect, it } from "vite-plus/test";

import { codexCloudDraftParams, isGptModelSelection } from "./codexCloudDraft.halo";

describe("isGptModelSelection", () => {
  const codexId = ProviderInstanceId.make("codex");
  const cursorId = ProviderInstanceId.make("cursor");
  const claudeId = ProviderInstanceId.make("claudeAgent");
  const codexDriver = ProviderDriverKind.make("codex");
  const cursorDriver = ProviderDriverKind.make("cursor");
  const claudeDriver = ProviderDriverKind.make("claudeAgent");

  it("returns false when no model selection is active", () => {
    expect(isGptModelSelection(null, { driver: codexDriver })).toBe(false);
    expect(isGptModelSelection(undefined, null)).toBe(false);
  });

  it("matches GPT, Codex, and OpenAI reasoning models regardless of provider driver", () => {
    expect(
      isGptModelSelection({ instanceId: codexId, model: "gpt-5.4" }, { driver: codexDriver }),
    ).toBe(true);
    expect(
      isGptModelSelection({ instanceId: cursorId, model: "gpt-5.4" }, { driver: cursorDriver }),
    ).toBe(true);
    expect(
      isGptModelSelection({ instanceId: cursorId, model: "o3" }, { driver: cursorDriver }),
    ).toBe(true);
    expect(
      isGptModelSelection({ instanceId: codexId, model: "custom-model" }, { driver: codexDriver }),
    ).toBe(true);
  });

  it("returns false for Claude and Gemini models", () => {
    expect(
      isGptModelSelection(
        { instanceId: claudeId, model: "claude-sonnet-4-6" },
        { driver: claudeDriver },
      ),
    ).toBe(false);
    expect(
      isGptModelSelection(
        { instanceId: cursorId, model: "gemini-2.5-pro" },
        { driver: cursorDriver },
      ),
    ).toBe(false);
  });
});

describe("codexCloudDraftParams", () => {
  const envA = EnvironmentId.make("env-a");
  const envB = EnvironmentId.make("env-b");
  const projectId = ProjectId.make("project-1");
  const codexId = ProviderInstanceId.make("codex");
  const cursorId = ProviderInstanceId.make("cursor");
  const codexDriver = ProviderDriverKind.make("codex");
  const cursorDriver = ProviderDriverKind.make("cursor");

  it("carries project, environment, draftKey, and codex providerInstanceId for normal drafts", () => {
    expect(
      codexCloudDraftParams({
        selectedProject: { environmentId: envA, id: projectId },
        selectedEnvironmentId: envB,
        isScratchDraft: false,
        draftKey: "draft-1",
        selectedProviderStatus: { driver: codexDriver, instanceId: codexId },
      }),
    ).toEqual({
      environmentId: envA,
      projectId,
      draftKey: "draft-1",
      providerInstanceId: codexId,
    });
  });

  it("omits projectId for scratch drafts and falls back to selectedEnvironmentId", () => {
    expect(
      codexCloudDraftParams({
        selectedProject: { environmentId: envA, id: projectId },
        selectedEnvironmentId: envB,
        isScratchDraft: true,
        draftKey: "draft-2",
        selectedProviderStatus: { driver: codexDriver, instanceId: codexId },
      }),
    ).toEqual({
      environmentId: envA,
      projectId: undefined,
      draftKey: "draft-2",
      providerInstanceId: codexId,
    });

    expect(
      codexCloudDraftParams({
        selectedProject: null,
        selectedEnvironmentId: envB,
        isScratchDraft: false,
        draftKey: null,
        selectedProviderStatus: { driver: cursorDriver, instanceId: cursorId },
      }),
    ).toEqual({
      environmentId: envB,
      projectId: undefined,
      draftKey: undefined,
      providerInstanceId: null,
    });
  });
});
