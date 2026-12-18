import { expect, it } from "vite-plus/test";
import { composerTraitsLabel } from "./composerTraits.halo";

function summary(tier: string, access: string) {
  return composerTraitsLabel({
    primarySelectDescriptorId: "reasoningEffort",
    ultrathinkPromptControlled: false,
    descriptors: [
      {
        id: "reasoningEffort",
        type: "select",
        label: "Reasoning",
        currentValue: "medium",
        options: [{ id: "medium", label: "Medium" }],
      },
      {
        id: "serviceTier",
        type: "select",
        label: "Speed",
        currentValue: tier,
        options: [
          { id: "default", label: "Standard" },
          { id: "priority", label: "Fast" },
        ],
      },
      {
        id: "cyberAccessProgram",
        type: "select",
        label: "Access",
        currentValue: access,
        options: [
          { id: "standard", label: "Standard" },
          { id: "extended", label: "Extended" },
        ],
      },
    ],
  });
}

it("keeps reasoning without standard speed or access in the composer", () => {
  expect(summary("default", "standard")).toBe("Medium");
  expect(summary("priority", "standard")).toBe("Medium Fast");
  expect(summary("default", "extended")).toBe("Medium · Extended");
});
