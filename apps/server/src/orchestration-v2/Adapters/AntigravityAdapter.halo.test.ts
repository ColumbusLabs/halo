import { assert, describe, it } from "@effect/vitest";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { ProviderSessionId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { defaultAcpInitializeResult, makeFakeAcpRuntime } from "@t3tools/provider-acp/testing";
import * as AdapterHarness from "@t3tools/provider-testing/adapterHarness";
import { resolveSelfInvocation } from "@t3tools/shared/nodeRuntime";
import * as Effect from "effect/Effect";

import { antigravitySessionMeta } from "../../provider/acp/AntigravityAcpSupport.ts";
import {
  makeAntigravityAdapter,
  type AntigravityAdapterRuntimeInput,
} from "./AntigravityAdapter.ts";

const layerSession = AdapterHarness.testLayer();
const SESSION_ID = "mock-session-1";
const MODEL = { modelId: "gemini-test-low", name: "Gemini Test Low" };

describe("AntigravityAdapter Halo conversation progress", () => {
  it.effect("appends conversation progress and PR linking to the session system prompt", () =>
    Effect.gen(function* () {
      const instanceId = ProviderInstanceId.make("antigravity-halo-test");
      const inputs: Array<AntigravityAdapterRuntimeInput> = [];
      const adapter = yield* makeAntigravityAdapter({
        instanceId,
        selfInvocation: yield* resolveSelfInvocation(),
        withProcess: (_stop, task) => task,
        defaultModel: Effect.undefined,
        makeRuntime: (input) =>
          Effect.gen(function* () {
            inputs.push(input);
            const fake = yield* makeFakeAcpRuntime({
              sessionId: SESSION_ID,
              configOptions: [
                {
                  id: "model",
                  name: "Model",
                  category: "model",
                  type: "select",
                  currentValue: MODEL.modelId,
                  options: [{ value: MODEL.modelId, name: MODEL.name }],
                },
              ],
              models: { currentModelId: MODEL.modelId, availableModels: [MODEL] },
            });
            yield* Effect.addFinalizer(() => fake.controller.close());
            return fake.attach(input);
          }),
      });
      const harness = yield* AdapterHarness.open(adapter, {
        threadId: ThreadId.make("thread-antigravity-halo"),
        providerSessionId: ProviderSessionId.make("provider-session-antigravity-halo"),
        modelSelection: { instanceId, model: MODEL.modelId },
        runtimeMode: "full-access",
        interactionMode: "default",
      });
      yield* harness.ensureThread();

      const append = inputs[0]?.sessionSystemPromptAppend ?? "";
      assert.include(append, "<pull_request_linking>");
      assert.include(append, "<conversation_progress>");
      assert.include(append, "normal assistant message");

      const advertised = defaultAcpInitializeResult({
        agentCapabilities: { _meta: { antigravity: { systemPrompt: { append: true } } } },
      });
      assert.deepEqual(antigravitySessionMeta(advertised, append), {
        antigravity: { systemPrompt: { append } },
      });
    }).pipe(Effect.provide(layerSession)),
  );
});
