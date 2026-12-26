import {
  EnvironmentId,
  EventId,
  MessageId,
  ProjectId,
  RunId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import { IssueTrackerKind, type IssueCapabilities } from "@t3tools/contracts/issue";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { SourceControlProviderKind } from "@t3tools/contracts/sourceControl";
import type { OrchestrationProjectShell } from "@t3tools/contracts/orchestrationProject";
import type { OrchestrationV2DomainEvent } from "@t3tools/contracts/orchestrationV2";
import { describe, expect, it } from "@effect/vitest";
import {
  IssueTrackerError,
  type IssueTrackerApi,
  type StandaloneIssueTrackerApi,
  type TrackerIssueDetail,
  type TrackerIssueSummary,
} from "@t3tools/source-control-core/server/IssueTracker";
import * as IssueTrackerHost from "@t3tools/source-control-core/server/IssueTrackerHost";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import type * as Tool from "effect/ai/Tool";

import * as McpToolkitSupport from "../../../../testkit/McpToolkitSupport.ts";
import * as ServerSecretStore from "../../../auth/ServerSecretStore.ts";
import * as IssueService from "../../../issue/IssueService.ts";
import * as IssueTrackerConnections from "../../../issue/IssueTrackerConnections.ts";
import * as IssueTrackerRegistry from "../../../issue/IssueTrackerRegistry.ts";
import * as EventSink from "../../../orchestration-v2/EventSink.ts";
import * as ProjectStore from "../../../orchestration-v2/ProjectStore.ts";
import * as ThreadIssueService from "../../../orchestration-v2/ThreadIssueService.ts";
import * as IssueTrackerBindings from "../../../persistence/IssueTrackerBindings.ts";
import * as ProjectService from "../../../project/ProjectService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { idleThreadProjection, liveThreadShell } from "../../McpToolAccess.testkit.ts";
import * as IssuesHandlers from "./handlers.ts";
import { makeHaloConnectedTrackers } from "./haloConnectedTrackers.halo.ts";
import { IssuesToolkit } from "./tools.ts";

const ENVIRONMENT_ID = EnvironmentId.make("environment-1");
const PROJECT_ID = ProjectId.make("project-1");
const THREAD_ID = ThreadId.make("thread-1");
const RUN_ID = RunId.make("run-1");
const GITHUB = IssueTrackerKind.make("github");
const LINEAR = IssueTrackerKind.make("linear");

const capabilities: IssueCapabilities = {
  create: true,
  edit: true,
  comment: true,
  labels: true,
  assignees: true,
  reactions: false,
  templates: false,
  linkedPullRequests: true,
  events: true,
  search: true,
};

const invocation = (): McpInvocationContext.McpInvocationScope => ({
  environmentId: ENVIRONMENT_ID,
  requestNamespace: "provider-session-1",
  thread: {
    threadId: THREAD_ID,
    providerSessionId: "provider-session-1",
    providerInstanceId: ProviderInstanceId.make("codex"),
  },
  client: undefined,
  capabilities: new Set(["issues"]),
  issuedAt: 1,
});

const githubProject: OrchestrationProjectShell = {
  id: PROJECT_ID,
  title: "Halo",
  workspaceRoot: "/workspace/halo",
  defaultModelSelection: null,
  scripts: [],
  repositoryIdentity: {
    canonicalKey: "github.com/pingdotgg/t3code",
    locator: {
      source: "git-remote",
      remoteName: "origin",
      remoteUrl: "git@github.com:pingdotgg/t3code.git",
    },
    provider: SourceControlProviderKind.make("github"),
    displayName: "pingdotgg/t3code",
    owner: "pingdotgg",
    name: "t3code",
  },
  createdAt: "2026-08-01T00:00:00.000Z",
  updatedAt: "2026-08-01T00:00:00.000Z",
};

const localProject: OrchestrationProjectShell = {
  ...githubProject,
  title: "Local Notes",
  workspaceRoot: "/workspace/local-notes",
  repositoryIdentity: null,
};

const makeSummary = (overrides: Partial<TrackerIssueSummary>): TrackerIssueSummary => ({
  key: "HAL-7",
  displayKey: "HAL-7",
  title: "Connected Linear issue",
  url: "https://linear.app/columbuslabs/issue/HAL-7/connected-linear-issue",
  author: { login: "zach", name: null, avatarUrl: null },
  state: { category: "open", name: "Todo" },
  createdAt: "2026-08-01T00:00:00.000Z",
  updatedAt: "2026-08-02T12:00:00.000Z",
  closedAt: null,
  assignees: [],
  labels: [],
  commentCount: 0,
  ...overrides,
});

const makeDetail = (overrides: Partial<TrackerIssueDetail>): TrackerIssueDetail => ({
  ...makeSummary(overrides),
  body: "Issue body",
  viewer: "zach",
  viewerPermissions: { setState: true, comment: true, edit: true, labels: true, assignees: true },
  states: [
    { category: "open", name: "Todo" },
    { category: "closed", name: "Done" },
  ],
  reactions: [],
  comments: [],
  commentsCursor: null,
  events: [],
  linkedPullRequests: [],
  ...overrides,
});

interface RecordedCall {
  readonly tracker: string;
  readonly op: string;
  readonly scope?: string;
  readonly key?: string;
  readonly accountId: string | null;
  readonly body?: string;
  readonly state?: string;
  readonly title?: string;
}

const makeHarness = Effect.fn("makeHaloConnectedTrackersHarness")(function* (options: {
  readonly project?: OrchestrationProjectShell;
  readonly scopesByToken?: Readonly<Record<string, ReadonlyArray<{ key: string; name: string }>>>;
  readonly issuesByScope?: Readonly<Record<string, ReadonlyArray<TrackerIssueSummary>>>;
  readonly connectFirst?: string;
  readonly connectAdded?: string;
  readonly bind?: { readonly scope: string; readonly additionalScopes?: ReadonlyArray<string> };
}) {
  const project = options.project ?? githubProject;
  const calls = yield* Ref.make<ReadonlyArray<RecordedCall>>([]);
  const probeCalls = yield* Ref.make<ReadonlyArray<string>>([]);
  const record = (entry: RecordedCall) => Ref.update(calls, (list) => [...list, entry]);

  const github: IssueTrackerApi = {
    kind: GITHUB,
    capabilities,
    getViewer: () => Effect.succeed("octocat"),
    listIssues: ({ scope }) =>
      record({ tracker: "github", op: "listIssues", scope, accountId: null }).pipe(
        Effect.as({
          items: [
            makeSummary({
              key: "101",
              displayKey: "#101",
              title: "Upstream GitHub issue",
              url: "https://github.com/pingdotgg/t3code/issues/101",
              updatedAt: "2026-08-02T10:00:00.000Z",
            }),
          ],
          nextCursor: null,
        }),
      ),
    getIssue: ({ scope, key }) =>
      record({ tracker: "github", op: "getIssue", scope, key, accountId: null }).pipe(
        Effect.as(
          makeDetail({
            key,
            displayKey: `#${key}`,
            title: "Upstream GitHub issue",
            url: `https://github.com/pingdotgg/t3code/issues/${key}`,
          }),
        ),
      ),
    getComments: () => Effect.succeed({ comments: [], nextCursor: null }),
    create: ({ scope, title }) =>
      record({ tracker: "github", op: "create", scope, accountId: null, title }).pipe(
        Effect.as({
          key: "202",
          displayKey: "#202",
          url: `https://github.com/${scope}/issues/202`,
        }),
      ),
  };

  const linear: StandaloneIssueTrackerApi = {
    kind: LINEAR,
    capabilities,
    standalone: {
      tracker: LINEAR,
      displayName: "Linear",
      host: "linear.app",
      scopeNoun: "team",
      credential: { label: "Personal API key", helpUrl: null },
    },
    parseIssueUrl: (url) => {
      const match = /^\/([^/]+)\/issue\/(([A-Za-z][A-Za-z0-9]*)-[1-9]\d*)(?:\/|$)/.exec(
        url.pathname,
      );
      if (url.hostname !== "linear.app" || match === null) return null;
      return {
        host: "linear.app",
        workspace: match[1]!,
        scope: match[3]!,
        key: match[2]!.toUpperCase(),
      };
    },
    probeCredential: ({ token }) =>
      Ref.update(probeCalls, (tokens) => [...tokens, token]).pipe(
        Effect.flatMap(() => {
          const scopes = options.scopesByToken?.[token];
          if (scopes === undefined) {
            return Effect.fail(
              new IssueTrackerError({
                tracker: LINEAR,
                operation: "probeCredential",
                reason: "unauthenticated",
                detail: "Linear rejected the API key.",
              }),
            );
          }
          return Effect.succeed({
            account: `user-${token}`,
            workspace: token === "sec-token" ? "secondary" : "columbuslabs",
            scopes,
          });
        }),
      ),
    getViewer: () => Effect.succeed("zach"),
    listIssues: ({ scope }) =>
      Effect.flatMap(IssueTrackerHost.IssueTrackerAccount, (accountId) =>
        record({ tracker: "linear", op: "listIssues", scope, accountId }).pipe(
          Effect.as({
            items: options.issuesByScope?.[scope] ?? [
              makeSummary({
                key: `${scope}-7`,
                displayKey: `${scope}-7`,
                title: `Linear ${scope} issue`,
                url: `https://linear.app/columbuslabs/issue/${scope}-7/linear-issue`,
              }),
            ],
            nextCursor: null,
          }),
        ),
      ),
    getIssue: ({ scope, key }) =>
      Effect.flatMap(IssueTrackerHost.IssueTrackerAccount, (accountId) =>
        record({ tracker: "linear", op: "getIssue", scope, key, accountId }).pipe(
          Effect.as(
            makeDetail({
              key: key.toUpperCase(),
              displayKey: key.toUpperCase(),
              title: `Linear ${key.toUpperCase()}`,
              url: `https://linear.app/${accountId === null ? "columbuslabs" : "secondary"}/issue/${key.toUpperCase()}/item`,
            }),
          ),
        ),
      ),
    getComments: () => Effect.succeed({ comments: [], nextCursor: null }),
    comment: ({ scope, key, body }) =>
      Effect.flatMap(IssueTrackerHost.IssueTrackerAccount, (accountId) =>
        record({ tracker: "linear", op: "comment", scope, key, accountId, body }),
      ),
    setState: ({ scope, key, state }) =>
      Effect.flatMap(IssueTrackerHost.IssueTrackerAccount, (accountId) =>
        record({ tracker: "linear", op: "setState", scope, key, accountId, state }),
      ),
    create: ({ scope, title }) =>
      Effect.flatMap(IssueTrackerHost.IssueTrackerAccount, (accountId) =>
        record({ tracker: "linear", op: "create", scope, accountId, title }).pipe(
          Effect.as({
            key: `${scope}-99`,
            displayKey: `${scope}-99`,
            url: `https://linear.app/columbuslabs/issue/${scope}-99/new`,
          }),
        ),
      ),
  };

  const layerBase = McpToolkitSupport.makeMcpTestBaseLayer({
    prefix: "t3-halo-connected-trackers-",
    name: "halo-connected-trackers",
    environmentDescriptor: {
      environmentId: ENVIRONMENT_ID,
      label: "Test",
      platform: { os: "linux", arch: "x64" },
      serverVersion: "0.0.0",
      capabilities: { repositoryIdentity: false },
    },
  });
  const layerSeed = Layer.effectDiscard(
    Effect.gen(function* () {
      const projectStore = yield* ProjectStore.ProjectStoreV2;
      yield* projectStore.apply({
        sequence: 1,
        eventId: EventId.make("seed:project:halo"),
        aggregateKind: "project",
        aggregateId: PROJECT_ID,
        occurredAt: project.createdAt,
        commandId: null,
        causationEventId: null,
        correlationId: null,
        metadata: {},
        type: "project.created",
        payload: {
          projectId: PROJECT_ID,
          title: project.title,
          workspaceRoot: project.workspaceRoot,
          defaultModelSelection: null,
          scripts: [],
          createdAt: project.createdAt,
          updatedAt: project.updatedAt,
        },
      });
      const eventSink = yield* EventSink.EventSinkV2;
      const shell = { ...liveThreadShell(THREAD_ID), projectId: PROJECT_ID };
      const events: ReadonlyArray<OrchestrationV2DomainEvent> = [
        {
          id: EventId.make("seed:thread:halo"),
          type: "thread.created",
          threadId: THREAD_ID,
          occurredAt: DateTime.makeUnsafe(0),
          payload: idleThreadProjection(shell).thread,
        },
        {
          id: EventId.make("seed:run:halo"),
          type: "run.created",
          threadId: THREAD_ID,
          runId: RUN_ID,
          occurredAt: DateTime.makeUnsafe(0),
          payload: {
            id: RUN_ID,
            threadId: THREAD_ID,
            ordinal: 1,
            providerInstanceId: ProviderInstanceId.make("codex"),
            modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5" },
            providerThreadId: null,
            userMessageId: MessageId.make("msg:halo:1"),
            rootNodeId: null,
            activeAttemptId: null,
            status: "running",
            requestedAt: DateTime.makeUnsafe(0),
            startedAt: null,
            completedAt: null,
            checkpointId: null,
            contextHandoffId: null,
          },
        },
      ];
      yield* eventSink.write({ events });
    }),
  );

  const layerSecrets = ServerSecretStore.layer.pipe(Layer.provideMerge(layerBase));
  const layerBindings = IssueTrackerBindings.layer.pipe(Layer.provideMerge(layerSecrets));
  const layerRegistry = Layer.succeed(
    IssueTrackerRegistry.IssueTrackerRegistry,
    IssueTrackerRegistry.fromTrackers([github, linear]),
  );
  const layerWithRegistry = Layer.merge(layerBindings, layerRegistry);
  const layerSupport = layerSeed.pipe(Layer.provideMerge(layerWithRegistry));
  const layerProjects = Layer.merge(
    layerSupport,
    Layer.effect(
      ProjectService.ProjectService,
      Effect.map(ProjectService.ProjectService, (real) =>
        ProjectService.ProjectService.of({
          ...real,
          getShell: (id) =>
            Effect.succeed(id === PROJECT_ID ? Option.some(project) : Option.none()),
          listShells: () => Effect.succeed([project]),
        }),
      ),
    ).pipe(Layer.provide(layerSupport)),
  );
  const layerIssues = Layer.merge(IssueService.layer, IssueTrackerConnections.layer).pipe(
    Layer.provideMerge(layerProjects),
  );
  const layerThreadIssues = ThreadIssueService.layer.pipe(Layer.provideMerge(layerIssues));
  const built = yield* Layer.build(
    McpToolAccess.HandlersLayer.layer(IssuesHandlers.layer).pipe(
      Layer.provideMerge(layerThreadIssues),
    ),
  );

  const connections = yield* IssueTrackerConnections.IssueTrackerConnections.pipe(
    Effect.provideContext(built),
  );
  const secrets = yield* ServerSecretStore.ServerSecretStore.pipe(Effect.provideContext(built));
  if (options.connectFirst !== undefined) {
    yield* connections.connect({ tracker: LINEAR, token: options.connectFirst });
  }
  let addedAccountId: string | undefined;
  if (options.connectAdded !== undefined) {
    const added = yield* connections.connect({
      tracker: LINEAR,
      token: options.connectAdded,
      addAccount: true,
    });
    addedAccountId = added.accountId;
  }
  if (options.bind !== undefined) {
    yield* connections.bindProject({
      projectId: PROJECT_ID,
      binding: {
        tracker: LINEAR,
        scope: options.bind.scope,
        ...(options.bind.additionalScopes === undefined
          ? {}
          : { additionalScopes: options.bind.additionalScopes }),
      },
    });
  }
  yield* Ref.set(probeCalls, []);
  yield* Ref.set(calls, []);

  const toolkit = yield* IssuesToolkit.pipe(Effect.provideContext(built));
  const call = <Name extends keyof typeof IssuesToolkit.tools>(
    name: Name,
    params: Parameters<typeof toolkit.handle<Name>>[1],
  ) =>
    toolkit.handle(name, params).pipe(
      Stream.unwrap,
      Stream.runCollect,
      Effect.map(
        (chunk) => chunk.at(-1)!.result as Tool.Success<(typeof IssuesToolkit.tools)[Name]>,
      ),
      Effect.provideService(McpInvocationContext.McpInvocationContext, invocation()),
      Effect.provideContext(built),
    );

  return {
    calls,
    probeCalls,
    call,
    secrets,
    addedAccountId,
    connected: makeHaloConnectedTrackers.pipe(Effect.provideContext(built)),
  };
});

describe("Halo connected standalone trackers", () => {
  it.effect(
    "lists, reads, comments, updates state, links, and creates on an unbound connected Linear first account",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const harness = yield* makeHarness({
            connectFirst: "primary-token",
            scopesByToken: { "primary-token": [{ key: "HAL", name: "Halo" }] },
          });

          const all = yield* harness.call("list_issues", {});
          expect(all.issues.map((issue) => `${issue.tracker}:${issue.displayKey}`)).toEqual([
            "linear:HAL-7",
            "github:#101",
          ]);

          yield* Ref.set(harness.calls, []);
          const onlyLinear = yield* harness.call("list_issues", { tracker: LINEAR });
          expect(onlyLinear.issues.map((issue) => issue.displayKey)).toEqual(["HAL-7"]);
          expect((yield* Ref.get(harness.calls)).every((entry) => entry.tracker === "linear")).toBe(
            true,
          );

          yield* Ref.set(harness.calls, []);
          const onlyGithub = yield* harness.call("list_issues", { tracker: GITHUB });
          expect(onlyGithub.issues.map((issue) => issue.displayKey)).toEqual(["#101"]);
          expect((yield* Ref.get(harness.calls)).every((entry) => entry.tracker === "github")).toBe(
            true,
          );

          const read = yield* harness.call("read_issue", { key: "HAL-7" });
          expect(read).toMatchObject({
            tracker: "linear",
            scope: "HAL",
            key: "HAL-7",
            writable: true,
          });

          yield* harness.call("comment_on_issue", { key: "HAL-7", body: "Fixed" });
          yield* harness.call("set_issue_state", { key: "HAL-7", state: "Done" });
          const linked = yield* harness.call("link_issue", { key: "HAL-7" });
          expect(linked).toMatchObject({
            tracker: "linear",
            scope: "HAL",
            key: "HAL-7",
            alreadyLinked: false,
          });

          const createdLinear = yield* harness.call("create_issue", {
            tracker: LINEAR,
            title: "New task",
          });
          expect(createdLinear).toMatchObject({ tracker: "linear", scope: "HAL", key: "HAL-99" });

          const createdScoped = yield* harness.call("create_issue", {
            scope: "HAL",
            title: "Scoped task",
          });
          expect(createdScoped).toMatchObject({ tracker: "linear", scope: "HAL", key: "HAL-99" });

          const recorded = yield* Ref.get(harness.calls);
          expect(recorded).toContainEqual({
            tracker: "linear",
            op: "comment",
            scope: "HAL",
            key: "HAL-7",
            accountId: null,
            body: "Fixed",
          });
          expect(recorded).toContainEqual({
            tracker: "linear",
            op: "setState",
            scope: "HAL",
            key: "HAL-7",
            accountId: null,
            state: "Done",
          });
        }),
      ),
  );

  it.effect("lists Linear issues for a local project with no git remote", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const harness = yield* makeHarness({
          project: localProject,
          connectFirst: "primary-token",
          scopesByToken: { "primary-token": [{ key: "HAL", name: "Halo" }] },
        });

        const all = yield* harness.call("list_issues", {});
        expect(all.issues.map((issue) => issue.displayKey)).toEqual(["HAL-7"]);

        const onlyLinear = yield* harness.call("list_issues", { tracker: LINEAR });
        expect(onlyLinear.issues.map((issue) => issue.displayKey)).toEqual(["HAL-7"]);
      }),
    ),
  );

  it.effect("respects an explicit binding instead of pulling in unbound teams", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const harness = yield* makeHarness({
          connectFirst: "primary-token",
          scopesByToken: {
            "primary-token": [
              { key: "ENG", name: "Engineering" },
              { key: "OPS", name: "Operations" },
            ],
          },
          bind: { scope: "ENG" },
        });

        const all = yield* harness.call("list_issues", {});
        expect(all.issues.map((issue) => `${issue.tracker}:${issue.scope}`)).toEqual([
          "linear:ENG",
          "github:pingdotgg/t3code",
        ]);

        const onlyLinear = yield* harness.call("list_issues", { tracker: LINEAR });
        expect(onlyLinear.issues.map((issue) => issue.scope)).toEqual(["ENG"]);
      }),
    ),
  );

  it.effect("routes unbound secondary account reads and writes with IssueTrackerAccount", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const harness = yield* makeHarness({
          connectAdded: "sec-token",
          scopesByToken: { "sec-token": [{ key: "SEC", name: "Secondary" }] },
        });
        expect(harness.addedAccountId).toBeDefined();

        const listed = yield* harness.call("list_issues", { tracker: LINEAR });
        expect(listed.issues.map((issue) => issue.displayKey)).toEqual(["SEC-7"]);

        const read = yield* harness.call("read_issue", { key: "SEC-1" });
        expect(read).toMatchObject({ tracker: "linear", scope: "SEC", key: "SEC-1" });

        const byUrl = yield* harness.call("read_issue", {
          url: "https://linear.app/secondary/issue/SEC-2/item",
        });
        expect(byUrl).toMatchObject({ tracker: "linear", scope: "SEC", key: "SEC-2" });

        yield* harness.call("comment_on_issue", { key: "SEC-1", body: "On secondary" });
        yield* harness.call("set_issue_state", { key: "SEC-1", state: "Done" });
        const created = yield* harness.call("create_issue", {
          tracker: LINEAR,
          title: "Secondary task",
        });
        expect(created).toMatchObject({ tracker: "linear", scope: "SEC", key: "SEC-99" });

        const recorded = yield* Ref.get(harness.calls);
        for (const op of ["listIssues", "getIssue", "comment", "setState", "create"] as const) {
          expect(
            recorded.some((entry) => entry.op === op && entry.accountId === harness.addedAccountId),
          ).toBe(true);
        }
      }),
    ),
  );

  it.effect("caches credential probes and invalidates when the secret changes or is removed", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const harness = yield* makeHarness({
          connectFirst: "primary-token",
          scopesByToken: {
            "primary-token": [{ key: "HAL", name: "Halo" }],
            "rotated-token": [{ key: "ROT", name: "Rotated" }],
          },
        });

        yield* harness.call("list_issues", { tracker: LINEAR });
        yield* harness.call("list_issues", { tracker: LINEAR });
        expect(yield* Ref.get(harness.probeCalls)).toEqual(["primary-token"]);

        const encoder = new TextEncoder();
        yield* harness.secrets.set("issue-tracker-bGluZWFy-token", encoder.encode("rotated-token"));
        const rotated = yield* harness.call("list_issues", { tracker: LINEAR });
        expect(rotated.issues.map((issue) => issue.scope)).toEqual(["ROT"]);
        expect(yield* Ref.get(harness.probeCalls)).toEqual(["primary-token", "rotated-token"]);

        yield* harness.secrets.remove("issue-tracker-bGluZWFy-token");
        const removed = yield* harness.call("list_issues", { tracker: LINEAR });
        expect(removed.issues).toEqual([]);
        expect(removed.errors[0]?.message).toContain("linear is not connected");
        expect(yield* Ref.get(harness.probeCalls)).toEqual(["primary-token", "rotated-token"]);
      }),
    ),
  );

  it.effect(
    "returns empty issues with an error and zero network calls when Linear is not connected",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const harness = yield* makeHarness({});
          const result = yield* harness.call("list_issues", { tracker: LINEAR });
          expect(result.issues).toEqual([]);
          expect(result.errors).toEqual([
            { projectId: PROJECT_ID, message: "linear is not connected on this server." },
          ]);
          expect(yield* Ref.get(harness.calls)).toEqual([]);
          expect(yield* Ref.get(harness.probeCalls)).toEqual([]);
        }),
      ),
  );

  it.effect(
    "targets GitHub cleanly on a Linear-bound project when tracker: github is requested",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const harness = yield* makeHarness({
            connectFirst: "primary-token",
            bind: { scope: "ENG" },
            scopesByToken: {
              "primary-token": [{ key: "ENG", name: "Engineering" }],
            },
          });

          const githubOnly = yield* harness.call("list_issues", { tracker: GITHUB });
          expect(githubOnly.issues.map((issue) => [issue.tracker, issue.key])).toEqual([
            ["github", "101"],
          ]);
          const listCalls = (yield* Ref.get(harness.calls)).filter((c) => c.op === "listIssues");
          expect(listCalls.map((c) => c.tracker)).toEqual(["github"]);

          const created = yield* harness.call("create_issue", {
            tracker: GITHUB,
            title: "GitHub issue on Linear-bound repo",
          });
          expect(created).toMatchObject({
            tracker: "github",
            scope: "pingdotgg/t3code",
            key: "202",
          });
        }),
      ),
  );

  it.effect(
    "short-caches failed credential probes and invalidates immediately when the secret changes",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const harness = yield* makeHarness({
            connectFirst: "primary-token",
            scopesByToken: {
              "primary-token": [{ key: "HAL", name: "Halo" }],
              "fixed-token": [{ key: "FIX", name: "Fixed" }],
            },
          });
          const encoder = new TextEncoder();
          yield* harness.secrets.set("issue-tracker-bGluZWFy-token", encoder.encode("bad-token"));

          const first = yield* harness.call("list_issues", { tracker: LINEAR });
          const second = yield* harness.call("list_issues", { tracker: LINEAR });
          expect(first.issues).toEqual([]);
          expect(second.issues).toEqual([]);
          expect(first.errors[0]?.message).toContain("Linear rejected the API key");
          // Second call hits the short negative cache instead of re-probing the broken credential.
          expect(yield* Ref.get(harness.probeCalls)).toEqual(["bad-token"]);

          // Updating the secret changes ProbeKey and misses immediately.
          yield* harness.secrets.set("issue-tracker-bGluZWFy-token", encoder.encode("fixed-token"));
          const recovered = yield* harness.call("list_issues", { tracker: LINEAR });
          expect(recovered.issues.map((issue) => issue.scope)).toEqual(["FIX"]);
          expect(yield* Ref.get(harness.probeCalls)).toEqual(["bad-token", "fixed-token"]);
        }),
      ),
  );

  it.effect(
    "targets the matching workspace account directly in resolveStandaloneUrl when cached",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const harness = yield* makeHarness({
            connectFirst: "primary-token",
            connectAdded: "sec-token",
            scopesByToken: {
              "primary-token": [{ key: "HAL", name: "Halo" }],
              "sec-token": [{ key: "SEC", name: "Secondary" }],
            },
          });

          const connected = yield* harness.connected;
          const primary = yield* connected.resolveStandaloneUrl(
            "https://linear.app/columbuslabs/issue/HAL-7/item",
            PROJECT_ID,
            githubProject.workspaceRoot,
            githubProject.title,
          );
          expect(primary?.accountId).toBeNull();
          expect((yield* Ref.get(harness.calls)).map((call) => call.accountId)).toEqual([null]);

          // Warm the probe cache so both accounts' workspaces are known.
          yield* harness.call("list_issues", { tracker: LINEAR });
          yield* Ref.set(harness.calls, []);

          const byUrl = yield* harness.call("read_issue", {
            url: "https://linear.app/secondary/issue/SEC-2/item",
          });
          expect(byUrl).toMatchObject({ tracker: "linear", scope: "SEC", key: "SEC-2" });
          const getCalls = (yield* Ref.get(harness.calls)).filter((c) => c.op === "getIssue");
          // Upstream IssueService tries the primary account once; resolveStandaloneUrl then goes
          // straight to the matching secondary workspace without re-querying primary a second time.
          expect(getCalls.filter((c) => c.accountId === null)).toHaveLength(1);
          expect(getCalls.filter((c) => c.accountId === harness.addedAccountId)).toHaveLength(1);
        }),
      ),
  );
});
