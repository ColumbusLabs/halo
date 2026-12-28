import { EnvironmentId, NodeId, ThreadId, TurnItemId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2TurnItem } from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as DateTime from "effect/DateTime";
import type { ReactNode } from "react";
import { expect, it } from "vite-plus/test";

import "~/index.css";
import { render } from "../../../test/render";
import { HaloSubagentStatusIcon } from "./HaloSubagentStatusIcon.halo";
import { HaloLiveAccentColorContext } from "./HaloWorkingDots.halo";
import { SubagentTooltipContent } from "./SubagentTooltipContent";
import { SubagentTurnItemLink } from "./V2LifecycleRow";

const CLAUDE = "rgb(217, 119, 87)";
const GPT = "rgb(59, 130, 246)";
const GEMINI = "rgb(52, 168, 83)";

const environmentId = EnvironmentId.make("mac");
const threadId = ThreadId.make("parent");
const startedAt = DateTime.makeUnsafe("2026-11-09T00:00:00Z");

const subagentItem = (driver: string) =>
  ({
    id: TurnItemId.make("subagent-item"),
    threadId,
    runId: null,
    nodeId: null,
    providerThreadId: null,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    ordinal: 1,
    status: "running",
    title: "Enemy AI plan",
    startedAt,
    completedAt: null,
    updatedAt: startedAt,
    type: "subagent",
    subagentId: NodeId.make("subagent"),
    origin: "app_owned",
    driver: ProviderDriverKind.make(driver),
    providerInstanceId: ProviderInstanceId.make(driver),
    childThreadId: null,
    prompt: "",
    result: null,
  }) satisfies Extract<OrchestrationV2TurnItem, { type: "subagent" }>;

/** The dots' color inside a chat whose own model is Claude. */
async function dotColorInClaudeChat(children: ReactNode) {
  await using screen = await render(
    <HaloLiveAccentColorContext value="#d97757">{children}</HaloLiveAccentColorContext>,
  );
  await expect.poll(() => screen.container.querySelector("[data-halo-dot]")).not.toBeNull();
  return getComputedStyle(screen.container.querySelector("[data-halo-dot]")!).backgroundColor;
}

it("colors a running subagent's chat row for its own model, not the chat's", async () => {
  const row = (driver: string) => (
    <SubagentTurnItemLink
      parentRef={{ environmentId, threadId }}
      item={subagentItem(driver)}
      onOpenThread={() => {}}
    />
  );
  expect(await dotColorInClaudeChat(row("codex"))).toBe(GPT);
  expect(await dotColorInClaudeChat(row("claudeAgent"))).toBe(CLAUDE);
  // A model without a color of its own must not borrow the chat's.
  expect(await dotColorInClaudeChat(row("grok"))).not.toBe(CLAUDE);
});

it("reads the model a subagent runs before its provider", async () => {
  const icon = (agent: { model: string | null; executedModel?: string }) => (
    <HaloSubagentStatusIcon
      environmentId={environmentId}
      providerInstanceId={ProviderInstanceId.make("antigravity")}
      driver={ProviderDriverKind.make("antigravity")}
      remote={undefined}
      threadId={null}
      agent={agent}
      label="Running"
    />
  );
  expect(await dotColorInClaudeChat(icon({ model: "gemini-4-neon" }))).toBe(GEMINI);
  expect(
    await dotColorInClaudeChat(icon({ model: "gemini-4-neon", executedModel: "gpt-6.3" })),
  ).toBe(GPT);
});

it("colors the subagent card's dots for its own model", async () => {
  expect(
    await dotColorInClaudeChat(
      <SubagentTooltipContent
        title="Enemy AI plan"
        model="gemini-4-neon"
        providerInstanceId={ProviderInstanceId.make("antigravity")}
        origin="app_owned"
        driver={ProviderDriverKind.make("antigravity")}
        status="running"
      />,
    ),
  ).toBe(GEMINI);
});
