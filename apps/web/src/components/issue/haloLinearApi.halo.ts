import type { EnvironmentId } from "@t3tools/contracts";
import * as Schema from "effect/Schema";

import { readDesktopPrimaryBearerToken } from "../../environments/primary/desktopAuth";
import { resolvePrimaryEnvironmentHttpUrl } from "../../environments/primary/target";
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
const statusPayload = Schema.Struct({ connected: Schema.Boolean });

export type LinearIssue = typeof issue.Type;
export type LinearDetail = typeof detail.Type;
export type LinearComment = typeof comment.Type;
export type LinearWorkspace = Awaited<ReturnType<LinearClient["workspace"]>>;
export type LinearClient = ReturnType<typeof haloLinearClient>;
export type LinearChoice = typeof named.Type;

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
const paging = "pageInfo { hasNextPage endCursor }";

const operations = {
  viewer: "query HaloViewer { viewer { id name } organization { id name } }",
  issues: `query HaloIssues($filter:IssueFilter!, $after:String, $order:PaginationOrderBy!, $archived:Boolean!) {
    issues(first:50,after:$after,filter:$filter,orderBy:$order,includeArchived:$archived) { nodes { ${summaryFields} } ${paging} }
  }`,
  // oxlint-disable-next-line t3code/no-untranslated-copy -- GraphQL document.
  detail: `query HaloIssue($id:String!) { issue(id:$id) { ${summaryFields} description labelIds dueDate url } }`,
  comments: `query HaloComments($id:String!, $after:String) { issue(id:$id) { comments(first:50,after:$after,orderBy:createdAt) { nodes { id body createdAt user { id name } } ${paging} } } }`,
  create:
    "mutation HaloCreate($input:IssueCreateInput!) { result:issueCreate(input:$input) { success } }",
  update:
    "mutation HaloUpdate($id:String!, $input:IssueUpdateInput!) { result:issueUpdate(id:$id,input:$input) { success } }",
  comment:
    "mutation HaloComment($input:CommentCreateInput!) { result:commentCreate(input:$input) { success } }",
  archive: "mutation HaloArchive($id:String!) { result:issueArchive(id:$id) { success } }",
  restore: "mutation HaloRestore($id:String!) { result:issueUnarchive(id:$id) { success } }",
  trash: "mutation HaloTrash($id:String!) { result:issueDelete(id:$id) { success } }",
};

const collections = {
  teams: "id name key",
  projects: "id name teams(first:25) { nodes { id name } }",
  users: "id name",
  workflowStates: "id name type color position team { id name }",
  issueLabels: "id name team { id name }",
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

export interface HaloLinearClientOptions {
  readonly environmentId?: EnvironmentId | null;
  readonly accountId?: string | null;
  readonly graphqlUrl?: string;
  readonly statusUrl?: string;
  readonly send?: typeof fetch;
}

async function resolveProxyRequest(
  environmentId: EnvironmentId | null | undefined,
  path: string,
  explicitUrl: string | undefined,
): Promise<{
  readonly url: string;
  readonly headers: Record<string, string>;
  readonly credentials: RequestCredentials;
}> {
  if (explicitUrl !== undefined) {
    return { url: explicitUrl, headers: {}, credentials: "include" };
  }
  const prepared = environmentId ? readPreparedConnection(environmentId) : null;
  if (prepared !== null) {
    const url = new URL(path, prepared.httpBaseUrl).toString();
    if (prepared.httpAuthorization?._tag === "Bearer") {
      return {
        url,
        headers: { Authorization: `Bearer ${prepared.httpAuthorization.token}` },
        credentials: "omit",
      };
    }
    return { url, headers: {}, credentials: "include" };
  }
  const url = resolvePrimaryEnvironmentHttpUrl(path);
  if (typeof window !== "undefined" && window.desktopBridge !== undefined) {
    const bearer = await readDesktopPrimaryBearerToken();
    return {
      url,
      headers: bearer ? { Authorization: `Bearer ${bearer}` } : {},
      credentials: "omit",
    };
  }
  return { url, headers: {}, credentials: "include" };
}

/**
 * Browser/desktop Linear client routed exclusively through the server's authenticated
 * `/api/halo/linear/graphql` proxy so Linear API keys stay in `ServerSecretStore`.
 */
export function haloLinearClient(options: HaloLinearClientOptions = {}) {
  const send = options.send ?? globalThis.fetch;

  async function status(): Promise<{ readonly connected: boolean }> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15_000);
    try {
      const target = await resolveProxyRequest(
        options.environmentId,
        HALO_LINEAR_STATUS_PATH,
        options.statusUrl,
      );
      const response = await send(target.url, {
        method: "GET",
        headers: target.headers,
        credentials: target.credentials,
        signal: controller.signal,
      });
      if (response.status === 401 || response.status === 403) throw new LinearFailure("access");
      if (!response.ok) throw new LinearFailure("request");
      const payload: unknown = await response.json();
      return Schema.decodeUnknownSync(statusPayload)(payload);
    } catch (error) {
      throw error instanceof LinearFailure ? error : new LinearFailure("request");
    } finally {
      clearTimeout(timer);
    }
  }

  async function request<T>(query: string, variables: object, schema: Schema.Codec<T>) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 25_000);
    try {
      const target = await resolveProxyRequest(
        options.environmentId,
        HALO_LINEAR_GRAPHQL_PATH,
        options.graphqlUrl,
      );
      const response = await send(target.url, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...target.headers },
        credentials: target.credentials,
        body: JSON.stringify({
          query,
          variables,
          ...(options.accountId ? { accountId: options.accountId } : {}),
        }),
        signal: controller.signal,
      });
      if (response.status === 404) throw new LinearFailure("disconnected");
      if (response.status === 401 || response.status === 403) throw new LinearFailure("access");
      if (response.status === 429) throw new LinearFailure("rate");
      const payload: unknown = await response.json();
      const { data, errors } = decodeEnvelope(payload);
      if (!response.ok || errors?.length) {
        const code = errors?.[0]?.extensions?.code;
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
    } finally {
      clearTimeout(timer);
    }
  }

  async function collect<T extends LinearChoice>(
    field: keyof typeof collections,
    node: Schema.Codec<T>,
  ) {
    const items: T[] = [];
    let after: string | null = null;
    do {
      const result = await request(
        collectionQuery(field),
        { after },
        Schema.Struct({ items: page(node) }),
      );
      items.push(...result.items.nodes);
      const info: typeof pageInfo.Type = result.items.pageInfo;
      if (info.hasNextPage && (!info.endCursor || after === info.endCursor)) {
        throw new LinearFailure("request");
      }
      after = info.hasNextPage ? info.endCursor : null;
    } while (after);
    return items.sort((a, b) => a.name.localeCompare(b.name));
  }

  const getDetail = async (id: string) =>
    (await request(operations.detail, { id }, Schema.Struct({ issue: detail }))).issue;
  const write = async (query: string, variables: object) => {
    if (!(await request(query, variables, mutation)).result.success) {
      throw new LinearFailure("request");
    }
  };

  return {
    status,
    verify: () => request(operations.viewer, {}, viewer),
    async workspace() {
      const [identity, teams, projects, users, states, labels] = await Promise.all([
        request(operations.viewer, {}, viewer),
        collect("teams", team),
        collect("projects", project),
        collect("users", named),
        collect("workflowStates", workflow),
        collect("issueLabels", label),
      ]);
      return { ...identity, teams, projects, users, states, labels };
    },
    async list(filters: LinearFilters, search: string, after: string | null) {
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
        )
      ).issues;
    },
    detail: getDetail,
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
      const current = await getDetail(original.id);
      if (
        current.updatedAt !== original.updatedAt &&
        (current.title !== original.title ||
          current.description !== original.description ||
          current.state.id !== original.state.id ||
          current.project?.id !== original.project?.id ||
          current.priority !== original.priority ||
          current.assignee?.id !== original.assignee?.id ||
          current.dueDate !== original.dueDate ||
          current.archivedAt !== original.archivedAt ||
          JSON.stringify(current.labelIds) !== JSON.stringify(original.labelIds))
      ) {
        throw new LinearFailure("conflict");
      }
      await write(operations.update, { id: original.id, input });
    },
    comment: (issueId: string, body: string) =>
      write(operations.comment, { input: { issueId, body } }),
    lifecycle: (id: string, action: "archive" | "restore" | "trash") =>
      write(operations[action], { id }),
  };
}
