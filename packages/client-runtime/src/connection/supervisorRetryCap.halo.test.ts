import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Random from "effect/Random";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as Story from "../../testkit/story/Story.ts";
import * as Connectivity from "./connectivity.ts";
import * as ConnectionDriver from "./driver.ts";
import { ConnectionTransientError, PrimaryConnectionTarget } from "./model.ts";
import * as EnvironmentSupervisor from "./supervisor.ts";
import * as ConnectionWakeups from "./wakeups.ts";

const ENTRY = {
  target: new PrimaryConnectionTarget({
    environmentId: EnvironmentId.make("environment-1"),
    label: "Test environment",
    httpBaseUrl: "https://environment.example.test",
    wsBaseUrl: "wss://environment.example.test",
  }),
  profile: Option.none(),
  enabled: true,
};

const attemptsDuringOutage = Effect.fn(function* (maxDelayMs?: number) {
  let attempts = 0;
  const dependencies = Layer.mergeAll(
    Layer.succeed(Random.Random, {
      nextDoubleUnsafe: () => 1 - Number.EPSILON,
      nextIntUnsafe: () => 0,
    }),
    Connectivity.layer({ status: Effect.succeed("online"), changes: Stream.never }),
    ConnectionWakeups.layer({ changes: Stream.never }),
    Layer.succeed(
      ConnectionDriver.ConnectionDriver,
      ConnectionDriver.ConnectionDriver.of({
        connect: () =>
          Effect.suspend(() => {
            attempts += 1;
            return Effect.fail(
              new ConnectionTransientError({ reason: "network", detail: "No answer." }),
            );
          }),
        preflight: () => Effect.succeed("silent"),
        checkHost: () => Effect.succeed("silent"),
      }),
    ),
    maxDelayMs === undefined
      ? Layer.empty
      : Layer.succeed(EnvironmentSupervisor.ConnectionRetryMaxDelayMs, maxDelayMs),
  );
  yield* EnvironmentSupervisor.make(ENTRY, { initiallyDesired: true }).pipe(
    Effect.provide(dependencies),
  );
  yield* TestClock.adjust("10 minutes");
  const before = attempts;
  yield* TestClock.adjust("1 minute");
  return attempts - before;
});

it.effect("a capped retry delay keeps trying a host that has been down for minutes", () =>
  Effect.gen(function* () {
    expect(yield* attemptsDuringOutage(10_000)).toBe(6);
    expect(yield* attemptsDuringOutage()).toBeLessThanOrEqual(1);
  }).pipe(Effect.provide(TestClock.layer())),
);

it.effect("the cap set on the connection layer reaches registered machines", () => {
  const mac = Story.Host.define("env-mac", {
    label: "Mac",
    httpBaseUrl: "https://mac.example.test",
  });
  return Story.make({
    name: "retry-cap-through-registry",
    hosts: [mac],
    connection: { retryMaxDelayMs: 10_000 },
  })(
    Story.Client.registerBearer(mac),
    Story.Client.awaitConnected(mac),
    Story.Connection.setEndpoint(mac, { failSocketOpen: true }),
    Story.Host.dropSockets(mac, { code: 1012 }),
    ...Array.from({ length: 60 }, () => Story.advance("10 seconds")),
    Story.Client.awaitPhase(mac, "backoff"),
    Story.Connection.setEndpoint(mac, { failSocketOpen: false }),
    Story.advance("11 seconds"),
    Story.settle(20),
    Story.Connection.expectState(mac, { phase: "connected" }),
  );
});
