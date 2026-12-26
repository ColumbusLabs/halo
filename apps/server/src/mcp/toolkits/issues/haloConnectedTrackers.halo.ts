import {
  IssueOperationError,
  IssueUnavailableError,
  type IssueCommentAudience,
  type IssueCreateResult,
  type IssueDetail,
  type IssueError,
  type IssueListState,
  type IssueTrackerAccountId,
  type IssueTrackerKind,
  type IssueTrackerProjectBinding,
} from "@t3tools/contracts/issue";
import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import { parseUrl } from "@t3tools/shared/url";
import {
  isStandaloneIssueTracker,
  type IssueTrackerApi,
  type IssueTrackerCredential,
  type IssueTrackerError,
  type StandaloneIssueTrackerApi,
  type TrackerIssueDetail,
  type TrackerIssueLink,
} from "@t3tools/source-control-core/server/IssueTracker";
import { asIssueTrackerAccount } from "@t3tools/source-control-core/server/IssueTrackerHost";
import * as Cache from "effect/Cache";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as Exit from "effect/Exit";
import * as Hash from "effect/Hash";
import * as Option from "effect/Option";

import * as ServerSecretStore from "../../../auth/ServerSecretStore.ts";
import * as IssueService from "../../../issue/IssueService.ts";
import {
  decodeIssueTrackerCredential,
  issueTrackerSecretName,
} from "../../../issue/IssueTrackerHostLive.ts";
import * as IssueTrackerRegistry from "../../../issue/IssueTrackerRegistry.ts";
import * as IssueTrackerBindings from "../../../persistence/IssueTrackerBindings.ts";
import type { IssueEntry } from "./tools.ts";

const SCOPE_CONCURRENCY = 4;
const PROBE_CACHE_CAPACITY = 64;
const PROBE_CACHE_TTL = Duration.seconds(60);
const PROBE_FAILURE_CACHE_TTL = Duration.seconds(15);
const STANDALONE_KEY_PREFIX = /^([A-Za-z][A-Za-z0-9]*)-[1-9]\d*$/;
const decoder = new TextDecoder();

export interface ConnectedStandaloneScope {
  readonly tracker: IssueTrackerKind;
  readonly host: string;
  readonly accountId: IssueTrackerAccountId | null;
  readonly scope: string;
  readonly workspace: string | undefined;
  readonly api: IssueTrackerApi;
  readonly standaloneApi: StandaloneIssueTrackerApi;
}

export interface ConnectedProbeError {
  readonly tracker: IssueTrackerKind;
  readonly host: string;
  readonly accountId: IssueTrackerAccountId | null;
  readonly message: string;
}

export interface ConnectedStandaloneTarget {
  readonly projectId: ProjectId;
  readonly tracker: IssueTrackerKind;
  readonly host: string;
  readonly scope: string;
  readonly key: string;
  readonly url: string | null;
  readonly writable: boolean;
  readonly accountId: IssueTrackerAccountId | null;
  readonly standaloneApi: IssueTrackerApi;
}

export interface ResolvedConnectedUrl extends ConnectedStandaloneTarget {
  readonly issue: IssueDetail;
}

/**
 * Equal by tracker, account id, and raw credential text (never logged or serialized) so a
 * changed secret misses immediately while repeated MCP calls reuse a probe for 60 seconds.
 */
class ProbeKey implements Equal.Equal {
  readonly tracker: IssueTrackerKind;
  readonly accountId: IssueTrackerAccountId | null;
  readonly credentialText: string;
  readonly api: StandaloneIssueTrackerApi;
  readonly credential: IssueTrackerCredential;

  constructor(
    tracker: IssueTrackerKind,
    accountId: IssueTrackerAccountId | null,
    credentialText: string,
    api: StandaloneIssueTrackerApi,
    credential: IssueTrackerCredential,
  ) {
    this.tracker = tracker;
    this.accountId = accountId;
    this.credentialText = credentialText;
    this.api = api;
    this.credential = credential;
  }

  [Equal.symbol](that: unknown): boolean {
    return (
      that instanceof ProbeKey &&
      that.tracker === this.tracker &&
      that.accountId === this.accountId &&
      that.credentialText === this.credentialText
    );
  }

  [Hash.symbol](): number {
    return Hash.combine(Hash.string(this.tracker))(
      Hash.combine(Hash.string(this.accountId ?? ""))(Hash.string(this.credentialText)),
    );
  }
}

export function extractStandaloneKeyPrefix(key: string): string | null {
  const match = STANDALONE_KEY_PREFIX.exec(key.trim());
  return match?.[1] ?? null;
}

function scopeCursorKey(
  scope: Pick<ConnectedStandaloneScope, "host" | "accountId" | "scope">,
): string {
  const normalized = scope.scope.toLowerCase();
  return scope.accountId === null
    ? `${scope.host} ${normalized}`
    : `${scope.host} ${scope.accountId}/${normalized}`;
}

function toIssueError(operation: string): (error: IssueTrackerError) => IssueError {
  return (error) =>
    error.reason === "missing-tool" || error.reason === "unauthenticated"
      ? new IssueUnavailableError({
          reason: error.reason === "missing-tool" ? "tool-missing" : "unauthenticated",
          tracker: error.tracker,
          cause: error,
        })
      : new IssueOperationError({
          operation,
          detail: IssueService.trackerDetail(error),
          ...(error.reason === "not-found" || error.reason === "rate-limited"
            ? { reason: error.reason }
            : {}),
          ...(error.retryAt === undefined ? {} : { retryAt: error.retryAt }),
          cause: error,
        });
}

const unsupported = (operation: string, what: string) =>
  new IssueOperationError({ operation, detail: `This tracker does not support ${what}.` });

function toIssueDetail(
  target: Pick<
    ConnectedStandaloneTarget,
    "projectId" | "tracker" | "host" | "scope" | "writable" | "standaloneApi"
  >,
  projectTitle: string,
  rawDetail: TrackerIssueDetail,
): IssueDetail {
  return {
    ...rawDetail,
    tracker: target.tracker,
    host: target.host,
    scope: target.scope,
    projectId: target.projectId,
    projectTitle,
    writable: target.writable,
    capabilities: target.standaloneApi.capabilities,
  };
}

export function detailForTarget(
  target: ConnectedStandaloneTarget,
  workspaceRoot: string,
  projectTitle: string,
): Effect.Effect<IssueDetail, IssueError> {
  return target.standaloneApi
    .getIssue({
      cwd: workspaceRoot,
      host: target.host,
      scope: target.scope,
      key: target.key,
    })
    .pipe(
      Effect.mapError(toIssueError("detail")),
      Effect.map((raw) => toIssueDetail(target, projectTitle, raw)),
    );
}

export function linkMetadataForTarget(
  target: ConnectedStandaloneTarget,
  workspaceRoot: string,
): Effect.Effect<TrackerIssueLink, IssueError> {
  const read = target.standaloneApi.getIssueLink ?? target.standaloneApi.getIssue;
  return read({
    cwd: workspaceRoot,
    host: target.host,
    scope: target.scope,
    key: target.key,
  }).pipe(
    Effect.map(({ title, url, displayKey }) => ({ title, url, displayKey })),
    Effect.mapError(toIssueError("detail")),
  );
}

export function commentForTarget(
  target: ConnectedStandaloneTarget,
  workspaceRoot: string,
  body: string,
  audience?: IssueCommentAudience | undefined,
): Effect.Effect<void, IssueError> {
  if (body.trim().length === 0) {
    return Effect.fail(
      new IssueOperationError({ operation: "comment", detail: "A comment needs some text." }),
    );
  }
  if (audience === "internal" && target.standaloneApi.capabilities.internalComments !== true) {
    return Effect.fail(unsupported("comment", "internal notes"));
  }
  if (target.standaloneApi.comment === undefined || !target.standaloneApi.capabilities.comment) {
    return Effect.fail(unsupported("comment", "comments"));
  }
  return target.standaloneApi
    .comment({
      cwd: workspaceRoot,
      host: target.host,
      scope: target.scope,
      key: target.key,
      body,
      audience,
    })
    .pipe(Effect.mapError(toIssueError("comment")));
}

export function setStateForTarget(
  target: ConnectedStandaloneTarget,
  workspaceRoot: string,
  state: string,
): Effect.Effect<void, IssueError> {
  if (target.standaloneApi.setState === undefined) {
    return Effect.fail(unsupported("setState", "changing an issue's state"));
  }
  return target.standaloneApi
    .setState({
      cwd: workspaceRoot,
      host: target.host,
      scope: target.scope,
      key: target.key,
      state,
    })
    .pipe(Effect.mapError(toIssueError("setState")));
}

export function createForScope(
  scope: ConnectedStandaloneScope,
  workspaceRoot: string,
  input: {
    readonly title: string;
    readonly body: string;
    readonly labels: ReadonlyArray<string>;
    readonly assignees: ReadonlyArray<string>;
  },
): Effect.Effect<IssueCreateResult, IssueError> {
  if (scope.api.create === undefined || !scope.api.capabilities.create) {
    return Effect.fail(unsupported("create", "filing issues"));
  }
  return scope.api
    .create({
      cwd: workspaceRoot,
      host: scope.host,
      scope: scope.scope,
      title: input.title,
      body: input.body,
      labels: input.labels,
      assignees: input.assignees,
    })
    .pipe(Effect.mapError(toIssueError("create")));
}

export interface HaloConnectedTrackers {
  readonly enabled: boolean;
  readonly connectedScopes: (filterTracker?: IssueTrackerKind) => Effect.Effect<{
    readonly scopes: ReadonlyArray<ConnectedStandaloneScope>;
    readonly errors: ReadonlyArray<ConnectedProbeError>;
  }>;
  readonly projectBinding: (
    projectId: ProjectId,
  ) => Effect.Effect<IssueTrackerProjectBinding | undefined>;
  readonly standaloneDescriptor: (
    tracker: IssueTrackerKind,
  ) => Effect.Effect<StandaloneIssueTrackerApi | null>;
  readonly listConnectedIssues: (input: {
    readonly projectId: ProjectId;
    readonly projectTitle: string;
    readonly workspaceRoot: string;
    readonly scopes: ReadonlyArray<ConnectedStandaloneScope>;
    readonly state: IssueListState;
    readonly query?: string | undefined;
    readonly limit: number;
    readonly cursors?: Readonly<Record<string, string>> | undefined;
  }) => Effect.Effect<{
    readonly issues: ReadonlyArray<IssueEntry>;
    readonly nextCursors: Record<string, string>;
    readonly errors: ReadonlyArray<{ readonly projectId: ProjectId; readonly message: string }>;
  }>;
  readonly matchScopeByKey: (
    key: string,
    tracker?: IssueTrackerKind,
  ) => Effect.Effect<ConnectedStandaloneScope | null>;
  readonly matchScopeByName: (
    scopeName: string,
    tracker?: IssueTrackerKind,
    excludeTracker?: IssueTrackerKind,
  ) => Effect.Effect<ConnectedStandaloneScope | null>;
  readonly firstScope: (
    tracker?: IssueTrackerKind,
  ) => Effect.Effect<ConnectedStandaloneScope | null>;
  readonly resolveStandaloneUrl: (
    url: string,
    projectId: ProjectId,
    workspaceRoot: string,
    projectTitle: string,
  ) => Effect.Effect<ResolvedConnectedUrl | null>;
}

const disabledConnectedTrackers: HaloConnectedTrackers = {
  enabled: false,
  connectedScopes: () => Effect.succeed({ scopes: [], errors: [] }),
  projectBinding: () => Effect.undefined,
  standaloneDescriptor: () => Effect.succeed(null),
  listConnectedIssues: () => Effect.succeed({ issues: [], nextCursors: {}, errors: [] }),
  matchScopeByKey: () => Effect.succeed(null),
  matchScopeByName: () => Effect.succeed(null),
  firstScope: () => Effect.succeed(null),
  resolveStandaloneUrl: () => Effect.succeed(null),
};

/**
 * Discovers and queries standalone issue trackers (Linear, Jira) that have a credential in
 * `ServerSecretStore` even when a project has no row in `issue_tracker_bindings`. Uses
 * `Effect.serviceOption` so upstream tests omitting these layers run unchanged.
 */
export const makeHaloConnectedTrackers: Effect.Effect<HaloConnectedTrackers> = Effect.gen(
  function* () {
    const registryOpt = yield* Effect.serviceOption(IssueTrackerRegistry.IssueTrackerRegistry);
    const bindingsOpt = yield* Effect.serviceOption(
      IssueTrackerBindings.IssueTrackerBindingsRepository,
    );
    const secretsOpt = yield* Effect.serviceOption(ServerSecretStore.ServerSecretStore);

    if (Option.isNone(registryOpt) || Option.isNone(bindingsOpt) || Option.isNone(secretsOpt)) {
      return disabledConnectedTrackers;
    }

    const registry = registryOpt.value;
    const bindings = bindingsOpt.value;
    const secrets = secretsOpt.value;

    const knownWorkspaces = new Map<string, string | undefined>();
    const workspaceCacheKey = (
      tracker: IssueTrackerKind,
      accountId: IssueTrackerAccountId | null,
      credentialText: string,
    ) => `${tracker}\0${accountId ?? ""}\0${credentialText}`;

    const recordKnownWorkspace = (key: string, workspace: string | undefined) => {
      if (knownWorkspaces.has(key)) {
        knownWorkspaces.delete(key);
      } else if (knownWorkspaces.size >= PROBE_CACHE_CAPACITY) {
        const oldest = knownWorkspaces.keys().next().value;
        if (oldest !== undefined) knownWorkspaces.delete(oldest);
      }
      knownWorkspaces.set(key, workspace);
    };

    const probeCache = yield* Cache.makeWith(
      (entry: ProbeKey) =>
        entry.api
          .probeCredential(entry.credential)
          .pipe(
            Effect.tap((result) =>
              Effect.sync(() =>
                recordKnownWorkspace(
                  workspaceCacheKey(entry.tracker, entry.accountId, entry.credentialText),
                  result.workspace,
                ),
              ),
            ),
          ),
      {
        capacity: PROBE_CACHE_CAPACITY,
        // ProbeKey includes credentialText, so updating a broken secret misses immediately while
        // repeated MCP calls stop hammering an expired or unreachable tracker for 15 seconds.
        timeToLive: (exit) => (Exit.isSuccess(exit) ? PROBE_CACHE_TTL : PROBE_FAILURE_CACHE_TTL),
      },
    );

    const accountIdsForTracker = (
      accounts: ReadonlyArray<{
        readonly tracker: IssueTrackerKind;
        readonly accountId: IssueTrackerAccountId;
      }>,
      tracker: IssueTrackerKind,
    ): ReadonlyArray<IssueTrackerAccountId | null> => {
      const ids: Array<IssueTrackerAccountId | null> = [null];
      const seen = new Set<string>([""]);
      for (const account of accounts) {
        if (account.tracker !== tracker) continue;
        if (seen.has(account.accountId)) continue;
        seen.add(account.accountId);
        ids.push(account.accountId);
      }
      return ids;
    };

    const connectedScopes: HaloConnectedTrackers["connectedScopes"] = Effect.fn(
      "haloConnectedTrackers.connectedScopes",
    )(function* (filterTracker) {
      const [allStandalone, savedAccounts] = yield* Effect.all(
        [registry.standalone, bindings.listAccounts.pipe(Effect.orElseSucceed(() => []))],
        { concurrency: "unbounded" },
      );
      const standalone = allStandalone.filter(
        (api) => filterTracker === undefined || api.kind === filterTracker,
      );
      const candidates: Array<{
        readonly api: StandaloneIssueTrackerApi;
        readonly accountId: IssueTrackerAccountId | null;
      }> = [];
      for (const api of standalone) {
        for (const accountId of accountIdsForTracker(savedAccounts, api.kind)) {
          candidates.push({ api, accountId });
        }
      }

      const results = yield* Effect.forEach(
        candidates,
        ({ api, accountId }) =>
          Effect.gen(function* () {
            const stored = yield* secrets
              .get(issueTrackerSecretName(api.kind, accountId))
              .pipe(Effect.orElseSucceed(() => Option.none<Uint8Array>()));
            if (Option.isNone(stored)) {
              return {
                scopes: [] as ConnectedStandaloneScope[],
                error: null as ConnectedProbeError | null,
              };
            }
            const credentialText = decoder.decode(stored.value);
            const credential = decodeIssueTrackerCredential(stored.value);
            const probed = yield* Cache.get(
              probeCache,
              new ProbeKey(api.kind, accountId, credentialText, api, credential),
            ).pipe(Effect.result);
            if (probed._tag === "Failure") {
              return {
                scopes: [] as ConnectedStandaloneScope[],
                error: {
                  tracker: api.kind,
                  host: api.standalone.host,
                  accountId,
                  message: IssueService.trackerDetail(probed.failure),
                } satisfies ConnectedProbeError,
              };
            }
            const boundApi = asIssueTrackerAccount(api, accountId);
            return {
              scopes: probed.success.scopes.map((scope) => ({
                tracker: api.kind,
                host: api.standalone.host,
                accountId,
                scope: scope.key,
                workspace: probed.success.workspace,
                api: boundApi,
                standaloneApi: api,
              })),
              error: null as ConnectedProbeError | null,
            };
          }),
        { concurrency: SCOPE_CONCURRENCY },
      );

      const scopes: ConnectedStandaloneScope[] = [];
      const errors: ConnectedProbeError[] = [];
      for (const result of results) {
        for (const scope of result.scopes) scopes.push(scope);
        if (result.error !== null) errors.push(result.error);
      }
      return { scopes, errors };
    });

    const projectBinding: HaloConnectedTrackers["projectBinding"] = (projectId) =>
      bindings.list(projectId).pipe(
        Effect.map((map) => map.get(projectId)),
        Effect.orElseSucceed(() => undefined),
      );

    const standaloneDescriptor: HaloConnectedTrackers["standaloneDescriptor"] = (tracker) =>
      registry
        .get(tracker)
        .pipe(Effect.map((api) => (api !== null && isStandaloneIssueTracker(api) ? api : null)));

    const listConnectedIssues: HaloConnectedTrackers["listConnectedIssues"] = Effect.fn(
      "haloConnectedTrackers.listConnectedIssues",
    )(function* (input) {
      const uniqueScopes = new Map<string, ConnectedStandaloneScope>();
      for (const scope of input.scopes) {
        const key = scopeCursorKey(scope);
        if (!uniqueScopes.has(key)) uniqueScopes.set(key, scope);
      }

      const issues: IssueEntry[] = [];
      const nextCursors: Record<string, string> = {};
      const errors: Array<{ readonly projectId: ProjectId; readonly message: string }> = [];

      yield* Effect.forEach(
        uniqueScopes.entries(),
        ([cursorKey, scope]) =>
          Effect.gen(function* () {
            if (input.cursors !== undefined && input.cursors[cursorKey] === undefined) return;
            const cursor = input.cursors?.[cursorKey];
            const page = yield* scope.api
              .listIssues({
                involvement: "all",
                cwd: input.workspaceRoot,
                host: scope.host,
                scope: scope.scope,
                state: input.state,
                limit: input.limit,
                query: input.query,
                sort: "updated",
                cursor,
              })
              .pipe(Effect.result);
            if (page._tag === "Failure") {
              if (cursor !== undefined) nextCursors[cursorKey] = cursor;
              errors.push({
                projectId: input.projectId,
                message: IssueService.trackerDetail(page.failure),
              });
              return;
            }
            for (const item of page.success.items) {
              issues.push({
                projectId: input.projectId,
                tracker: scope.tracker,
                host: scope.host,
                scope: scope.scope,
                key: item.key,
                url: item.url,
                displayKey: item.displayKey,
                title: item.title,
                state: item.state,
                author: item.author?.login ?? null,
                assignees: item.assignees.map((actor) => actor.login),
                labels: item.labels.map((label) => label.name),
                updatedAt: item.updatedAt,
                commentCount: item.commentCount,
              });
            }
            if (page.success.nextCursor !== null) {
              nextCursors[cursorKey] = page.success.nextCursor;
            }
          }),
        { concurrency: SCOPE_CONCURRENCY, discard: true },
      );

      return { issues, nextCursors, errors };
    });

    const matchScopeByKey: HaloConnectedTrackers["matchScopeByKey"] = Effect.fn(
      "haloConnectedTrackers.matchScopeByKey",
    )(function* (key, tracker) {
      const prefix = extractStandaloneKeyPrefix(key);
      if (prefix === null) return null;
      const { scopes } = yield* connectedScopes(tracker);
      const needle = prefix.toLowerCase();
      return scopes.find((scope) => scope.scope.toLowerCase() === needle) ?? null;
    });

    const matchScopeByName: HaloConnectedTrackers["matchScopeByName"] = Effect.fn(
      "haloConnectedTrackers.matchScopeByName",
    )(function* (scopeName, tracker, excludeTracker) {
      const { scopes } = yield* connectedScopes(tracker);
      const needle = scopeName.trim().toLowerCase();
      return (
        scopes.find(
          (scope) =>
            (excludeTracker === undefined || scope.tracker !== excludeTracker) &&
            scope.scope.toLowerCase() === needle,
        ) ?? null
      );
    });

    const firstScope: HaloConnectedTrackers["firstScope"] = Effect.fn(
      "haloConnectedTrackers.firstScope",
    )(function* (tracker) {
      const { scopes } = yield* connectedScopes(tracker);
      return scopes[0] ?? null;
    });

    const resolveStandaloneUrl: HaloConnectedTrackers["resolveStandaloneUrl"] = Effect.fn(
      "haloConnectedTrackers.resolveStandaloneUrl",
    )(function* (url, projectId, workspaceRoot, projectTitle) {
      const parsed = parseUrl(url);
      if (parsed === null) return null;
      const standalone = yield* registry.standalone;
      let matched: {
        readonly api: StandaloneIssueTrackerApi;
        readonly link: {
          readonly host: string;
          readonly workspace: string;
          readonly scope: string;
          readonly key: string;
        };
      } | null = null;
      for (const api of standalone) {
        const link = api.parseIssueUrl(parsed);
        if (link !== null) {
          matched = { api, link };
          break;
        }
      }
      if (matched === null) return null;

      const savedAccounts = yield* bindings.listAccounts.pipe(Effect.orElseSucceed(() => []));
      const accountIds = accountIdsForTracker(savedAccounts, matched.api.kind);
      const storedAccounts = (yield* Effect.forEach(
        accountIds,
        (accountId) =>
          secrets.get(issueTrackerSecretName(matched.api.kind, accountId)).pipe(
            Effect.orElseSucceed(() => Option.none<Uint8Array>()),
            Effect.map((stored) =>
              Option.isNone(stored)
                ? null
                : { accountId, credentialText: decoder.decode(stored.value) },
            ),
          ),
        { concurrency: SCOPE_CONCURRENCY },
      )).filter((entry): entry is NonNullable<typeof entry> => entry !== null);

      if (storedAccounts.length === 0) return null;

      // Try accounts whose probed workspace already matches the URL first, then unprobed accounts
      // concurrently, and only fall back to mismatched workspaces if nothing matched yet.
      const matchingWorkspace: Array<IssueTrackerAccountId | null> = [];
      const unknownWorkspace: Array<IssueTrackerAccountId | null> = [];
      const otherWorkspace: Array<IssueTrackerAccountId | null> = [];
      for (const { accountId, credentialText } of storedAccounts) {
        const key = workspaceCacheKey(matched.api.kind, accountId, credentialText);
        if (!knownWorkspaces.has(key)) {
          unknownWorkspace.push(accountId);
        } else if (knownWorkspaces.get(key) === matched.link.workspace) {
          matchingWorkspace.push(accountId);
        } else {
          otherWorkspace.push(accountId);
        }
      }

      // Runs inside resolveStandaloneUrl's span.
      const tryAccount = Effect.fnUntraced(function* (accountId: IssueTrackerAccountId | null) {
        const accountApi = asIssueTrackerAccount(matched.api, accountId);
        const read = yield* accountApi
          .getIssue({
            cwd: workspaceRoot,
            host: matched.api.standalone.host,
            scope: matched.link.scope,
            key: matched.link.key,
          })
          .pipe(Effect.result);
        if (read._tag === "Failure") return null;
        const canonicalUrl = parseUrl(read.success.url);
        const canonical = canonicalUrl === null ? null : matched.api.parseIssueUrl(canonicalUrl);
        if (canonical !== null && canonical.workspace === matched.link.workspace) {
          const target: ConnectedStandaloneTarget = {
            projectId,
            tracker: matched.api.kind,
            host: matched.api.standalone.host,
            scope: matched.link.scope,
            key: matched.link.key,
            url,
            writable: true,
            accountId,
            standaloneApi: accountApi,
          };
          return {
            ...target,
            issue: toIssueDetail(target, projectTitle, read.success),
          } satisfies ResolvedConnectedUrl;
        }
        return null;
      });

      for (const tier of [matchingWorkspace, unknownWorkspace, otherWorkspace]) {
        if (tier.length === 0) continue;
        const attempts = yield* Effect.forEach(tier, tryAccount, {
          concurrency: SCOPE_CONCURRENCY,
        });
        const hit = attempts.find((result) => result !== null);
        if (hit !== undefined) return hit;
      }
      return null;
    });

    return {
      enabled: true,
      connectedScopes,
      projectBinding,
      standaloneDescriptor,
      listConnectedIssues,
      matchScopeByKey,
      matchScopeByName,
      firstScope,
      resolveStandaloneUrl,
    };
  },
);
