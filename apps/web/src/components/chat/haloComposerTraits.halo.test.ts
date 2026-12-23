import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ProviderOptionDescriptor } from "@t3tools/contracts/model";
import { createModelSelection } from "@t3tools/shared/model";
import { describe, expect, it } from "vite-plus/test";

import { buildHaloTraitsTriggerDisplay, composerTraitsLabel } from "./haloComposerTraits.halo";

const codex = ProviderInstanceId.make("codex");

const effort: ProviderOptionDescriptor = {
  type: "select",
  id: "reasoningEffort",
  label: "Reasoning",
  role: "reasoning",
  currentValue: "high",
  options: [
    { id: "low", label: "Low" },
    { id: "high", label: "High", isDefault: true },
  ],
};

const fastModeOff: ProviderOptionDescriptor = {
  type: "boolean",
  id: "fastMode",
  label: "Fast Mode",
  currentValue: false,
};

const fastModeOn: ProviderOptionDescriptor = {
  ...fastModeOff,
  currentValue: true,
};

const serviceTier = (currentValue: string): ProviderOptionDescriptor => ({
  type: "select",
  id: "serviceTier",
  label: "Speed",
  currentValue,
  options: [
    { id: "default", label: "Normal", isDefault: true },
    { id: "standard", label: "Standard" },
    { id: "fast", label: "Fast" },
  ],
});

const cyberAccessProgram = (currentValue: string): ProviderOptionDescriptor => ({
  type: "select",
  id: "cyberAccessProgram",
  label: "Cyber Access",
  currentValue,
  options: [
    { id: "standard", label: "Standard", isDefault: true },
    { id: "trusted", label: "Trusted" },
  ],
});

describe("buildHaloTraitsTriggerDisplay", () => {
  it("strips standard/default fastMode, serviceTier, and cyberAccessProgram from labels", () => {
    expect(
      composerTraitsLabel({
        descriptors: [fastModeOff],
        primarySelectDescriptorId: null,
        ultrathinkPromptControlled: false,
      }),
    ).toBe("");

    expect(
      composerTraitsLabel({
        descriptors: [effort, fastModeOff, serviceTier("standard"), cyberAccessProgram("standard")],
        primarySelectDescriptorId: effort.id,
        ultrathinkPromptControlled: false,
      }),
    ).toBe("High");

    expect(
      composerTraitsLabel({
        descriptors: [serviceTier("default"), cyberAccessProgram("standard")],
        primarySelectDescriptorId: null,
        ultrathinkPromptControlled: false,
      }),
    ).toBe("");
  });

  it("keeps non-default fastMode, serviceTier, and cyberAccessProgram", () => {
    const fast = buildHaloTraitsTriggerDisplay({
      descriptors: [effort, fastModeOn],
      primarySelectDescriptorId: effort.id,
      ultrathinkPromptControlled: false,
    });
    expect(fast.speedIcon).toBe("fast");
    expect(fast.label).toBe("High Fast");

    const tier = buildHaloTraitsTriggerDisplay({
      descriptors: [effort, serviceTier("fast"), cyberAccessProgram("trusted")],
      primarySelectDescriptorId: effort.id,
      ultrathinkPromptControlled: false,
      modelSelection: createModelSelection(codex, "gpt-5", [
        { id: "reasoningEffort", value: "high" },
        { id: "serviceTier", value: "fast" },
        { id: "cyberAccessProgram", value: "trusted" },
      ]),
    });
    expect(tier.speedIcon).toBe("fast");
    expect(tier.label).toBe("High Fast · Trusted");
  });
});
