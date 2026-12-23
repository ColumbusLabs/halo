import { expect, it } from "@effect/vitest";
import { AuthOrchestrationOperateScope, AuthOrchestrationReadScope } from "@t3tools/contracts/auth";
import { WS_METHODS, WsRpcGroup } from "@t3tools/contracts/rpc";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as RpcTest from "effect/rpc/RpcTest";
import * as Stream from "effect/Stream";

import * as RpcAuthorization from "../auth/RpcAuthorization.ts";

it.effect("lets readers follow cloud history and denies every change before dispatch", () =>
  Effect.gen(function* () {
    const methods = [
      WS_METHODS.codexCloudSubscribeList,
      WS_METHODS.codexCloudSend,
      WS_METHODS.codexCloudStop,
      WS_METHODS.codexCloudArchive,
    ] as const;
    const group = WsRpcGroup.omit(
      ...[...WsRpcGroup.requests.keys()].filter(
        (
          tag,
        ): tag is Exclude<
          keyof typeof RpcAuthorization.RPC_REQUIRED_SCOPES,
          (typeof methods)[number]
        > => !(methods as readonly string[]).includes(tag),
      ),
    );
    const unexpected = () => Effect.die("read-only request reached a mutation handler");
    const reader = yield* RpcTest.makeClient(group).pipe(
      Effect.provide(
        Layer.mergeAll(
          RpcAuthorization.layer([AuthOrchestrationReadScope]),
          group.toLayerHandler(WS_METHODS.codexCloudSubscribeList, () => Stream.make([])),
          group.toLayerHandler(WS_METHODS.codexCloudSend, unexpected),
          group.toLayerHandler(WS_METHODS.codexCloudStop, unexpected),
          group.toLayerHandler(WS_METHODS.codexCloudArchive, unexpected),
        ),
      ),
    );
    expect(yield* reader[WS_METHODS.codexCloudSubscribeList]({}).pipe(Stream.runCollect)).toEqual([
      [],
    ]);
    const id = "cloud-session";
    for (const request of [
      reader[WS_METHODS.codexCloudSend]({
        commandId: "send",
        text: "follow up",
        target: { type: "existing", id },
      }),
      reader[WS_METHODS.codexCloudStop]({ id, turnId: "first" }),
      reader[WS_METHODS.codexCloudArchive]({ id, archived: true }),
    ]) {
      expect(yield* Effect.flip(request)).toMatchObject({
        _tag: "EnvironmentAuthorizationError",
        requiredPermission: AuthOrchestrationOperateScope,
      });
    }
  }),
);
