import { describe, expect, it } from "vite-plus/test";

import { haloCompactSubagentLabels } from "./subagentCompactMetadata.halo";

describe("haloCompactSubagentLabels", () => {
  it("shows the model and effort without the provider's name", () => {
    expect(
      haloCompactSubagentLabels({
        modelSlug: "gpt-5",
        modelLabel: "GPT-5",
        effort: "High",
        hasProvider: true,
      }),
    ).toEqual({ labels: ["GPT-5", "High"], showName: false });
  });

  it("falls back to the provider's name when no model is known", () => {
    expect(
      haloCompactSubagentLabels({
        modelSlug: null,
        modelLabel: "Default model",
        effort: null,
        hasProvider: true,
      }),
    ).toEqual({ labels: [], showName: true });
    expect(
      haloCompactSubagentLabels({
        modelSlug: null,
        modelLabel: "Default model",
        effort: null,
        hasProvider: false,
      }),
    ).toEqual({ labels: ["Default model"], showName: false });
  });
});
