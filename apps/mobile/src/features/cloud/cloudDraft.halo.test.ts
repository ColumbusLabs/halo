import { cloudDestination } from "@t3tools/client-runtime/state/codexCloud";
import { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { describe, expect, it } from "vite-plus/test";
import { cloudDraftText, cloudHost, cloudProvider } from "./cloudDraft.halo";

describe("Codex Cloud draft handoff", () => {
  it("selects a host on initial hydration but never substitutes one for a removed host", () => {
    const primary = EnvironmentId.make("primary");
    const other = EnvironmentId.make("other");
    const hosts = [{ environmentId: other, connectionState: "connected" }];
    expect(cloudHost([], undefined)).toBeNull();
    expect(cloudHost(hosts, undefined)).toBe(other);
    expect(cloudHost(hosts, primary)).toBeNull();
    expect(
      cloudHost([...hosts, { environmentId: primary, connectionState: "offline" }], primary),
    ).toBe(primary);
  });

  it("only replaces an unavailable Codex account when the composer is empty", () => {
    const disabled = ProviderInstanceId.make("work");
    const personal = ProviderInstanceId.make("personal");
    const enabled = [{ instanceId: personal }];
    expect(cloudProvider(enabled, disabled, "")).toBe(personal);
    expect(cloudProvider(enabled, disabled, "", true)).toBeUndefined();
    expect(cloudProvider(enabled, disabled, "Private draft")).toBeUndefined();
    expect(cloudProvider(enabled, personal, "Private draft")).toBe(personal);
  });

  it("never copies unresolved local context or attachments to a cloud prompt", () => {
    const plain = { text: "Keep this draft", attachments: [] };
    expect(cloudDraftText(plain)).toBe(plain.text);
    expect(cloudDraftText({ ...plain, text: "[spec](t3-context:file/note)" })).toBeNull();
    expect(
      cloudDraftText({
        ...plain,
        attachments: [
          {
            id: "local",
            name: "note",
            mimeType: "text/plain",
            fileUri: "file:///note",
            sizeBytes: 1,
            type: "file",
          },
        ],
      }),
    ).toBeNull();
  });

  it("cannot fall back to the GitHub origin when the saved destination is incomplete", () => {
    const input = {
      projectId: ProjectId.make("project"),
      providerInstanceId: ProviderInstanceId.make("codex"),
      availability: { available: true, repository: "owner/repo", binding: "binding" },
      savedEnvironment: "   ",
      model: "",
    };
    expect(cloudDestination(input)).toBeNull();
    expect(cloudDestination({ ...input, savedEnvironment: " env-1 " })).toEqual({
      type: "new",
      projectId: input.projectId,
      providerInstanceId: input.providerInstanceId,
      repository: "owner/repo",
      binding: "binding",
      environmentId: "env-1",
    });
    expect(cloudDestination({ ...input, savedEnvironment: null, availability: null })).toBeNull();
  });
});
