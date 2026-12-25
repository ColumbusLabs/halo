import { RemoteEnvironmentAuthorization } from "@t3tools/client-runtime/authorization";
import type { PreparedConnection } from "@t3tools/client-runtime/connection";
import { ManagedRelay } from "@t3tools/client-runtime/relay";
import { layerRemoteHttpClient } from "@t3tools/client-runtime/rpc";
import {
  executeAuthenticatedEnvironmentHttpRequest,
  type EnvironmentHttpAuthHeaders,
} from "@t3tools/client-runtime/state/environmentHttpAuth";
import { EnvironmentHttpCommonError } from "@t3tools/contracts/environmentHttp";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";

import { connectionAtomRuntime } from "../../connection/runtime";
import { readDesktopPrimaryBearerToken } from "../../environments/primary/desktopAuth";
import { resolvePrimaryEnvironmentHttpUrl } from "../../environments/primary/target";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { readPreparedConnection } from "../../state/session";

export const HALO_LINEAR_GRAPHQL_PATH = "/api/halo/linear/graphql";
export const HALO_LINEAR_STATUS_PATH = "/api/halo/linear/status";

const named = Schema.Struct({ id: Schema.String, name: Schema.String });
const team = Schema.Struct({ ...named.fields, key: Schema.String });
const workflow = Schema.Struct({
  ...named.fields,
  type: Schema.String,
  color: Schema.String,
  team: named,
  position: Schema.Number,
});
const project = Schema.Struct({
  ...named.fields,
  teams: Schema.Struct({ nodes: Schema.Array(named) }),
});
const label = Schema.Struct({ ...named.fields, team: Schema.NullOr(named) });
const issue = Schema.Struct({
  id: Schema.String,
  identifier: Schema.String,
  title: Schema.String,
  updatedAt: Schema.String,
  priority: Schema.Number,
  team,
  state: workflow,
  project: Schema.NullOr(named),
  assignee: Schema.NullOr(named),
  archivedAt: Schema.NullOr(Schema.String),
});
const detail = Schema.Struct({
  ...issue.fields,
  description: Schema.NullOr(Schema.String),
  labelIds: Schema.Array(Schema.String),
  dueDate: Schema.NullOr(Schema.String),
  url: Schema.String,
});
const comment = Schema.Struct({
  id: Schema.String,
  body: Schema.String,
  createdAt: Schema.String,
  user: Schema.NullOr(named),
});
const viewer = Schema.Struct({ viewer: named, organization: named });
const pageInfo = Schema.Struct({
  hasNextPage: Schema.Boolean,
  endCursor: Schema.NullOr(Schema.String),
});
const page = <T>(node: Schema.Codec<T>) => Schema.Struct({ nodes: Schema.Array(node), pageInfo });
const mutation = Schema.Struct({ result: Schema.Struct({ success: Schema.Boolean }) });
const updateMutation = Schema.Struct({
  result: Schema.Struct({
    success: Schema.Boolean,
    issue: Schema.optional(Schema.NullOr(detail)),
  }),
});
const commentMutation = Schema.Struct({
  result: Schema.Struct({
    success: Schema.Boolean,
    comment: Schema.optional(Schema.NullOr(comment)),
  }),
});
const detailWithCommentsSchema = Schema.Struct({
  issue: Schema.Struct({
    ...detail.fields,
    comments: page(comment),
  }),
});
const workspacePageSchema = Schema.Struct({
  viewer: named,
  organization: named,
  teams: page(team),
  projects: page(project),
  users: page(named),
  workflowStates: page(workflow),
  issueLabels: page(label),
});
const statusPayload = Schema.Struct({ connected: Schema.Boolean });

export type LinearIssue = typeof issue.Type;
export type LinearDetail = typeof detail.Type;
export type LinearComment = typeof comment.Type;
export type LinearChoice = typeof named.Type;
export type LinearPageInfo = typeof pageInfo.Type;
export type LinearIssuePage = {
  readonly nodes: readonly LinearIssue[];
  readonly pageInfo: LinearPageInfo;
};
export type LinearCommentsPage = {
  readonly nodes: readonly LinearComment[];
  readonly pageInfo: LinearPageInfo;
};
export interface LinearWorkspace {
  readonly viewer: LinearChoice;
  readonly organization: LinearChoice;
  readonly teams: readonly (typeof team.Type)[];
  readonly projects: readonly (typeof project.Type)[];
  readonly users: readonly LinearChoice[];
  readonly states: readonly (typeof workflow.Type)[];
  readonly labels: readonly (typeof label.Type)[];
}
export interface LinearClient {
  status: () => Promise<{ readonly connected: boolean }>;
  verify: () => Promise<typeof viewer.Type>;
  workspace: (options?: { readonly force?: boolean }) => Promise<LinearWorkspace>;
  peekWorkspace?: () => LinearWorkspace | null;
  clearCache?: () => void;
  list: (
    filters: LinearFilters,
    search: string,
    after: string | null,
    options?: { readonly force?: boolean },
  ) => Promise<LinearIssuePage>;
  detail: (id: string) => Promise<LinearDetail>;
  comments: (id: string, after?: string | null) => Promise<LinearCommentsPage>;
  detailWithComments?: (id: string) => Promise<{
    readonly detail: LinearDetail;
    readonly comments: LinearCommentsPage;
  }>;
  create: (input: object) => Promise<void>;
  update: (original: LinearDetail, input: object) => Promise<LinearDetail | undefined | void>;
  comment: (issueId: string, body: string) => Promise<LinearComment | undefined | void>;
  lifecycle: (id: string, action: "archive" | "restore" | "trash") => Promise<void>;
}

export const initialFilters = {
  team: "",
  project: "",
  assignee: "",
  label: "",
  status: "open",
  priority: "",
  sort: "updatedAt",
};
export type LinearFilters = typeof initialFilters;

export function issueFilter(filters: LinearFilters, search: string) {
  const term = search.trim();
  const key = /^([a-z][a-z0-9_]*)-(\d+)$/i.exec(term);
  const status = filters.status;
  return {
    ...(filters.team && { team: { id: { eq: filters.team } } }),
    ...(filters.project && {
      project: filters.project === "none" ? { null: true } : { id: { eq: filters.project } },
    }),
    ...(filters.assignee && {
      assignee: filters.assignee === "none" ? { null: true } : { id: { eq: filters.assignee } },
    }),
    ...(filters.label && { labels: { some: { id: { eq: filters.label } } } }),
    ...(filters.priority && { priority: { eq: Number(filters.priority) } }),
    ...(status === "archived"
      ? { archivedAt: { null: false } }
      : status === "open"
        ? { state: { type: { nin: ["completed", "canceled"] } } }
        : status && { state: { id: { eq: status } } }),
    ...(term && {
      or: [
        { title: { containsIgnoreCase: term } },
        { description: { containsIgnoreCase: term } },
        ...(key
          ? [{ team: { key: { eq: key[1]!.toUpperCase() } }, number: { eq: Number(key[2]) } }]
          : []),
      ],
    }),
  };
}

const summaryFields = `id identifier title updatedAt priority archivedAt
  team { id key name } state { id name type color position team { id name } }
  project { id name } assignee { id name }`;
const detailFields = `${summaryFields} description labelIds dueDate url`;
const paging = "pageInfo { hasNextPage endCursor }";

const collections = {
  teams: "id name key",
  projects: "id name teams(first:25) { nodes { id name } }",
  users: "id name",
  workflowStates: "id name type color position team { id name }",
  issueLabels: "id name team { id name }",
};

const operations = {
  viewer: "query HaloViewer { viewer { id name } organization { id name } }",
  workspace: `query HaloWorkspace {
    viewer { id name }
    organization { id name }
    teams(first:100) { nodes { ${collections.teams} } ${paging} }
    projects(first:25) { nodes { ${collections.projects} } ${paging} }
    users(first:100) { nodes { ${collections.users} } ${paging} }
    workflowStates(first:100) { nodes { ${collections.workflowStates} } ${paging} }
    issueLabels(first:100, filter:{isGroup:{eq:false}}) { nodes { ${collections.issueLabels} } ${paging} }
  }`,
  issues: `query HaloIssues($filter:IssueFilter!, $after:String, $order:PaginationOrderBy!, $archived:Boolean!) {
    issues(first:50,after:$after,filter:$filter,orderBy:$order,includeArchived:$archived) { nodes { ${summaryFields} } ${paging} }
  }`,
  // oxlint-disable-next-line t3code/no-untranslated-copy -- GraphQL document.
  detail: `query HaloIssue($id:String!) { issue(id:$id) { ${detailFields} } }`,
  detailWithComments: `query HaloIssueWithComments($id:String!) {
    issue(id:$id) {
      ${detailFields}
      comments(first:50,orderBy:createdAt) { nodes { id body createdAt user { id name } } ${paging} }
    }
  }`,
  comments: `query HaloComments($id:String!, $after:String) { issue(id:$id) { comments(first:50,after:$after,orderBy:createdAt) { nodes { id body createdAt user { id name } } ${paging} } } }`,
  create:
    "mutation HaloCreate($input:IssueCreateInput!) { result:issueCreate(input:$input) { success } }",
  update: `mutation HaloUpdate($id:String!, $input:IssueUpdateInput!) { result:issueUpdate(id:$id,input:$input) { success issue { ${detailFields} } } }`,
  comment:
    "mutation HaloComment($input:CommentCreateInput!) { result:commentCreate(input:$input) { success comment { id body createdAt user { id name } } } }",
  archive: "mutation HaloArchive($id:String!) { result:issueArchive(id:$id) { success } }",
  restore: "mutation HaloRestore($id:String!) { result:issueUnarchive(id:$id) { success } }",
  trash: "mutation HaloTrash($id:String!) { result:issueDelete(id:$id) { success } }",
};

function collectionQuery(field: keyof typeof collections) {
  const filter = field === "issueLabels" ? ", filter:{isGroup:{eq:false}}" : "";
  // oxlint-disable-next-line t3code/no-untranslated-copy -- GraphQL document.
  return `query HaloOptions($after:String) { items:${field}(first:${field === "projects" ? 25 : 100}, after:$after${filter}) { nodes { ${collections[field]} } ${paging} } }`;
}

export class LinearFailure {
  readonly _tag = "LinearFailure";
  readonly reason: "access" | "rate" | "request" | "conflict" | "disconnected";
  constructor(reason: LinearFailure["reason"]) {
    this.reason = reason;
  }
}

const decodeEnvelope = Schema.decodeUnknownSync(
  Schema.Struct({
    data: Schema.optional(Schema.Unknown),
    errors: Schema.optional(
      Schema.Array(
        Schema.Struct({
          extensions: Schema.optional(Schema.Struct({ code: Schema.optional(Schema.String) })),
        }),
      ),
    ),
  }),
);

const decodeEnvironmentHttpCommonErrorJson = Schema.decodeUnknownEffect(
  Schema.fromJsonString(EnvironmentHttpCommonError),
);

interface ProxyResponse {
  readonly status: number;
  readonly ok: boolean;
  readonly text: string;
}

type ProxyEffectOutcome =
  | { readonly _tag: "ok"; readonly response: ProxyResponse }
  | { readonly _tag: "error"; readonly reason: LinearFailure["reason"] };

export interface HaloLinearClientOptions {
  readonly environmentId?: EnvironmentId | null;
  readonly prepared?: PreparedConnection | null;
  readonly accountId?: string | null;
  readonly graphqlUrl?: string;
  readonly statusUrl?: string;
  readonly send?: typeof fetch;
  /** Optional Effect layer (e.g. DPoP signer + remote authorization) for testing. */
  readonly environmentLayer?: Layer.Layer<
    | ManagedRelay.ManagedRelayDpopSigner
    | RemoteEnvironmentAuthorization.RemoteEnvironmentAuthorization
  >;
}

const executeRawProxyHttpRequest = Effect.fn("haloLinearApi.executeRawProxyHttpRequest")(
  function* (input: {
    readonly method: "GET" | "POST";
    readonly url: string;
    readonly headers: EnvironmentHttpAuthHeaders;
    readonly body?: string;
  }) {
    const httpClient = yield* HttpClient.HttpClient;
    const base =
      input.method === "GET"
        ? HttpClientRequest.get(input.url)
        : HttpClientRequest.post(input.url).pipe(
            HttpClientRequest.bodyText(input.body ?? "", "application/json"),
          );
    const request = HttpClientRequest.setHeaders(base, {
      ...(input.method === "POST" ? { "content-type": "application/json" } : {}),
      ...input.headers,
    });
    const response = yield* httpClient.execute(request);
    const text = yield* response.text;
    if (response.status === 401 || response.status === 403) {
      const parsed = yield* decodeEnvironmentHttpCommonErrorJson(text).pipe(Effect.option);
      if (Option.isSome(parsed)) {
        return yield* parsed.value;
      }
    }
    return {
      status: response.status,
      ok: response.status >= 200 && response.status < 300,
      text,
    } satisfies ProxyResponse;
  },
);

const sendPreparedProxyRequest = Effect.fn("haloLinearApi.sendPreparedProxyRequest")(
  function* (input: {
    readonly prepared: PreparedConnection;
    readonly method: "GET" | "POST";
    readonly path: string;
    readonly body?: string;
    readonly timeoutMs: number;
  }): Effect.fn.Return<ProxyEffectOutcome, never, HttpClient.HttpClient> {
    const signer = yield* Effect.serviceOption(ManagedRelay.ManagedRelayDpopSigner);
    const remoteAuthorization = yield* Effect.serviceOption(
      RemoteEnvironmentAuthorization.RemoteEnvironmentAuthorization,
    );
    let requestUrl = new URL(input.path, input.prepared.httpBaseUrl).toString();
    const result = yield* executeAuthenticatedEnvironmentHttpRequest({
      prepared: input.prepared,
      signer,
      remoteAuthorization,
      group: "auth",
      method: input.method,
      url: (urls) => {
        requestUrl = new URL(input.path, urls.session()).toString();
        return requestUrl;
      },
      timeoutMs: input.timeoutMs,
      requestInit: { credentials: "omit" },
      request: ({ headers }) =>
        executeRawProxyHttpRequest({
          method: input.method,
          url: requestUrl,
          headers,
          ...(input.body !== undefined ? { body: input.body } : {}),
        }),
    }).pipe(Effect.result);

    if (Result.isSuccess(result)) {
      return { _tag: "ok", response: result.success };
    }
    if (
      result.failure._tag === "EnvironmentAuthInvalidError" ||
      result.failure._tag === "EnvironmentScopeRequiredError"
    ) {
      return { _tag: "error", reason: "access" };
    }
    return { _tag: "error", reason: "request" };
  },
);

async function sendProxyRequest(input: {
  readonly options: HaloLinearClientOptions;
  readonly method: "GET" | "POST";
  readonly path: string;
  readonly explicitUrl: string | undefined;
  readonly body?: string;
  readonly timeoutMs: number;
}): Promise<ProxyResponse> {
  const send = input.options.send ?? globalThis.fetch;

  const sendRaw = async (
    url: string,
    headers: Record<string, string>,
    credentials: RequestCredentials,
  ): Promise<ProxyResponse> => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), input.timeoutMs);
    try {
      const response = await send(url, {
        method: input.method,
        headers:
          input.method === "POST" ? { "Content-Type": "application/json", ...headers } : headers,
        credentials,
        ...(input.body !== undefined ? { body: input.body } : {}),
        signal: controller.signal,
      });
      return {
        status: response.status,
        ok: response.ok,
        text: await response.text(),
      };
    } catch (error) {
      throw error instanceof LinearFailure ? error : new LinearFailure("request");
    } finally {
      clearTimeout(timer);
    }
  };

  if (input.explicitUrl !== undefined) {
    return sendRaw(input.explicitUrl, {}, "include");
  }

  const prepared =
    input.options.prepared !== undefined
      ? input.options.prepared
      : input.options.environmentId
        ? readPreparedConnection(input.options.environmentId)
        : null;
  if (prepared !== null) {
    const effect = sendPreparedProxyRequest({
      prepared,
      method: input.method,
      path: input.path,
      ...(input.body !== undefined ? { body: input.body } : {}),
      timeoutMs: input.timeoutMs,
    });

    const withSend = input.options.send
      ? effect.pipe(Effect.provide(layerRemoteHttpClient(input.options.send)))
      : effect;

    let outcome: ProxyEffectOutcome;
    try {
      if (input.options.environmentLayer) {
        const provided = effect.pipe(
          Effect.provide(
            Layer.merge(
              layerRemoteHttpClient(input.options.send ?? globalThis.fetch),
              input.options.environmentLayer,
            ),
          ),
        );
        outcome = await Effect.runPromise(provided);
      } else if (input.options.send && prepared.httpAuthorization?._tag !== "Dpop") {
        outcome = await Effect.runPromise(
          effect.pipe(Effect.provide(layerRemoteHttpClient(input.options.send))),
        );
      } else {
        outcome = await Effect.runPromise(
          AtomRegistry.getResult(appAtomRegistry, connectionAtomRuntime).pipe(
            Effect.flatMap((context) => Effect.provide(withSend, context)),
          ),
        );
      }
    } catch (error) {
      throw error instanceof LinearFailure ? error : new LinearFailure("request");
    }

    if (outcome._tag === "error") {
      throw new LinearFailure(outcome.reason);
    }
    return outcome.response;
  }

  const url = resolvePrimaryEnvironmentHttpUrl(input.path);
  if (typeof window !== "undefined" && window.desktopBridge !== undefined) {
    const bearer = await readDesktopPrimaryBearerToken();
    return sendRaw(url, bearer ? { Authorization: `Bearer ${bearer}` } : {}, "omit");
  }
  return sendRaw(url, {}, "include");
}

const WORKSPACE_CACHE_TTL_MS = 5 * 60_000;
const MAX_WORKSPACE_CACHE_ENTRIES = 16;

interface CachedWorkspaceEntry {
  readonly workspace: LinearWorkspace;
  readonly expiresAt: number;
}

const workspaceCache = new Map<string, CachedWorkspaceEntry>();

function workspaceCacheKey(options: HaloLinearClientOptions): string | null {
  if (options.send || options.graphqlUrl || !options.environmentId) return null;
  return `${options.environmentId}:${options.accountId ?? ""}`;
}

function readCachedWorkspace(key: string | null): LinearWorkspace | null {
  if (!key) return null;
  const entry = workspaceCache.get(key);
  if (!entry) return null;
  if (entry.expiresAt <= Date.now()) {
    workspaceCache.delete(key);
    return null;
  }
  return entry.workspace;
}

function writeCachedWorkspace(key: string | null, value: LinearWorkspace): void {
  if (!key) return;
  if (workspaceCache.has(key)) {
    workspaceCache.delete(key);
  } else if (workspaceCache.size >= MAX_WORKSPACE_CACHE_ENTRIES) {
    const oldest = workspaceCache.keys().next().value;
    if (oldest !== undefined) workspaceCache.delete(oldest);
  }
  workspaceCache.set(key, {
    workspace: value,
    expiresAt: Date.now() + WORKSPACE_CACHE_TTL_MS,
  });
}

const clientPool = new Map<EnvironmentId, LinearClient>();

/** Returns a stable client instance per environment so React effects and sheets never churn. */
export function getHaloLinearClient(environmentId: EnvironmentId): LinearClient {
  let existing = clientPool.get(environmentId);
  if (!existing) {
    if (clientPool.size >= MAX_WORKSPACE_CACHE_ENTRIES) {
      const oldest = clientPool.keys().next().value;
      if (oldest !== undefined) clientPool.delete(oldest);
    }
    existing = haloLinearClient({ environmentId });
    clientPool.set(environmentId, existing);
  }
  return existing;
}

export function clearHaloLinearWorkspaceCache(environmentId?: EnvironmentId | null): void {
  if (!environmentId) {
    workspaceCache.clear();
    return;
  }
  const prefix = `${environmentId}:`;
  for (const key of workspaceCache.keys()) {
    if (key.startsWith(prefix)) {
      workspaceCache.delete(key);
    }
  }
}

/**
 * Browser/desktop Linear client routed exclusively through the server's authenticated
 * `/api/halo/linear/graphql` proxy so Linear API keys stay in `ServerSecretStore`.
 */
export function haloLinearClient(options: HaloLinearClientOptions = {}): LinearClient {
  const cacheKey = workspaceCacheKey(options);
  let inFlightWorkspace: Promise<LinearWorkspace> | null = null;

  const clearCache = () => {
    if (cacheKey) workspaceCache.delete(cacheKey);
  };

  async function status(): Promise<{ readonly connected: boolean }> {
    try {
      const response = await sendProxyRequest({
        options,
        method: "GET",
        path: HALO_LINEAR_STATUS_PATH,
        explicitUrl: options.statusUrl,
        timeoutMs: 15_000,
      });
      if (response.status === 401 || response.status === 403) {
        clearCache();
        throw new LinearFailure("access");
      }
      if (!response.ok) throw new LinearFailure("request");
      const payload: unknown = JSON.parse(response.text);
      const decoded = Schema.decodeUnknownSync(statusPayload)(payload);
      if (!decoded.connected) clearCache();
      return decoded;
    } catch (error) {
      throw error instanceof LinearFailure ? error : new LinearFailure("request");
    }
  }

  async function request<T>(
    query: string,
    variables: object,
    schema: Schema.Codec<T>,
    requestOptions?: { readonly bypassCache?: boolean },
  ) {
    try {
      const response = await sendProxyRequest({
        options,
        method: "POST",
        path: HALO_LINEAR_GRAPHQL_PATH,
        explicitUrl: options.graphqlUrl,
        body: JSON.stringify({
          query,
          variables,
          ...(options.accountId ? { accountId: options.accountId } : {}),
          ...(requestOptions?.bypassCache ? { bypassCache: true } : {}),
        }),
        timeoutMs: 25_000,
      });
      if (response.status === 404) {
        clearCache();
        throw new LinearFailure("disconnected");
      }
      if (response.status === 401 || response.status === 403) {
        clearCache();
        throw new LinearFailure("access");
      }
      if (response.status === 429) throw new LinearFailure("rate");
      const payload: unknown = JSON.parse(response.text);
      const { data, errors } = decodeEnvelope(payload);
      if (!response.ok || errors?.length) {
        const code = errors?.[0]?.extensions?.code;
        if (code === "AUTHENTICATION_ERROR" || code === "FORBIDDEN") {
          clearCache();
        }
        throw new LinearFailure(
          code === "RATELIMITED"
            ? "rate"
            : code === "AUTHENTICATION_ERROR" || code === "FORBIDDEN"
              ? "access"
              : "request",
        );
      }
      return Schema.decodeUnknownSync(schema)(data);
    } catch (error) {
      throw error instanceof LinearFailure ? error : new LinearFailure("request");
    }
  }

  async function finishCollection<T extends LinearChoice>(
    field: keyof typeof collections,
    node: Schema.Codec<T>,
    firstPage: { readonly nodes: readonly T[]; readonly pageInfo: LinearPageInfo },
    requestOptions?: { readonly bypassCache?: boolean },
  ) {
    const items: T[] = [...firstPage.nodes];
    let info: LinearPageInfo = firstPage.pageInfo;
    let after: string | null = info.hasNextPage ? info.endCursor : null;
    if (info.hasNextPage && !info.endCursor) {
      throw new LinearFailure("request");
    }
    while (after) {
      const result = await request(
        collectionQuery(field),
        { after },
        Schema.Struct({ items: page(node) }),
        requestOptions,
      );
      items.push(...result.items.nodes);
      info = result.items.pageInfo;
      if (info.hasNextPage && (!info.endCursor || after === info.endCursor)) {
        throw new LinearFailure("request");
      }
      after = info.hasNextPage ? info.endCursor : null;
    }
    return items.sort((a, b) => a.name.localeCompare(b.name));
  }

  const getDetail = async (id: string, requestOptions?: { readonly bypassCache?: boolean }) =>
    (await request(operations.detail, { id }, Schema.Struct({ issue: detail }), requestOptions))
      .issue;
  const write = async (query: string, variables: object) => {
    if (!(await request(query, variables, mutation)).result.success) {
      throw new LinearFailure("request");
    }
  };

  return {
    status,
    verify: () => request(operations.viewer, {}, viewer),
    peekWorkspace: () => readCachedWorkspace(cacheKey),
    clearCache,
    async workspace(workspaceOptions?: { readonly force?: boolean }) {
      const force = workspaceOptions?.force === true;
      if (!force) {
        const cached = readCachedWorkspace(cacheKey);
        if (cached) return cached;
        if (inFlightWorkspace) return inFlightWorkspace;
      }
      const reqOpts = force ? { bypassCache: true } : undefined;
      const run = (async () => {
        const first = await request(operations.workspace, {}, workspacePageSchema, reqOpts);
        const [teams, projects, users, states, labels] = await Promise.all([
          finishCollection("teams", team, first.teams, reqOpts),
          finishCollection("projects", project, first.projects, reqOpts),
          finishCollection("users", named, first.users, reqOpts),
          finishCollection("workflowStates", workflow, first.workflowStates, reqOpts),
          finishCollection("issueLabels", label, first.issueLabels, reqOpts),
        ]);
        const result: LinearWorkspace = {
          viewer: first.viewer,
          organization: first.organization,
          teams,
          projects,
          users,
          states,
          labels,
        };
        writeCachedWorkspace(cacheKey, result);
        return result;
      })();
      if (!force) {
        inFlightWorkspace = run;
        void run.finally(() => {
          if (inFlightWorkspace === run) {
            inFlightWorkspace = null;
          }
        });
      }
      return run;
    },
    async list(
      filters: LinearFilters,
      search: string,
      after: string | null,
      listOptions?: { readonly force?: boolean },
    ) {
      return (
        await request(
          operations.issues,
          {
            filter: issueFilter(filters, search),
            after,
            order: filters.sort,
            archived: filters.status === "archived",
          },
          Schema.Struct({ issues: page(issue) }),
          listOptions?.force ? { bypassCache: true } : undefined,
        )
      ).issues;
    },
    detail: (id: string) => getDetail(id),
    async detailWithComments(id: string) {
      const result = await request(operations.detailWithComments, { id }, detailWithCommentsSchema);
      const { comments: issueComments, ...issueDetail } = result.issue;
      return { detail: issueDetail, comments: issueComments };
    },
    async comments(id: string, after: string | null = null) {
      return (
        await request(
          operations.comments,
          { id, after },
          Schema.Struct({ issue: Schema.Struct({ comments: page(comment) }) }),
        )
      ).issue.comments;
    },
    create: (input: object) => write(operations.create, { input }),
    async update(original: LinearDetail, input: object) {
      const current = await getDetail(original.id, { bypassCache: true });
      const currentLabels = [...current.labelIds].toSorted();
      const originalLabels = [...original.labelIds].toSorted();
      if (
        current.updatedAt !== original.updatedAt &&
        (current.title !== original.title ||
          (current.description ?? "") !== (original.description ?? "") ||
          current.state.id !== original.state.id ||
          current.project?.id !== original.project?.id ||
          current.priority !== original.priority ||
          current.assignee?.id !== original.assignee?.id ||
          current.dueDate !== original.dueDate ||
          current.archivedAt !== original.archivedAt ||
          JSON.stringify(currentLabels) !== JSON.stringify(originalLabels))
      ) {
        throw new LinearFailure("conflict");
      }
      const res = await request(operations.update, { id: original.id, input }, updateMutation);
      if (!res.result.success) {
        throw new LinearFailure("request");
      }
      return res.result.issue ?? undefined;
    },
    async comment(issueId: string, body: string) {
      const res = await request(operations.comment, { input: { issueId, body } }, commentMutation);
      if (!res.result.success) {
        throw new LinearFailure("request");
      }
      return res.result.comment ?? undefined;
    },
    lifecycle: (id: string, action: "archive" | "restore" | "trash") =>
      write(operations[action], { id }),
  };
}
