import type * as ClaudeSdk from "@anthropic-ai/claude-agent-sdk";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import { ClaudeSettings } from "@t3tools/contracts/settings";
import { ProviderSessionId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import { ProviderEventLoggers } from "@t3tools/provider-core/server/ProviderEventLoggers";
import * as AdapterHarness from "@t3tools/provider-testing/adapterHarness";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as SecureRandom from "effect/crypto/SecureRandom";

import * as PortScanner from "../../preview/PortScanner.ts";
import * as ClaudeAdapter from "./ClaudeAdapter.ts";
import { makeFakeClaudeQueryRunner } from "./ClaudeQueryFake.ts";
import { withHaloMcpConnectTimeout } from "./haloClaudeMcpStartup.halo.ts";

const T3 = { type: "http" as const, url: "http://localhost:3773/mcp" };
const BLENDER = { type: "stdio" as const, command: "blender-mcp" };
const SETTINGS = Schema.decodeSync(ClaudeSettings)({});

const openWithRegistration = Effect.fnUntraced(function* (registration: {
  readonly errors: Record<string, string>;
  readonly error_codes?: Record<string, string>;
  readonly reconnect?: () => Promise<void>;
  readonly retryMcpInBackground?: (name: string) => boolean;
}) {
  const reconnects: Array<string> = [];
  let environment: ClaudeSdk.Options["env"];
  const layer = ClaudeAdapter.makeLayerQueryRunner({
    query: ({ options }) => {
      environment = options?.env;
      return {
        initializationResult: async () => ({ mcp_servers_applied: true }),
        setMcpServers: async () => ({
          added: [],
          removed: [],
          errors: registration.errors,
          error_codes: registration.error_codes,
        }),
        reconnectMcpServer: (name: string) => {
          reconnects.push(name);
          return registration.reconnect?.() ?? Promise.resolve();
        },
        close: () => {},
        [Symbol.asyncDispose]: async () => {},
      } as unknown as ClaudeSdk.Query;
    },
  }).pipe(
    Layer.provide(PortScanner.layerTest),
    Layer.provide(Layer.succeed(ProviderEventLoggers, { native: undefined, canonical: undefined })),
    Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
  );
  const runner = yield* ClaudeAdapter.ClaudeAgentSdkQueryRunner.pipe(Effect.provide(layer));
  const session = yield* runner.open({
    threadId: ThreadId.make("thread-halo-mcp-startup"),
    providerSessionId: ProviderSessionId.make("session-halo-mcp-startup"),
    ...(registration.retryMcpInBackground && {
      retryMcpInBackground: registration.retryMcpInBackground,
    }),
    options: {
      sessionId: "11111111-1111-4111-8111-111111111111",
      model: "claude-sonnet-4-6",
      tools: [],
      permissionMode: "default",
      env: { PATH: "/bin" },
      mcpServers: { blender: BLENDER, "t3-code": T3 },
    },
  });
  yield* Effect.addFinalizer(() => session.close.pipe(Effect.orDie));
  return { unavailable: session.unavailableMcpServers, reconnects, environment };
});

describe("Halo Claude MCP startup", () => {
  it("shortens the connect limit only for user servers without their own MCP_TIMEOUT", () => {
    const options: { env: NodeJS.ProcessEnv } = { env: { PATH: "/bin" } };
    assert.deepEqual(
      withHaloMcpConnectTimeout(options, { blender: BLENDER, "t3-code": T3 }, "t3-code"),
      { env: { PATH: "/bin", MCP_TIMEOUT: "8000" } },
    );
    assert.strictEqual(withHaloMcpConnectTimeout(options, { "t3-code": T3 }, "t3-code"), options);
    assert.strictEqual(withHaloMcpConnectTimeout(options, undefined, "t3-code"), options);
    const chosen = { env: { MCP_TIMEOUT: "60000" } };
    assert.strictEqual(withHaloMcpConnectTimeout(chosen, { blender: BLENDER }, "t3-code"), chosen);
  });

  it.effect("caps servers the first turn waits for, not ones retried in the background", () =>
    Effect.gen(function* () {
      const held = yield* openWithRegistration({ errors: {} });
      assert.equal(held.environment?.MCP_TIMEOUT, "8000");
      const background = yield* openWithRegistration({
        errors: {},
        retryMcpInBackground: (name) => name === "blender",
      });
      assert.isUndefined(background.environment?.MCP_TIMEOUT);
    }),
  );

  it.effect("opens the session naming a server that timed out", () =>
    Effect.gen(function* () {
      const opened = yield* openWithRegistration({
        errors: { blender: "timed out" },
        error_codes: { blender: "CONNECT_TIMEOUT" },
      });
      assert.deepEqual(opened.unavailable, ["blender"]);
      assert.deepEqual(opened.reconnects, []);
    }),
  );

  it.effect("does not name a server that failed for another reason", () =>
    Effect.gen(function* () {
      const opened = yield* openWithRegistration({ errors: { blender: "command not found" } });
      assert.isUndefined(opened.unavailable);
    }),
  );

  it.effect.each([
    { outcome: "resolves", reconnect: () => Promise.resolve() },
    { outcome: "rejects", reconnect: () => Promise.reject(new Error("still down")) },
  ])(
    "reconnects T3's server once and never names it when the reconnect $outcome",
    ({ reconnect }) =>
      Effect.gen(function* () {
        const opened = yield* openWithRegistration({
          errors: { "t3-code": "timed out" },
          error_codes: { "t3-code": "CONNECT_TIMEOUT" },
          reconnect,
        });
        assert.deepEqual(opened.reconnects, ["t3-code"]);
        assert.isUndefined(opened.unavailable);
      }),
  );

  it.effect("names a skipped server in chat once per Claude process", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const fake = yield* makeFakeClaudeQueryRunner({
        mcp: { unavailableMcpServers: ["blender"] },
      });
      const adapter = yield* ClaudeAdapter.makeClaudeAdapter({
        instanceId: ClaudeAdapter.CLAUDE_DEFAULT_INSTANCE_ID,
        settings: SETTINGS,
        environment: {},
        attachmentsDir: yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-claude-halo-" }),
        fileSystem,
        path: yield* Path.Path,
        random: yield* SecureRandom.SecureRandom,
        idAllocator: yield* IdAllocator.IdAllocatorV2,
        queryRunner: fake.runner,
        resolveSettings: async () => ({ effective: {}, provenance: {}, sources: [] }),
        continuationRequests: { offer: () => Effect.void },
      });
      const harness = yield* AdapterHarness.open(adapter, {
        threadId: ThreadId.make("thread-claude-halo-mcp"),
        providerSessionId: ProviderSessionId.make("provider-session-claude-halo-mcp"),
        modelSelection: {
          instanceId: ClaudeAdapter.CLAUDE_DEFAULT_INSTANCE_ID,
          model: "claude-sonnet-4-6",
        },
        runtimeMode: "full-access",
      });
      const thread = yield* harness.ensureThread();
      const notices = () =>
        harness
          .eventsOf("turn_item.updated")
          .flatMap(({ turnItem }) => (turnItem.type === "system_notice" ? [turnItem.message] : []));

      yield* thread.turn("Hello");
      assert.deepEqual(notices(), [
        "Claude started without the blender MCP server because it didn't respond in time. It will try again the next time this chat's session starts.",
      ]);
      yield* thread.turn("Again");
      assert.equal(fake.controller.processCount(), 1);
      assert.lengthOf(notices(), 1);
    }).pipe(Effect.provide(AdapterHarness.testLayer())),
  );
});
