import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import { ChatAttachmentId } from "@t3tools/contracts/chatAttachment";
import { codexCloudImageError, type CodexCloudSendInput } from "@t3tools/contracts/codexCloud.halo";
import { ProjectId } from "@t3tools/contracts/baseSchemas";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ManagedPolicyDocument } from "@t3tools/contracts/managedPolicy";
import type { ProviderInstance } from "@t3tools/provider-core/server/driver";
import * as ProviderAuthFlow from "@t3tools/provider-core/server/providerAuthFlow";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Queue from "effect/Queue";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";

import * as ServerConfig from "../config.ts";
import { createPendingAttachmentId, resolveAttachmentPath } from "../attachmentStore.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as ProviderInstanceRegistry from "../provider/ProviderInstanceRegistry.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as Cli from "./CodexCloudCli.halo.ts";
import * as Cloud from "./CodexCloudService.halo.ts";

const projectId = ProjectId.make("project");
const providerInstanceId = ProviderInstanceId.make("codex-work");
const nativeThreadId = "7af1e298-6bd6-454c-8551-111109327ef5";
const request = {
  commandId: "first",
  text: "Launch one turn",
  target: {
    type: "new",
    projectId,
    providerInstanceId,
    repository: "owner/repo",
    binding: "work",
    environmentId: "saved-env",
    model: "test-model",
  },
} satisfies CodexCloudSendInput;
const followup = (id: string): CodexCloudSendInput => ({
  commandId: "second",
  text: "Follow up",
  target: { type: "existing", id },
});
type Run = Parameters<Cli.CodexCloudCli["Service"]["runCodexCloud"]>[0];

const harness = Effect.fn("CodexCloudService.test.harness")(function* (
  policy?: ManagedPolicyDocument,
) {
  const runs = yield* Queue.unbounded<
    Run & { result: Deferred.Deferred<Cli.CodexCloudCliResult> }
  >();
  const state = {
    binding: "work",
    origin: "git@github.com:Owner/Repo.git",
    effectiveOrigin: "https://github.com/Owner/Repo.git\n",
    replaceProviderDuringGitRead: false,
    launches: 0,
    providerAllowed: true,
    interrupted: false,
  };
  const instance = {
    instanceId: providerInstanceId,
    driverKind: ProviderDriverKind.make("codex"),
    enabled: true,
  } as ProviderInstance;
  const registered = [instance];
  const dependencies = Layer.mergeAll(
    NodeCrypto.layer,
    ManagedPolicy.layerTest(policy),
    Layer.mock(ServerSettings.ServerSettingsService)({
      getSettings: Effect.sync(() => ({
        ...DEFAULT_SERVER_SETTINGS,
        providerInstances: { [providerInstanceId]: { driver: instance.driverKind, enabled: true } },
        projectSettingsOverrides: {
          [projectId]: {
            providerInstances: { [providerInstanceId]: { enabled: state.providerAllowed } },
          },
        },
      })),
    }),
    Layer.mock(ProviderInstanceRegistry.ProviderInstanceRegistry)({
      getInstance: (id) => Effect.succeed(registered.find((entry) => entry.instanceId === id)),
      listInstances: Effect.sync(() => [...registered]),
    }),
    Layer.mock(ProjectStore.ProjectStoreV2)({
      getShell: (id) =>
        Effect.succeed(
          id === projectId
            ? Option.some({
                id,
                title: "Test",
                workspaceRoot: "/approved",
                defaultModelSelection: null,
                scripts: [],
                createdAt: "2026-01-01T00:00:00.000Z",
                updatedAt: "2026-01-01T00:00:00.000Z",
              })
            : Option.none(),
        ),
    }),
    Layer.mock(GitVcsDriver.GitVcsDriver)({
      execute: ({ cwd, args }) => {
        assert.equal(cwd, "/approved");
        if (state.replaceProviderDuringGitRead) registered[0] = { ...instance };
        return Effect.succeed({
          exitCode: ChildProcessSpawner.ExitCode(0),
          stderr: "",
          stdoutTruncated: false,
          stderrTruncated: false,
          stdout: args[0] === "config" ? state.origin : state.effectiveOrigin,
        });
      },
    }),
    Layer.succeed(
      Cli.CodexCloudCli,
      Cli.CodexCloudCli.of({
        getCodexCloudCapability: () => Effect.succeed({ available: true, binding: state.binding }),
        runCodexCloud: (input) =>
          Effect.gen(function* () {
            state.launches++;
            const result = yield* Deferred.make<Cli.CodexCloudCliResult>();
            yield* Queue.offer(runs, { ...input, result });
            return yield* Deferred.await(result).pipe(
              Effect.onInterrupt(() =>
                Effect.sync(() => {
                  state.interrupted = true;
                }),
              ),
            );
          }),
      }),
    ),
  );
  const open = Effect.gen(function* () {
    const context = yield* Layer.build(Cloud.layer.pipe(Layer.provide(dependencies)));
    return Context.get(context, Cloud.CodexCloudService);
  });
  const service = yield* open;
  return { service, open, state, instance, registered, next: Queue.take(runs) };
});

const settled = Effect.fn("CodexCloudService.test.settled")(function* (
  service: Cloud.CodexCloudService["Service"],
  id: string,
) {
  return Option.getOrThrow(
    yield* service.subscribe({ id }).pipe(
      Stream.filter((s) => s.status !== "submitting" && s.status !== "running"),
      Stream.runHead,
    ),
  );
});

const database = Layer.merge(
  NodeSqliteClient.layer({ filename: ":memory:" }),
  ServerConfig.layerTest(process.cwd(), { prefix: "halo-cloud-test-" }),
).pipe(Layer.provideMerge(NodeServices.layer));

it.effect("snapshots only valid pending images and replays a receipt after upload cleanup", () =>
  Effect.gen(function* () {
    const { service, next } = yield* harness();
    const fs = yield* FileSystem.FileSystem;
    const { attachmentsDir } = yield* ServerConfig.ServerConfig;
    const bytes = Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10);
    const image = {
      id: ChatAttachmentId.make(createPendingAttachmentId()),
      type: "image" as const,
      name: "screenshot.png",
      mimeType: "image/png",
      sizeBytes: bytes.length,
    };
    const pending = resolveAttachmentPath({ attachmentsDir, attachment: image })!;
    const input = { ...request, images: [image] };
    yield* Effect.flip(service.send(input));
    yield* fs.writeFile(pending, new Uint8Array(bytes.length));
    yield* Effect.flip(service.send(input));
    yield* fs.writeFile(pending, bytes);
    for (const images of [
      [image, image],
      [{ ...image, sizeBytes: 1 }],
      [{ ...image, id: ChatAttachmentId.make("another-thread") }],
      [{ ...image, sizeBytes: 3 * 1024 * 1024 }],
    ]) {
      yield* Effect.flip(service.send({ ...input, images }));
    }
    assert.isDefined(
      codexCloudImageError([{ ...image, sizeBytes: 2_900_000 }], "界".repeat(60_000)),
    );
    assert.isEmpty(yield* service.list());
    assert.isTrue(yield* fs.exists(pending));
    const { id } = yield* service.send(input);
    assert.isFalse(yield* fs.exists(pending));
    const run = yield* next;
    const local = run.imagePaths![0]!;
    assert.notEqual(local, pending);
    assert.deepEqual(Array.from(yield* fs.readFile(local)), Array.from(bytes));
    assert.equal((yield* service.send(input)).id, id);
    yield* Effect.flip(service.send(request));
    yield* Deferred.succeed(run.result, { status: "completed" });
    const session = yield* settled(service, id);
    assert.deepEqual(session.items[0]?.imageNames, [image.name]);
    assert.isFalse(yield* fs.exists(local));
  }).pipe(Effect.provide(database)),
);

it.effect(
  "commits one receipt before launch, retains the native id, and binds followups to the same account and origin",
  () =>
    Effect.gen(function* () {
      const { service, state, next } = yield* harness();
      assert.deepEqual(yield* service.availability(request.target), {
        available: true,
        binding: "work",
        repository: "owner/repo",
      });
      yield* Effect.flip(
        service.send({ ...request, target: { ...request.target, environmentId: "--bad" } }),
      );
      yield* Effect.flip(
        service.send({ ...request, target: { ...request.target, model: "two words" } }),
      );
      assert.isEmpty(yield* service.list());
      const [first, replay] = yield* Effect.all([service.send(request), service.send(request)], {
        concurrency: 2,
      });
      assert.equal(first.id, replay.id);
      const { id } = first;
      const run = yield* next;
      assert.equal(run.environmentId, "saved-env");
      assert.equal(run.model, "test-model");
      assert.equal(run.prompt, request.text);
      yield* run.onEvent({ type: "thread", threadId: nativeThreadId });
      assert.equal((yield* service.read({ id })).nativeThreadId, nativeThreadId);
      yield* run.onEvent({ type: "started" });
      yield* Effect.flip(service.send(followup(id)));
      yield* Effect.flip(service.send({ ...request, text: "Different" }));
      yield* Effect.flip(service.archive({ id, archived: true }));
      yield* run.onEvent({ type: "message", text: "First answer" });
      yield* Deferred.succeed(run.result, { status: "completed" });
      const completed = yield* settled(service, id);
      assert.deepEqual(
        completed.items.map(({ text }) => text),
        [request.text, "First answer"],
      );
      assert.isTrue(completed.canSend);
      state.providerAllowed = false;
      assert.isFalse((yield* service.availability(request.target)).available);
      yield* Effect.flip(service.send(followup(id)));
      state.providerAllowed = true;
      state.binding = "personal";
      yield* Effect.flip(service.send(followup(id)));
      state.binding = "work";
      state.origin = "https://github.com/another/repo.git";
      yield* Effect.flip(service.send(followup(id)));
      assert.isFalse((yield* service.availability(request.target)).available);
      state.origin = "git@github.com:owner/repo.git";
      yield* service.archive({ id, archived: true });
      yield* Effect.flip(service.send(followup(id)));
      assert.isTrue((yield* service.archive({ id, archived: false })).canSend);
      const follow = yield* service.send(followup(id));
      const second = yield* next;
      assert.equal(second.threadId, nativeThreadId);
      assert.isUndefined(second.environmentId);
      assert.isUndefined(second.model);
      assert.equal(state.launches, 2);
      yield* service.stop({ id, turnId: first.turnId! });
      assert.isFalse(yield* Deferred.isDone(second.stop));
      yield* service.stop({ id, turnId: follow.turnId! });
      assert.isTrue(yield* Deferred.isDone(second.stop));
      assert.isFalse((yield* service.read({ id })).canSend);
      yield* Deferred.succeed(second.result, { status: "uncertain" });
      assert.equal((yield* settled(service, id)).status, "uncertain");
      yield* Effect.flip(service.send({ ...followup(id), commandId: "third" }));
      assert.equal((yield* service.list()).length, 1);
    }).pipe(Effect.provide(database)),
);

it.effect(
  "recovers an interrupted host without resubmission even before the native id arrives",
  () =>
    Effect.gen(function* () {
      const { service, open, state, next } = yield* harness();
      const { id } = yield* service.send(request);
      const first = yield* next;
      yield* Deferred.succeed(first.result, { status: "uncertain" });
      yield* settled(service, id);
      const sql = yield* SqlClient.SqlClient;
      // Simulate an unclean host shutdown before its CLI outcome was recorded.
      yield* sql`UPDATE halo_codex_cloud_sessions SET summary = json_set(summary, '$.status', 'submitting')`;
      const restarted = yield* open;
      state.binding = "different";
      const replay = yield* restarted.send(request);
      assert.equal(replay.id, id);
      assert.equal(replay.status, "uncertain");
      assert.isFalse(replay.canStop);
      assert.isFalse(replay.canSend);
      assert.equal((yield* restarted.read({ id })).items.length, 1);
      assert.equal(state.launches, 1);
    }).pipe(Effect.provide(database)),
);

it.effect(
  "keeps a turn alive across disconnected readers and bounds the reconnected transcript by bytes",
  () =>
    Effect.gen(function* () {
      const { service, next } = yield* harness();
      const { id } = yield* service.send(request);
      const run = yield* next;
      yield* run.onEvent({ type: "thread", threadId: nativeThreadId });
      const first = Option.getOrThrow(yield* service.subscribe({ id }).pipe(Stream.runHead));
      assert.equal(first.nativeThreadId, nativeThreadId);
      assert.isFalse(yield* Deferred.isDone(run.stop));
      const large = "界".repeat(65_536);
      for (let i = 0; i < 3; i++) yield* run.onEvent({ type: "message", text: large });
      yield* run.onEvent({ type: "message", text: "Latest answer" });
      yield* Deferred.succeed(run.result, { status: "completed" });
      const result = yield* settled(service, id);
      assert.equal(result.items.length, 4);
      assert.equal(result.items[0]?.id, "truncated");
      assert.equal(result.items.at(-1)?.text, "Latest answer");
      const list = Option.getOrThrow(yield* service.subscribeList().pipe(Stream.runHead));
      assert.equal(list[0]?.status, "completed");
      assert.notProperty(list[0]!, "items");
      assert.notProperty(list[0]!, "binding");
    }).pipe(Effect.provide(database)),
);

it.effect(
  "interrupts the CLI on host shutdown and preserves the cloud id without claiming remote cancellation",
  () =>
    Effect.gen(function* () {
      const { state, id } = yield* Effect.scoped(
        Effect.gen(function* () {
          const host = yield* harness();
          const summary = yield* host.service.send(request);
          const run = yield* host.next;
          yield* run.onEvent({ type: "thread", threadId: nativeThreadId });
          yield* run.onEvent({ type: "started" });
          return { state: host.state, id: summary.id };
        }),
      );
      assert.isTrue(state.interrupted);
      const { service } = yield* harness();
      const session = yield* service.read({ id });
      assert.equal(session.nativeThreadId, nativeThreadId);
      assert.equal(session.status, "uncertain");
      assert.isFalse(session.canSend);
    }).pipe(Effect.provide(database)),
);

it.effect(
  "enforces the host runtime ceiling, driver allowlist and mandatory CLI settings before claiming a turn",
  () =>
    Effect.gen(function* () {
      const policies: NonNullable<ManagedPolicyDocument["limits"]>[] = [
        { maxRuntimeMode: "approval-required" },
        { providers: { allowedDrivers: [ProviderDriverKind.make("claudeAgent")] } },
        {
          providers: {
            instances: {
              [ProviderDriverKind.make("codex")]: {
                locked: true,
                launchArgs: "-c model_provider=gateway",
              },
            },
          },
        },
      ];
      for (const limits of policies) {
        const { service, state } = yield* harness({
          schemaVersion: 1,
          organization: "Example",
          limits,
        });
        assert.isFalse((yield* service.availability(request.target)).available);
        yield* Effect.flip(service.send(request));
        assert.isEmpty(yield* service.list());
        assert.equal(state.launches, 0);
      }
    }).pipe(Effect.provide(database)),
);

it.effect(
  "rejects a missing repository name and an instance replaced during origin verification before claiming a turn",
  () =>
    Effect.gen(function* () {
      const { service, state } = yield* harness();
      state.effectiveOrigin = state.origin = "git@github.com:owner/.git";
      assert.isFalse((yield* service.availability(request.target)).available);
      state.effectiveOrigin = state.origin = "git@github.com:owner/repo.git";
      state.replaceProviderDuringGitRead = true;
      const refusal = yield* Effect.flip(service.send(request));
      assert.match(refusal.detail, /provider changed/);
      assert.isEmpty(yield* service.list());
      assert.equal(state.launches, 0);
    }).pipe(Effect.provide(database)),
);

it.effect(
  "denies a shared sign-in in progress, and interrupts a running turn only for a matching credential owner and key",
  () =>
    Effect.gen(function* () {
      const { service, state, next, instance, registered } = yield* harness();
      const controller = (id: ProviderInstanceId, owner: "provider" | "t3") =>
        ProviderAuthFlow.make({
          instanceId: id,
          credentialBinding: { owner, key: "shared-codex-home" },
          methods: Effect.succeed([
            { id: "browser", name: "Browser", description: null, type: "agent" as const },
          ]),
          authenticate: () => Effect.never,
          logout: Effect.void,
        });
      const peerId = ProviderInstanceId.make("codex-another");
      const unrelatedId = ProviderInstanceId.make("codex-other-owner");
      const selected = yield* controller(providerInstanceId, "provider");
      const peer = yield* controller(peerId, "provider");
      const unrelated = yield* controller(unrelatedId, "t3");
      registered[0] = { ...instance, auth: selected };
      registered.push(
        { ...instance, instanceId: peerId, auth: peer },
        { ...instance, instanceId: unrelatedId, auth: unrelated },
      );
      const pending = yield* peer.start("owner");
      assert.isFalse((yield* service.availability(request.target)).available);
      const refusal = yield* Effect.flip(service.send(request));
      assert.match(refusal.detail, /sign-in is changing/);
      assert.isEmpty(yield* service.list());
      assert.equal(state.launches, 0);
      yield* peer.cancel("owner", pending.flowId!);
      const summary = yield* service.send(request);
      const run = yield* next;
      yield* run.onEvent({ type: "thread", threadId: nativeThreadId });
      yield* run.onEvent({ type: "started" });
      yield* unrelated.invalidate!;
      assert.isFalse(state.interrupted);
      yield* peer.invalidate!;
      const session = yield* settled(service, summary.id);
      assert.isTrue(state.interrupted);
      assert.equal(session.status, "uncertain");
      assert.equal(session.nativeThreadId, nativeThreadId);
      assert.isFalse(session.canSend);
      assert.equal((yield* service.send(request)).id, summary.id);
      assert.equal(state.launches, 1);
    }).pipe(Effect.provide(Layer.merge(database, NodeCrypto.layer))),
);
