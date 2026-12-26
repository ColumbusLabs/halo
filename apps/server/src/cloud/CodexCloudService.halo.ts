import {
  CodexCloudError,
  CodexCloudItem,
  type CodexCloudSession,
  CodexCloudSummary,
  codexCloudImageError,
  type CodexCloudAvailability,
  type CodexCloudSendInput,
  type CodexCloudTarget,
} from "@t3tools/contracts/codexCloud.halo";
import type { ChatImageAttachment } from "@t3tools/contracts/chatAttachment";
import { isManagedDriverAllowed, managedRuntimeModeDenial } from "@t3tools/contracts/managedPolicy";
import { resolveProjectProviderInstanceEnabled } from "@t3tools/contracts/settings";
import type { ProviderSetupError } from "@t3tools/contracts/providerSetup";
import type { ProviderInstance } from "@t3tools/provider-core/server/driver";
import { parseGitRemoteRepository } from "@t3tools/shared/git";
import { imageMimeTypeFromBytes } from "@t3tools/shared/image";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Context from "effect/Context";
import * as Digest from "effect/crypto/Digest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";

import {
  parseAttachmentFileExtension,
  parseThreadSegmentFromAttachmentId,
  PENDING_ATTACHMENT_THREAD_SEGMENT,
  resolveAttachmentPath,
} from "../attachmentStore.ts";
import { ServerConfig } from "../config.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as ProviderInstanceRegistry from "../provider/ProviderInstanceRegistry.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as CodexCloudCli from "./CodexCloudCli.halo.ts";

type SessionRef = { readonly id: string };
type TurnRef = SessionRef & { readonly turnId: string };
type Item = CodexCloudSession["items"][number];
type Response<A> = Effect.Effect<A, CodexCloudError>;
type Summaries = ReadonlyArray<CodexCloudSummary>;

export class CodexCloudService extends Context.Service<
  CodexCloudService,
  {
    readonly availability: (input: CodexCloudTarget) => Response<CodexCloudAvailability>;
    readonly send: (input: CodexCloudSendInput) => Response<CodexCloudSummary>;
    readonly stop: (input: TurnRef) => Response<CodexCloudSummary>;
    readonly archive: (
      input: SessionRef & { readonly archived: boolean },
    ) => Response<CodexCloudSummary>;
    readonly list: () => Response<Summaries>;
    readonly read: (input: SessionRef) => Response<CodexCloudSession>;
    readonly subscribe: (input: SessionRef) => Stream.Stream<CodexCloudSession, CodexCloudError>;
    readonly subscribeList: () => Stream.Stream<Summaries, CodexCloudError>;
  }
>()("t3/cloud/CodexCloudService.halo/CodexCloudService") {}

const INTERRUPTED =
  "Halo lost contact with Codex Cloud. The remote turn may still be running. Check Codex before submitting again.";
const SIGN_IN_CHANGING = "Codex sign-in is changing. Try again after it finishes.";
const ORIGIN_REQUIRED = "Select a project with a single GitHub.com origin for Codex Cloud.";
const decodeSummary = Schema.decodeUnknownEffect(Schema.fromJsonString(CodexCloudSummary));
const encodeSummary = Schema.encodeEffect(Schema.fromJsonString(CodexCloudSummary));
const encodeItem = Schema.encodeEffect(Schema.fromJsonString(CodexCloudItem));
const encodeFingerprint = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));
const decodeItems = Schema.decodeUnknownEffect(Schema.Array(Schema.fromJsonString(CodexCloudItem)));
const isCloudError = Schema.is(CodexCloudError);
const storageError = (cause: unknown) =>
  isCloudError(cause)
    ? cause
    : new CodexCloudError({ detail: "Could not access the Codex Cloud session history." });

function githubOrigin(raw: string) {
  const value = raw.trim();
  if (
    !/^(?:https:\/\/github\.com\/|(?:ssh:\/\/git@github\.com\/|git@github\.com:))[a-z0-9-]+\/[a-z0-9._-]+\/?$/i.test(
      value,
    )
  )
    return null;
  const parsed = parseGitRemoteRepository(value);
  if (parsed?.host !== "github.com" || !/^[a-z0-9-]+\/[a-z0-9._-]+$/i.test(parsed.path))
    return null;
  return /\/\.{1,2}$/.test(parsed.path) ? null : parsed.path;
}

function withActions(
  summary: CodexCloudSummary,
  active: Deferred.Deferred<void> | undefined,
): CodexCloudSummary {
  const busy = summary.status === "submitting" || summary.status === "running";
  if (busy && !active) {
    return { ...summary, status: "uncertain", canStop: false, canSend: false, detail: INTERRUPTED };
  }
  return {
    ...summary,
    canStop: busy && !!active && !Deferred.isDoneUnsafe(active),
    canSend:
      !busy && !summary.archived && !!summary.nativeThreadId && summary.status !== "uncertain",
  };
}

const make = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const { attachmentsDir } = yield* ServerConfig;
  const sql = yield* SqlClient.SqlClient;
  const projects = yield* ProjectStore.ProjectStoreV2;
  const providers = yield* ProviderInstanceRegistry.ProviderInstanceRegistry;
  const policy = yield* ManagedPolicy.ManagedPolicy;
  const settings = yield* ServerSettings.ServerSettingsService;
  const git = yield* GitVcsDriver.GitVcsDriver;
  const cli = yield* CodexCloudCli.CodexCloudCli;
  const scope = yield* Scope.Scope;
  const random = yield* SecureRandom.SecureRandom;
  const digest = yield* Digest.Digest;
  const writes = yield* Semaphore.make(1);
  const active = new Map<string, Deferred.Deferred<void>>();
  const listeners = new Set<{ readonly id: string | null; readonly queue: Queue.Queue<void> }>();

  // Keep Halo tables independent of the upstream migration sequence. No CLI process
  // survives as an owned process across a host restart, even with a saved native id.
  const initialize = yield* sql
    .withTransaction(
      Effect.gen(function* () {
        yield* sql`CREATE TABLE IF NOT EXISTS halo_codex_cloud_sessions (
          id TEXT PRIMARY KEY, binding TEXT NOT NULL, summary TEXT NOT NULL, updated_at TEXT NOT NULL)`;
        yield* sql`CREATE TABLE IF NOT EXISTS halo_codex_cloud_commands (
          command_id TEXT PRIMARY KEY, fingerprint TEXT NOT NULL, session_id TEXT NOT NULL REFERENCES halo_codex_cloud_sessions(id))`;
        yield* sql`CREATE TABLE IF NOT EXISTS halo_codex_cloud_items (
          sequence INTEGER PRIMARY KEY, session_id TEXT NOT NULL REFERENCES halo_codex_cloud_sessions(id), item TEXT NOT NULL)`;
        yield* sql`CREATE INDEX IF NOT EXISTS halo_codex_cloud_items_session ON halo_codex_cloud_items(session_id, sequence)`;
        yield* sql`CREATE INDEX IF NOT EXISTS halo_codex_cloud_sessions_updated ON halo_codex_cloud_sessions(updated_at DESC)`;
        yield* sql`UPDATE halo_codex_cloud_sessions SET summary =
          json_set(summary, '$.status', 'uncertain', '$.canStop', json('false'), '$.canSend', json('false'), '$.detail', ${INTERRUPTED})
          WHERE json_extract(summary, '$.status') IN ('running', 'submitting')`;
      }),
    )
    .pipe(Effect.cachedWithTTL((exit) => (Exit.isSuccess(exit) ? Duration.infinity : 0)));

  const credentialPeers = Effect.fn("CodexCloudService.credentialPeers")(function* (
    instance: ProviderInstance,
  ) {
    const registered = yield* providers.listInstances;
    // The registry can replace an instance under the same id while Git is running.
    if (!registered.includes(instance)) {
      return yield* new CodexCloudError({
        detail: "The selected Codex provider changed. Select it again.",
      });
    }
    const binding = instance.auth?.credentialBinding;
    const peers = binding
      ? registered.filter(
          (peer) =>
            peer.auth?.credentialBinding?.key === binding.key &&
            peer.auth.credentialBinding.owner === binding.owner,
        )
      : [instance];
    for (const peer of peers) {
      if (peer.auth?.isChangingCredentials && (yield* peer.auth.isChangingCredentials)) {
        return yield* new CodexCloudError({ detail: SIGN_IN_CHANGING });
      }
    }
    return peers;
  });

  const resolve = Effect.fn("CodexCloudService.resolve")(function* (target: CodexCloudTarget) {
    const denial = managedRuntimeModeDenial(policy.summary, "full-access");
    if (denial) return yield* new CodexCloudError({ detail: denial });
    const instance = yield* providers.getInstance(target.providerInstanceId);
    if (
      !instance?.enabled ||
      instance.driverKind !== "codex" ||
      instance.instanceId !== target.providerInstanceId
    ) {
      return yield* new CodexCloudError({ detail: "Select an enabled Codex provider." });
    }
    // Cloud exec requires a restricted environment and its own argument list. Never
    // silently drop a mandatory proxy, gateway or other administrator launch option.
    const limits = policy.document?.limits;
    const pin = limits?.providers?.instances?.[instance.driverKind];
    if (
      pin &&
      (pin.locked || limits?.maxRuntimeMode !== undefined) &&
      (pin.launchArgs || pin.environment?.length)
    ) {
      return yield* new CodexCloudError({
        detail: "Codex Cloud cannot honor the required provider launch settings.",
      });
    }
    const [configResult, capability, projectResult] = yield* Effect.all(
      [
        settings.getSettings.pipe(
          Effect.tapError((cause) =>
            Effect.logWarning("Codex Cloud could not read settings", { cause }),
          ),
          Effect.mapError(
            () => new CodexCloudError({ detail: "Could not verify project provider settings." }),
          ),
          Effect.result,
        ),
        cli.getCodexCloudCapability(instance),
        projects.getShell(target.projectId).pipe(
          Effect.tapError((cause) =>
            Effect.logWarning("Codex Cloud could not read the project", { cause }),
          ),
          Effect.mapError(() => new CodexCloudError({ detail: "Could not read this project." })),
          Effect.result,
        ),
      ],
      { concurrency: "unbounded" },
    );
    if (configResult._tag === "Failure") return yield* configResult.failure;
    if (
      !isManagedDriverAllowed(policy.summary, instance.driverKind) ||
      !resolveProjectProviderInstanceEnabled(
        configResult.success,
        target.projectId,
        target.providerInstanceId,
      )
    ) {
      return yield* new CodexCloudError({
        detail: "This Codex provider is disabled for the project.",
      });
    }
    if (!capability.available) return yield* new CodexCloudError({ detail: capability.reason });
    if (projectResult._tag === "Failure") return yield* projectResult.failure;
    const project = projectResult.success;
    if (Option.isNone(project) || project.value.archivedAt) {
      return yield* new CodexCloudError({ detail: "Select an active project." });
    }
    const cwd = project.value.workspaceRoot;
    // Both spellings must agree: Git can rewrite an origin through url.*.insteadOf.
    const origins = yield* Effect.forEach(
      [
        ["config", "--get-all", "remote.origin.url"],
        ["remote", "get-url", "--all", "origin"],
      ],
      (args) =>
        git
          .execute({
            operation: "CodexCloudService.origin",
            cwd,
            args,
            timeoutMs: 5000,
            maxOutputBytes: 4096,
          })
          .pipe(
            Effect.map((result) => (result.stdoutTruncated ? null : githubOrigin(result.stdout))),
            Effect.orElseSucceed(() => null),
          ),
      { concurrency: 2 },
    );
    const repository = origins[0];
    if (!repository || origins[1] !== repository)
      return yield* new CodexCloudError({ detail: ORIGIN_REQUIRED });
    return { instance, cwd, repository, binding: capability.binding };
  });

  const availability = Effect.fn("CodexCloudService.availability")(
    function* (target: CodexCloudTarget) {
      const { instance, repository, binding } = yield* resolve(target);
      yield* credentialPeers(instance);
      return { available: true, repository, binding };
    },
    Effect.catch((error) => Effect.succeed({ available: false, reason: error.detail })),
  );

  const load = Effect.fn("CodexCloudService.load")(function* (id: string) {
    const [row] = yield* sql<{ summary: string; binding: string }>`
      SELECT summary, binding FROM halo_codex_cloud_sessions WHERE id = ${id}`;
    if (!row) return yield* new CodexCloudError({ detail: "Codex Cloud session not found." });
    return {
      summary: withActions(yield* decodeSummary(row.summary), active.get(id)),
      binding: row.binding,
    };
  });

  const list = Effect.fn("CodexCloudService.list")(function* () {
    yield* initialize;
    const rows = yield* sql<{ summary: string }>`
      SELECT summary FROM halo_codex_cloud_sessions ORDER BY updated_at DESC, rowid DESC`.pipe(
      NodeSqliteClient.readOnly,
    );
    return yield* Effect.forEach(rows, ({ summary }) =>
      decodeSummary(summary).pipe(Effect.map((value) => withActions(value, active.get(value.id)))),
    );
  }, Effect.mapError(storageError));

  const readSnapshot = Effect.fn("CodexCloudService.readSnapshot")(
    function* ({ id }: SessionRef) {
      const { summary } = yield* load(id);
      // Keep the byte budget on the SQLite side of the worker boundary. Reserve
      // space for one visible gap marker and retrieve a sentinel row to detect it.
      const rows = yield* sql<{ item: string | null }>`
      WITH recent AS (
        SELECT sequence, length(CAST(item AS BLOB)) + 1 AS bytes
        FROM halo_codex_cloud_items WHERE session_id = ${id} ORDER BY sequence DESC LIMIT 129
      ), sized AS (
        SELECT sequence, SUM(bytes) OVER (ORDER BY sequence DESC) AS total FROM recent
      )
      SELECT CASE WHEN total <= ${512 * 1024 - 256}
        THEN (SELECT item FROM halo_codex_cloud_items i WHERE i.sequence = sized.sequence) END AS item
      FROM sized ORDER BY sequence DESC`;
      const recent = rows.slice(0, 128).flatMap(({ item }) => (item === null ? [] : [item]));
      const items: Item[] = [...(yield* decodeItems(recent.reverse()))];
      if (rows.length > items.length) {
        items.unshift({
          id: "truncated",
          kind: "activity",
          text: "Earlier items are hidden in this view.",
        });
      }
      return { ...summary, items };
    },
    sql.withTransaction,
    NodeSqliteClient.readOnly,
  );

  const read = Effect.fn("CodexCloudService.read")(function* (input: SessionRef) {
    yield* initialize;
    return yield* readSnapshot(input);
  }, Effect.mapError(storageError));

  // Subscribe before the initial read. A slow subscriber only needs one pending
  // refresh, and activity in a different session must not resend this transcript.
  const snapshots = <A>(id: string | null, snapshot: Response<A>) =>
    Stream.unwrap(
      Effect.gen(function* () {
        const queue = yield* Queue.sliding<void>(1);
        const listener = { id, queue };
        yield* Effect.acquireRelease(
          Effect.sync(() => listeners.add(listener)),
          () => Effect.sync(() => listeners.delete(listener)),
        );
        return Stream.concat(
          Stream.fromEffect(snapshot),
          Stream.fromQueue(queue).pipe(
            Stream.throttle({ cost: () => 1, units: 1, duration: "150 millis" }),
            Stream.mapEffect(() => snapshot),
          ),
        );
      }),
    );

  const publish = (id: string, summaryChanged = true) =>
    Effect.sync(() => {
      for (const listener of listeners) {
        if (listener.id === id || (summaryChanged && listener.id === null)) {
          Queue.offerUnsafe(listener.queue, undefined);
        }
      }
    });
  const save = Effect.fn("CodexCloudService.save")(function* (summary: CodexCloudSummary) {
    yield* sql`UPDATE halo_codex_cloud_sessions SET summary = ${yield* encodeSummary(summary)},
      updated_at = ${summary.updatedAt} WHERE id = ${summary.id}`;
  });
  const append = Effect.fn("CodexCloudService.append")(function* (
    id: string,
    kind: Item["kind"],
    text: string,
    imageNames?: readonly string[],
  ) {
    const item = {
      id: yield* random.uuidV4(),
      kind,
      text,
      ...(imageNames?.length ? { imageNames } : {}),
    };
    yield* sql`INSERT INTO halo_codex_cloud_items(session_id, item) VALUES (${id}, ${yield* encodeItem(item)})`;
  });

  // Clients may remove pending uploads as soon as send returns. Snapshot the bounded
  // bytes before committing, then give the CLI private files for this turn only.
  const readImages = Effect.fn("CodexCloudService.readImages")(function* (
    images: readonly ChatImageAttachment[],
  ) {
    if (!images.length) return [];
    const invalid = new CodexCloudError({
      detail: "An image upload is missing or invalid. Remove the image and select it again.",
    });
    if (new Set(images.map((image) => image.id)).size !== images.length) return yield* invalid;
    const root = yield* fs.realPath(attachmentsDir).pipe(Effect.mapError(() => invalid));
    return yield* Effect.forEach(
      images,
      (image) =>
        Effect.gen(function* () {
          if (
            parseThreadSegmentFromAttachmentId(image.id) !== PENDING_ATTACHMENT_THREAD_SEGMENT ||
            parseAttachmentFileExtension(image.id)
          )
            return yield* invalid;
          const src = resolveAttachmentPath({ attachmentsDir: root, attachment: image });
          if (!src || (yield* fs.realPath(src)) !== src) return yield* invalid;
          const info = yield* fs.stat(src);
          if (info.type !== "File" || Number(info.size) !== image.sizeBytes) return yield* invalid;
          const bytes = yield* fs.readFile(src);
          if (
            bytes.length !== image.sizeBytes ||
            imageMimeTypeFromBytes(bytes) !== image.mimeType.toLowerCase()
          )
            return yield* invalid;
          return { bytes, extension: path.extname(src), pendingPath: src };
        }),
      { concurrency: 4 },
    ).pipe(Effect.mapError(() => invalid));
  });

  const run = Effect.fn("CodexCloudService.run")(function* (
    initial: CodexCloudSummary,
    target: Effect.Success<ReturnType<typeof resolve>>,
    prompt: string,
    controller: Deferred.Deferred<void>,
    images: Effect.Success<ReturnType<typeof readImages>>,
  ) {
    let current = initial;
    const { id } = initial;
    // CLI callbacks are serialized and belong to the enclosing turn's span.
    const onEvent = Effect.fnUntraced(function* (event: CodexCloudCli.CodexCloudCliEvent) {
      if (event.type === "message" || event.type === "activity") {
        yield* append(id, event.type === "message" ? "assistant" : "activity", event.text);
        yield* publish(id, false);
        return;
      }
      if (
        event.type === "thread" &&
        current.nativeThreadId &&
        event.threadId !== current.nativeThreadId
      ) {
        return yield* Effect.die(
          new CodexCloudError({ detail: "Codex returned a different cloud session." }),
        );
      }
      current = {
        ...current,
        ...(event.type === "thread" ? { nativeThreadId: event.threadId } : { status: "running" }),
        updatedAt: DateTime.formatIso(yield* DateTime.now),
      };
      yield* save(current);
      yield* publish(id);
    }, Effect.orDie);

    yield* Effect.gen(function* () {
      const peers = yield* credentialPeers(target.instance);
      let imagePaths: string[] = [];
      if (images.length) {
        const dir = yield* fs.makeTempDirectoryScoped({ prefix: "halo-cloud-" });
        imagePaths = yield* Effect.forEach(
          images,
          ({ bytes, extension }, index) => {
            const file = path.join(dir, `image-${index}${extension}`);
            return fs.writeFile(file, bytes, { mode: 0o600 }).pipe(Effect.as(file));
          },
          { concurrency: 4 },
        );
      }
      let admitted: Effect.Effect<
        CodexCloudCli.CodexCloudCliResult,
        ProviderSetupError,
        Scope.Scope
      > = cli.runCodexCloud({
        instance: target.instance,
        binding: target.binding,
        cwd: target.cwd,
        prompt,
        imagePaths,
        ...(initial.nativeThreadId
          ? { threadId: initial.nativeThreadId }
          : { environmentId: initial.environmentId, model: initial.model }),
        stop: controller,
        onEvent,
      });
      // Each controller owns a child scope. A shared sign-in change must interrupt
      // both the fresh account check and an already running CLI on any peer.
      for (const peer of peers) {
        if (peer.auth?.withAccess) admitted = peer.auth.withAccess(admitted);
      }
      return yield* Effect.scoped(admitted);
    }).pipe(
      Effect.scoped,
      Effect.catch((error) =>
        Effect.succeed({
          status: "failed" as const,
          message: isCloudError(error)
            ? error.detail
            : error._tag === "ProviderSetupError"
              ? SIGN_IN_CHANGING
              : "Could not prepare Codex Cloud images on this host.",
        }),
      ),
      Effect.onExit((exit) =>
        Effect.gen(function* () {
          const result = Exit.isSuccess(exit)
            ? exit.value
            : { status: "uncertain" as const, message: INTERRUPTED };
          const final = withActions(
            {
              ...current,
              status: result.status,
              updatedAt: DateTime.formatIso(yield* DateTime.now),
              ...(result.message ? { detail: result.message } : {}),
            },
            undefined,
          );
          yield* save(final).pipe(
            Effect.catch(() => Effect.logError("Could not save the Codex Cloud turn outcome.")),
          );
          active.delete(id);
          yield* publish(id);
        }).pipe(writes.withPermit),
      ),
      Effect.catchCause(() => Effect.void),
    );
  });

  const send = Effect.fn("CodexCloudService.send")(function* (input: CodexCloudSendInput) {
    yield* initialize;
    const { commandId, text, target, images = [] } = input;
    if (!text.trim()) return yield* new CodexCloudError({ detail: "Enter a message." });
    const imageError = codexCloudImageError(images, text);
    if (imageError) return yield* new CodexCloudError({ detail: imageError });
    if (
      target.type === "new" &&
      [target.environmentId, target.model].some(
        (value) => value !== undefined && !CodexCloudCli.isCodexCloudOption(value),
      )
    ) {
      return yield* new CodexCloudError({
        detail: "Check the Codex Cloud environment ID and model.",
      });
    }
    const fingerprint = yield* digest.digestHex(
      Digest.sha256,
      new TextEncoder().encode(
        yield* encodeFingerprint([
          text,
          target.type === "existing"
            ? target.id
            : [
                target.projectId,
                target.providerInstanceId,
                target.repository,
                target.binding,
                target.environmentId,
                target.model,
              ],
          ...images.map(({ id, name, mimeType, sizeBytes }) => [id, name, mimeType, sizeBytes]),
        ]),
      ),
    );
    const replay = Effect.gen(function* () {
      const [receipt] = yield* sql<{ fingerprint: string; session_id: string }>`
        SELECT fingerprint, session_id FROM halo_codex_cloud_commands WHERE command_id = ${commandId}`;
      if (!receipt) return null;
      if (receipt.fingerprint !== fingerprint) {
        return yield* new CodexCloudError({
          detail: "This command was already used for a different request.",
        });
      }
      return (yield* load(receipt.session_id)).summary;
    });
    const previous = yield* writes.withPermit(replay);
    if (previous) return previous;
    const destination =
      target.type === "new"
        ? target
        : yield* load(target.id).pipe(
            Effect.map(({ summary, binding }) => ({ ...summary, binding })),
          );
    const resolved = yield* resolve(destination);
    if (
      destination.repository !== resolved.repository ||
      destination.binding !== resolved.binding
    ) {
      return yield* new CodexCloudError({
        detail:
          "The GitHub origin or Codex account changed. Check the selected project and provider.",
      });
    }
    const snapshots = yield* readImages(images);
    return yield* Effect.gen(function* () {
      const duplicate = yield* replay;
      if (duplicate) return duplicate;
      const now = DateTime.formatIso(yield* DateTime.now);
      const turnId = yield* random.uuidV4();
      let summary: CodexCloudSummary;
      if (target.type === "existing") {
        const { summary: existing } = yield* load(target.id);
        if (!existing.canSend || !existing.nativeThreadId || active.has(target.id)) {
          return yield* new CodexCloudError({
            detail: "This cloud session cannot accept another message.",
          });
        }
        const { detail: _detail, ...rest } = existing;
        summary = {
          ...rest,
          turnId,
          updatedAt: now,
          status: "submitting",
          canStop: true,
          canSend: false,
        };
      } else {
        summary = {
          projectId: target.projectId,
          providerInstanceId: target.providerInstanceId,
          repository: resolved.repository,
          ...(target.environmentId !== undefined ? { environmentId: target.environmentId } : {}),
          ...(target.model !== undefined ? { model: target.model } : {}),
          id: yield* random.uuidV4(),
          turnId,
          title: text.trim().replace(/\s+/g, " ").slice(0, 100).trim(),
          status: "submitting",
          createdAt: now,
          updatedAt: now,
          archived: false,
          canStop: true,
          canSend: false,
        };
      }
      yield* credentialPeers(resolved.instance);
      // Receipt, prompt and claim commit before launch. Losing the RPC response must
      // never submit the prompt twice, including when no native id was observed.
      yield* sql.withTransaction(
        Effect.gen(function* () {
          if (target.type === "new") {
            yield* sql`INSERT INTO halo_codex_cloud_sessions (id, binding, summary, updated_at)
            VALUES (${summary.id}, ${resolved.binding}, ${yield* encodeSummary(summary)}, ${now})`;
          } else {
            yield* save(summary);
          }
          yield* sql`INSERT INTO halo_codex_cloud_commands(command_id, fingerprint, session_id)
          VALUES (${commandId}, ${fingerprint}, ${summary.id})`;
          yield* append(
            summary.id,
            "user",
            text,
            images.map((image) => image.name),
          );
        }),
      );
      const controller = yield* Deferred.make<void>();
      active.set(summary.id, controller);
      yield* run(summary, resolved, text, controller, snapshots).pipe(Effect.forkIn(scope));
      // A lost receipt can prevent the client from releasing these uploads.
      if (snapshots.length > 0) {
        yield* Effect.forEach(
          snapshots,
          ({ pendingPath }) => fs.remove(pendingPath, { force: true }).pipe(Effect.ignore),
          { concurrency: 4, discard: true },
        );
      }
      yield* publish(summary.id);
      return summary;
    }).pipe(Effect.uninterruptible, writes.withPermit);
  }, Effect.mapError(storageError));

  const stop = Effect.fn("CodexCloudService.stop")(
    function* ({ id, turnId }: TurnRef) {
      yield* initialize;
      const { summary } = yield* load(id);
      const controller = active.get(id);
      if (!controller || !summary.canStop || summary.turnId !== turnId) return summary;
      yield* Deferred.succeed(controller, undefined);
      yield* publish(id);
      return withActions(summary, controller);
    },
    writes.withPermit,
    Effect.mapError(storageError),
  );

  const archive = Effect.fn("CodexCloudService.archive")(
    function* ({ id, archived }: SessionRef & { readonly archived: boolean }) {
      yield* initialize;
      const { summary } = yield* load(id);
      if (active.has(id))
        return yield* new CodexCloudError({ detail: "Stop the cloud turn before archiving it." });
      const next = withActions({ ...summary, archived }, undefined);
      yield* save(next).pipe(Effect.andThen(publish(id)), Effect.uninterruptible);
      return next;
    },
    writes.withPermit,
    Effect.mapError(storageError),
  );

  return CodexCloudService.of({
    availability,
    list,
    read,
    send,
    archive,
    stop,
    subscribe: (input) => snapshots(input.id, read(input)),
    subscribeList: () => snapshots(null, list()),
  });
});

export const layer = Layer.effect(CodexCloudService, make);
