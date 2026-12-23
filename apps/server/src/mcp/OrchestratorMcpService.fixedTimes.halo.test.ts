import { expect, it } from "@effect/vitest";
import { CommandId, EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { OrchestratorMcpSaveScheduledTaskInput } from "@t3tools/contracts/orchestratorMcp";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

import * as McpToolkitSupport from "../../testkit/McpToolkitSupport.ts";
import { descriptorOf } from "../peer/PeerLinks.testkit.ts";
import * as ProjectService from "../project/ProjectService.ts";
import type { McpInvocationScope } from "./McpInvocationContext.ts";
import * as Mcp from "./OrchestratorMcpService.ts";

const environment = descriptorOf("fixed-times-mcp-test", "Fixed times MCP test");

const layerCore = McpToolkitSupport.makeMcpTestBaseLayer({
  prefix: "t3-mcp-fixed-times-test-",
  name: "mcp-fixed-times-test",
  environmentDescriptor: environment,
});

const client: McpInvocationScope = {
  environmentId: EnvironmentId.make("fixed-times-mcp-test"),
  requestNamespace: "client",
  thread: undefined,
  client: { sessionId: "client", label: "Test", access: "full-access" },
  capabilities: new Set(["orchestration"]),
  issuedAt: 1,
};

const decodeSaveInput = Schema.decodeUnknownSync(OrchestratorMcpSaveScheduledTaskInput);

it.effect("creates, lists, and partially edits fixed_times tasks without losing schedules", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const projects = yield* ProjectService.ProjectService;
    const mcp = yield* Mcp.OrchestratorMcpService;
    const workspaceRoot = yield* fs.makeTempDirectoryScoped({ prefix: "t3-fixed-times-proj-" });
    const projectId = ProjectId.make("project-fixed-times");
    yield* projects.create({
      commandId: CommandId.make("command:create-fixed-times-project"),
      projectId,
      title: "Fixed Times Project",
      workspaceRoot,
      defaultModelSelection: {
        instanceId: ProviderInstanceId.make("codex"),
        model: "gpt-5.4",
      },
    });

    // Create with object form (unordered/unpadded) and verify normalization.
    const created = yield* mcp.scheduleTask(client, {
      projectId,
      title: "Twice daily brief",
      prompt: "Summarize updates",
      schedule: { type: "fixed_times", timesOfDay: ["14:37", "7:37", "14:37"] },
    });
    expect(created.schedule).toEqual({
      type: "fixed_times",
      timesOfDay: ["07:37", "14:37"],
    });
    expect(created.nextRunAt).not.toBeNull();

    // Create with JSON-string form decoded through the MCP input schema.
    const decodedJsonCall = decodeSaveInput({
      projectId,
      title: "Four times daily",
      prompt: "Check inbox",
      schedule: JSON.stringify({
        type: "fixed_times",
        timesOfDay: ["23:00", "5:00", "17:00", "11:00"],
        weekdays: [1, 2, 3, 4, 5],
      }),
    });
    const createdFromJson = yield* mcp.scheduleTask(client, {
      projectId,
      title: decodedJsonCall.title,
      prompt: decodedJsonCall.prompt!,
      schedule: decodedJsonCall.schedule!,
    });
    expect(createdFromJson.schedule).toEqual({
      type: "fixed_times",
      timesOfDay: ["05:00", "11:00", "17:00", "23:00"],
      weekdays: [1, 2, 3, 4, 5],
    });

    // List returns both multi-time tasks intact.
    const listed = yield* mcp.listScheduledTasks(client, { projectId });
    expect(listed.tasks.map((task) => task.schedule)).toEqual(
      expect.arrayContaining([
        { type: "fixed_times", timesOfDay: ["07:37", "14:37"] },
        {
          type: "fixed_times",
          timesOfDay: ["05:00", "11:00", "17:00", "23:00"],
          weekdays: [1, 2, 3, 4, 5],
        },
      ]),
    );

    // Partial edit omitting schedule (pause + rename) retains fixed_times.
    const paused = yield* mcp.updateScheduledTask(client, {
      scheduledTaskId: created.scheduledTaskId,
      title: "Twice daily brief (paused)",
      enabled: false,
    });
    expect(paused.enabled).toBe(false);
    expect(paused.title).toBe("Twice daily brief (paused)");
    expect(paused.schedule).toEqual({
      type: "fixed_times",
      timesOfDay: ["07:37", "14:37"],
    });
    expect(paused.nextRunAt).toBeNull();

    // Resume via partial edit restores nextRunAt while keeping fixed_times.
    const resumed = yield* mcp.updateScheduledTask(client, {
      scheduledTaskId: created.scheduledTaskId,
      enabled: true,
    });
    expect(resumed.enabled).toBe(true);
    expect(resumed.schedule).toEqual({
      type: "fixed_times",
      timesOfDay: ["07:37", "14:37"],
    });
    expect(resumed.nextRunAt).not.toBeNull();

    // Updating to a single distinct time collapses back to fixed_time.
    const collapsed = yield* mcp.updateScheduledTask(client, {
      scheduledTaskId: created.scheduledTaskId,
      schedule: { type: "fixed_times", timesOfDay: ["7:37", "07:37"] },
    });
    expect(collapsed.schedule).toEqual({
      type: "fixed_time",
      timeOfDay: "07:37",
    });
  }).pipe(Effect.provide(Mcp.layer.pipe(Layer.provideMerge(layerCore)))),
);
