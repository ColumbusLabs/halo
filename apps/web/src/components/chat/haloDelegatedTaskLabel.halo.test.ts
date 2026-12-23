import { NodeId, ThreadId, TurnItemId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import type { OrchestrationV2TurnItem } from "@t3tools/contracts/orchestrationV2";
import type { ServerProvider } from "@t3tools/contracts/server";
import { mSource } from "gt-react";
import { describe, expect, it } from "vite-plus/test";

import { haloDelegatedTaskId, haloDelegatedTaskLabel } from "./haloDelegatedTaskLabel.halo";

const notification = (summary: string, taskIds: ReadonlyArray<string> = ["task-1"]) =>
  ({
    id: TurnItemId.make("notification-1"),
    type: "notification",
    threadId: ThreadId.make("thread-1"),
    outcome: "completed",
    summary,
    source: { kind: "delegated_task", taskIds: taskIds.map((id) => NodeId.make(id)) },
  }) as unknown as OrchestrationV2TurnItem;

const task = { driver: ProviderDriverKind.make("claudeAgent"), model: "claude-opus-5-5" };

const provider = {
  driver: ProviderDriverKind.make("claudeAgent"),
  models: [{ slug: "claude-opus-5-5", name: "Claude Opus 5.5" }],
} as unknown as ServerProvider;

const label = (summary: string, input = task, catalog: typeof provider | null = provider) =>
  haloDelegatedTaskLabel(notification(summary), input as never, catalog ?? undefined, mSource);

describe("Halo delegated task labels", () => {
  it.each([
    ['Delegated task "Review" finished', "Opus 5.5 task finished · Review", "finished"],
    ['Delegated task "Review" failed', "Opus 5.5 task failed · Review", "failed"],
    ['Delegated task "Review" stopped', "Opus 5.5 task stopped · Review", "stopped"],
    ["Delegated task finished", "Opus 5.5 task finished", "finished"],
  ])("leads %j with the model and outcome", (summary, expected, outcome) => {
    expect(label(summary)).toEqual({ label: expected, outcome });
  });

  it("names the provider when the task's model is not reported", () => {
    expect(label("Delegated task finished", { ...task, model: null } as never)?.label).toBe(
      "Claude task finished",
    );
  });

  it("names the model the provider reported running over the one asked for", () => {
    const catalog = {
      ...provider,
      models: [...provider.models, { slug: "claude-sonnet-5-5", name: "Claude Sonnet 5.5" }],
    } as unknown as ServerProvider;
    const ran = { ...task, executedModel: "claude-sonnet-5-5" };
    expect(label("Delegated task finished", ran as never, catalog)?.label).toBe(
      "Sonnet 5.5 task finished",
    );
  });

  it("keeps the upstream label for anything that is not one task's outcome", () => {
    expect(label('Delegated task "Review" has a question')).toBeNull();
    expect(haloDelegatedTaskId(notification("2 delegated tasks finished", ["a", "b"]))).toBeNull();
    expect(haloDelegatedTaskId(undefined)).toBeNull();
  });

  it("keeps the upstream label when a remote task's provider is unknown", () => {
    const remote = { ...task, remoteChild: { environmentId: "linked" } };
    expect(label("Delegated task finished", remote as never, null)).toBeNull();
  });
});
