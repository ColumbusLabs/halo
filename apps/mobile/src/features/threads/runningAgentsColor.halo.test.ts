import type { ThreadSubagentOverviewRow } from "@t3tools/client-runtime/state/thread-subagents";
import { describe, expect, it } from "vite-plus/test";

import { runningAgentsColor } from "./runningAgentsColor.halo";

const CLAUDE = "#d97757";
const GPT = "#3b82f6";

function row(input: {
  readonly model?: string | null;
  readonly executedModel?: string;
  readonly childModel?: string;
  readonly instance?: string;
  readonly status?: string;
  readonly workflowActive?: boolean;
}) {
  return {
    status: input.status ?? "running",
    subtreeActive: input.workflowActive ?? false,
    workflowGroup: input.workflowActive === undefined ? null : {},
    subagent: {
      model: input.model ?? null,
      executedModel: input.executedModel,
      providerInstanceId: input.instance ?? "unknown",
    },
    childShell:
      input.childModel === undefined ? null : { modelSelection: { model: input.childModel } },
  } as unknown as ThreadSubagentOverviewRow;
}

const providers: Record<string, { driver: string }> = { claude: { driver: "claudeAgent" } };
const color = (...rows: ReadonlyArray<ThreadSubagentOverviewRow>) =>
  runningAgentsColor(rows, ({ providerInstanceId }) => providers[providerInstanceId]);

describe("runningAgentsColor", () => {
  it("uses the running agents' model, ignoring finished ones", () => {
    expect(
      color(row({ model: "claude-opus-5-6" }), row({ model: "gpt-5.4", status: "completed" })),
    ).toBe(CLAUDE);
  });

  it("finds Claude when the agent never named its model", () => {
    expect(color(row({ instance: "claude" }))).toBe(CLAUDE);
    expect(color(row({ childModel: "claude-sonnet-5-6" }))).toBe(CLAUDE);
  });

  it("prefers the model that ran over the one asked for", () => {
    expect(color(row({ model: "claude-opus-5-6", executedModel: "gpt-5.4" }))).toBe(GPT);
  });

  it("counts a workflow that is only active through its members", () => {
    expect(color(row({ instance: "claude", status: "completed", workflowActive: true }))).toBe(
      CLAUDE,
    );
  });

  it("leaves mixed or unknown agents to the chat's own color", () => {
    expect(color(row({ model: "claude-opus-5-6" }), row({ model: "gpt-5.4" }))).toBeUndefined();
    expect(color(row({ model: "mystery" }))).toBeUndefined();
    expect(color()).toBeUndefined();
  });
});
