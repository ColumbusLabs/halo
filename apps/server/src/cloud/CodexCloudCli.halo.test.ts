import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import * as Cli from "./CodexCloudCli.halo.ts";

const threadId = "019cb710-0239-7d20-bfca-9f28bbf751e5";
const snapshot: ServerProvider = {
  instanceId: ProviderInstanceId.make("codex-work"),
  driver: ProviderDriverKind.make("codex"),
  version: "0.177.1",
  installed: true,
  enabled: true,
  status: "ready",
  checkedAt: "2026-12-12T00:00:00.000Z",
  auth: {
    status: "authenticated",
    type: "chatgpt",
    email: "fake@example.invalid",
    workspaceId: "work",
  },
  models: [],
  skills: [],
  slashCommands: [],
};

const fixture = Effect.fn("CodexCloudCli.testFixture")(function* (body: string, emitThread = true) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const cli = yield* Cli.CodexCloudCli;
  const cwd = yield* fs.makeTempDirectoryScoped({ prefix: "halo-cloud-cli-" });
  const binaryPath = path.join(cwd, "fake codex");
  const homePath = path.join(cwd, "overlay");
  const receipt = path.join(cwd, "receipt");
  yield* fs.makeDirectory(homePath);
  yield* fs.writeFileString(
    binaryPath,
    `#!/usr/bin/env node
const fs = require("node:fs");
fs.writeFileSync("receipt", JSON.stringify([
  process.argv.slice(2), fs.readFileSync(0, "utf8"), process.env.CODEX_HOME,
  process.env.OPENAI_API_KEY, process.env.T3_TOKEN, process.env.CODEX_API_KEY, process.env.GIT_DIR
]));
const send = event => console.log(JSON.stringify(event));
if (${emitThread}) send({type:"thread.started", thread_id:"${threadId}"});
${body}
`,
  );
  yield* fs.chmod(binaryPath, 0o700);
  let checks = 0;
  let current = snapshot;
  const instance = {
    instanceId: snapshot.instanceId,
    driverKind: snapshot.driver,
    enabled: true,
    snapshot: { getSnapshot: Effect.succeed(snapshot) },
    codexCloud: Cli.codexCloudLaunch({
      binaryPath,
      homePath,
      path,
      environment: {
        PATH: ".:" + (yield* HostProcess.Environment).PATH,
        HOME: cwd,
        CODEX_HOME: "/wrong",
        OPENAI_API_KEY: "secret",
        T3_TOKEN: "secret",
        CODEX_API_KEY: "secret",
        GIT_DIR: "/wrong",
      },
      check: (verifiedBinary, verifiedEnv) =>
        Effect.sync(() => {
          assert.equal(verifiedBinary, binaryPath);
          assert.equal(verifiedEnv.CODEX_HOME, homePath);
          assert.notProperty(verifiedEnv, "OPENAI_API_KEY");
          assert.notProperty(verifiedEnv, "CODEX_API_KEY");
          assert.notProperty(verifiedEnv, "GIT_DIR");
          checks++;
          return current;
        }),
    }),
  };
  const capability = yield* cli.getCodexCloudCapability(instance);
  assert.equal(checks, 0);
  if (!capability.available) return yield* Effect.die(capability.reason);
  assert.match(capability.binding, /^[a-f0-9]{64}$/);
  const events: Cli.CodexCloudCliEvent[] = [];
  const stop = yield* Deferred.make<void>();
  const input = {
    cwd,
    instance,
    binding: capability.binding,
    stop,
    prompt: "Don't expose this prompt $(touch oops)\n--dangerously-bypass-approvals-and-sandbox",
    onEvent: (event: Cli.CodexCloudCliEvent) =>
      Effect.sync(() => {
        events.push(event);
      }),
  };
  return {
    cli,
    input,
    homePath,
    receipt,
    fs,
    events,
    refresh: (value: ServerProvider) => {
      current = value;
    },
  };
});

const testLayer = Cli.layer.pipe(
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);
it.layer(testLayer)("Codex Cloud CLI", (it) => {
  it.effect(
    "resolves the current CLI from absolute PATH entries and rejects custom arguments",
    () =>
      Effect.gen(function* () {
        const { input, homePath, cli, fs } = yield* fixture("");
        const path = yield* Path.Path;
        const environment: NodeJS.ProcessEnv = { HTTPS_PROXY: "https://proxy.invalid" };
        const config = {
          binaryPath: "fake codex",
          homePath,
          environment,
          path,
          check: () => Effect.succeed(snapshot),
        };
        const prepare = Cli.codexCloudLaunch(config);
        for (const value of [undefined, "", ".:relative:"]) {
          environment.PATH = value;
          assert.property(yield* prepare, "reason");
        }
        environment.PATH = ".:" + input.cwd;
        const launch = yield* prepare;
        if ("reason" in launch) return yield* Effect.die(launch.reason);
        assert.equal(launch.binaryPath, path.join(input.cwd, "fake codex"));
        assert.equal(launch.environment.PATH, input.cwd);
        assert.equal(launch.environment.HTTPS_PROXY, environment.HTTPS_PROXY);
        const upgraded = path.join(input.cwd, "new codex");
        yield* fs.copyFile(launch.binaryPath, upgraded);
        yield* fs.chmod(upgraded, 0o700);
        const capability = yield* cli.getCodexCloudCapability({
          ...input.instance,
          codexCloud: Cli.codexCloudLaunch({ ...config, binaryPath: upgraded }),
        });
        if (!capability.available) return yield* Effect.die(capability.reason);
        assert.equal(capability.binding, input.binding);
        assert.property(
          yield* Cli.codexCloudLaunch({ ...config, launchArgs: "--profile other" }),
          "reason",
        );
        environment.T3CODE_CODEX_LAUNCH_ARGS = "--profile other";
        assert.property(yield* prepare, "reason");
      }),
  );
  it.effect(
    "pins the selected login, rejects stale or unsupported bindings, and never spawns on invalid resume",
    () =>
      Effect.gen(function* () {
        const { cli, input, receipt, fs, refresh } = yield* fixture("");
        for (const changed of [
          { ...snapshot, version: "0.174.0" },
          { ...snapshot, availability: "unavailable" as const },
          { ...snapshot, auth: { ...snapshot.auth, workspaceId: undefined } },
          { ...snapshot, auth: { ...snapshot.auth, type: "apiKey" } },
          { ...snapshot, auth: { ...snapshot.auth, workspaceId: "personal" } },
          { ...snapshot, auth: { ...snapshot.auth, email: "other@example.invalid" } },
          { ...snapshot, auth: { ...snapshot.auth, endpoint: "https://example.invalid" } },
        ]) {
          refresh(changed);
          assert.equal((yield* cli.runCodexCloud({ ...input, threadId })).status, "failed");
        }
        refresh(snapshot);
        assert.equal((yield* cli.runCodexCloud({ ...input, threadId: "--last" })).status, "failed");
        assert.equal(
          (yield* cli.runCodexCloud({ ...input, threadId, environmentId: "env" })).status,
          "failed",
        );
        assert.equal((yield* cli.runCodexCloud({ ...input, model: "--remote" })).status, "failed");
        for (const file of [
          "--remote",
          "relative.png",
          "/tmp/first.png,/tmp/other.png",
          "/tmp/x\0.png",
        ]) {
          assert.equal(
            (yield* cli.runCodexCloud({ ...input, imagePaths: [file] })).status,
            "failed",
          );
        }
        assert.isFalse(yield* fs.exists(receipt));
      }),
  );

  it.effect(
    "uses stdin, the overlay home, and a restricted environment for start and UUID-only resume",
    () =>
      Effect.gen(function* () {
        const { cli, input, receipt, fs, homePath, events } = yield* fixture(`
send({type:"turn.started"});
send({type:"item.completed",item:{type:"reasoning",text:"private"}});
send({type:"item.completed",item:{type:"command_execution",command:"private",aggregated_output:"x".repeat(1100000)}});
send({type:"item.completed",item:{type:"file_change",changes:[{path:"private"}]}});
send({type:"item.completed",item:{type:"agent_message",text:"Done ✓"}});
send({type:"turn.completed", usage:{}});
`);
        const run = yield* cli.runCodexCloud({
          ...input,
          environmentId: "env_123",
          model: "model-1",
        });
        assert.equal(run.status, "completed");
        assert.equal(
          yield* fs.readFileString(receipt),
          JSON.stringify([
            ["exec", "--cloud", "--json", "--env", "env_123", "-m", "model-1", "-"],
            input.prompt,
            homePath,
            null,
            null,
            null,
            null,
          ]),
        );
        assert.deepEqual(events, [
          { type: "thread", threadId },
          { type: "started" },
          { type: "activity", text: "Changed files" },
          { type: "message", text: "Done ✓" },
        ]);
        assert.equal((yield* cli.runCodexCloud({ ...input, threadId })).status, "completed");
        assert.equal(
          yield* fs.readFileString(receipt),
          JSON.stringify([
            ["exec", "resume", "--cloud", "--json", threadId, "-"],
            input.prompt,
            homePath,
            null,
            null,
            null,
            null,
          ]),
        );
      }),
  );

  it.effect("passes each image as one argument before --json for both new and resumed turns", () =>
    Effect.gen(function* () {
      const { cli, input, receipt, fs, homePath } = yield* fixture(
        'send({type:"turn.started"}); send({type:"turn.completed",usage:{}});',
      );
      const path = yield* Path.Path;
      const imagePaths = [
        path.join(homePath, "a b.png"),
        path.join(homePath, "x$(touch oops).jpg"),
      ];
      const imageArgs = ["--image", imagePaths[0], "--image", imagePaths[1], "--json"];
      for (const [options, expected] of [
        [{ environmentId: "env_123" }, ["exec", "--cloud", ...imageArgs, "--env", "env_123", "-"]],
        [{ threadId }, ["exec", "resume", "--cloud", ...imageArgs, threadId, "-"]],
      ] as const) {
        const result = yield* cli.runCodexCloud({ ...input, ...options, imagePaths });
        assert.equal(result.status, "completed");
        assert.equal(
          yield* fs.readFileString(receipt),
          JSON.stringify([expected, input.prompt, homePath, null, null, null, null]),
        );
      }
      assert.isFalse(yield* fs.exists(path.join(input.cwd, "oops")));
    }),
  );

  it.effect(
    "only treats the CLI's pre-submission image size rejection as a confirmed failure",
    () =>
      Effect.gen(function* () {
        for (const [message, emitThread, status] of [
          ["Error: Cloud image attachments exceed 4 MiB", false, "failed"],
          ["Error: Cloud image attachments exceed 4 MiB", true, "uncertain"],
          ["The Cloud message is empty, invalid, or too large.", true, "uncertain"],
          [
            "Check Cloud thread before retrying submission: Cloud image attachments exceed 4 MiB",
            false,
            "uncertain",
          ],
        ] as const) {
          const { cli, input } = yield* fixture(
            `console.error("${message}"); process.exitCode = 1;`,
            emitThread,
          );
          const result = yield* cli.runCodexCloud({
            ...input,
            threadId,
            imagePaths: ["/tmp/image.png"],
          });
          assert.equal(result.status, status);
          if (status === "failed") assert.include(result.message ?? "", "smaller images");
        }
      }),
  );

  it.effect(
    "preserves the admission result without leaking CLI diagnostics or accepting an unrelated resume",
    () =>
      Effect.gen(function* () {
        for (const [body, status] of [
          [
            'console.error("Cloud thread is waiting for approval or user input. private"); process.exitCode = 1;',
            "needsInput",
          ],
          [
            'console.error("Check Cloud thread private before retrying submission"); process.exitCode = 1;',
            "uncertain",
          ],
          [
            'send({type:"turn.failed", error:{message:"private"}}); process.exitCode = 1;',
            "failed",
          ],
          [
            'send({type:"turn.failed", error:"private", message:null, item:null}); process.exitCode = 1;',
            "failed",
          ],
          [
            'send({type:"error", error:"private"}); console.error("environment quota"); process.exitCode = 1;',
            "uncertain",
          ],
          [
            'send({type:"error", message:"private"}); console.error("waiting for approval or user input"); process.exitCode = 1;',
            "needsInput",
          ],
          [
            'send({type:"error", error:null, message:"temporary"}); send({type:"turn.completed", item:null, thread_id:null});',
            "completed",
          ],
          ['send({type:"turn.started"});', "uncertain"],
        ] as const) {
          const { cli, input } = yield* fixture(body);
          const result = yield* cli.runCodexCloud(input);
          assert.equal(result.status, status);
          assert.notInclude(JSON.stringify(result), "private");
        }
        const { cli, input, events } = yield* fixture('send({type:"turn.completed",usage:{}});');
        const mismatch = yield* cli.runCodexCloud({
          ...input,
          threadId: "019cb710-0239-7d20-bfca-9f28bbf751e6",
        });
        assert.equal(mismatch.status, "uncertain");
        assert.deepEqual(events, []);

        const dropped = yield* fixture(
          'console.error("authentication failed for environment private"); process.exitCode = 1;',
          false,
        );
        const resumed = yield* dropped.cli.runCodexCloud({ ...dropped.input, threadId });
        assert.equal(resumed.status, "uncertain");
        assert.deepEqual(dropped.events, []);
      }),
  );

  it.effect(
    "cancels before launch and sends SIGINT without claiming an unconfirmed remote stop",
    () =>
      Effect.gen(function* () {
        const pending = yield* fixture("");
        yield* Deferred.succeed(pending.input.stop, undefined);
        assert.equal((yield* pending.cli.runCodexCloud(pending.input)).status, "canceled");
        assert.isFalse(yield* pending.fs.exists(pending.receipt));
        const checking = yield* fixture("");
        const { instance, stop } = checking.input;
        const duringCheck = yield* checking.cli.runCodexCloud({
          ...checking.input,
          instance: {
            ...instance,
            codexCloud: instance.codexCloud.pipe(
              Effect.map((launch) => ({
                ...launch,
                check: Deferred.succeed(stop, undefined).pipe(Effect.andThen(Effect.never)),
              })),
            ),
          },
        });
        assert.equal(duringCheck.status, "canceled");
        assert.isFalse(yield* checking.fs.exists(checking.receipt));
        for (const exitCode of [0, 1]) {
          const { cli, input, fs, receipt } = yield* fixture(`
process.on("SIGINT", () => { fs.writeFileSync("receipt", "SIGINT"); process.exit(${exitCode}); });
send({type:"turn.started"});
setInterval(() => {}, 60000);`);
          const result = yield* cli.runCodexCloud({
            ...input,
            onEvent: (event) =>
              event.type === "started"
                ? Deferred.succeed(input.stop, undefined).pipe(Effect.asVoid)
                : Effect.void,
          });
          assert.equal(result.status, "uncertain");
          assert.equal(yield* fs.readFileString(receipt), "SIGINT");
        }
      }),
  );
});
