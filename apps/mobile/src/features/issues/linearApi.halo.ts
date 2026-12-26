import * as Schema from "effect/Schema";
import { fingerprintLinearToken } from "./haloLinearSyncLogic.halo";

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
export type LinearIssue = typeof issue.Type;
export type LinearDetail = typeof detail.Type;
export type LinearComment = typeof comment.Type;
export type LinearPageInfo = typeof pageInfo.Type;
export type LinearWorkspace = Awaited<ReturnType<LinearClient["workspace"]>>;
export type LinearClient = ReturnType<typeof linearClient>;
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
const detailFields = `${summaryFields} description labelIds dueDate url`;
const paging = "pageInfo { hasNextPage endCursor }";
const collections = {
  teams: "id name key",
  projects: "id name teams(first:25) { nodes { id name } }",
  users: "id name",
  workflowStates: "id name type color position team { id name }",
  issueLabels: "id name team { id name }",
};
export const operations = {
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
export function collectionQuery(field: keyof typeof collections) {
  const filter = field === "issueLabels" ? ", filter:{isGroup:{eq:false}}" : "";
  // oxlint-disable-next-line t3code/no-untranslated-copy -- GraphQL document.
  return `query HaloOptions($after:String) { items:${field}(first:${field === "projects" ? 25 : 100}, after:$after${filter}) { nodes { ${collections[field]} } ${paging} } }`;
}

export class LinearFailure {
  readonly _tag = "LinearFailure";
  readonly reason: "access" | "rate" | "request" | "conflict" | "storage";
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

const WORKSPACE_CACHE_TTL_MS = 5 * 60_000;
const MAX_WORKSPACE_CACHE_ENTRIES = 8;

type CachedWorkspaceValue = {
  readonly viewer: typeof named.Type;
  readonly organization: typeof named.Type;
  readonly teams: (typeof team.Type)[];
  readonly projects: (typeof project.Type)[];
  readonly users: (typeof named.Type)[];
  readonly states: (typeof workflow.Type)[];
  readonly labels: (typeof label.Type)[];
};

const workspaceCache = new Map<
  string,
  { readonly value: CachedWorkspaceValue; readonly expiresAt: number }
>();

const pendingWorkspaces = new Map<string | symbol, Promise<CachedWorkspaceValue>>();

export function clearLinearWorkspaceCache(): void {
  workspaceCache.clear();
  pendingWorkspaces.clear();
}

export function linearClient(token: string, send: typeof fetch = fetch) {
  const cacheKey = send === fetch ? fingerprintLinearToken(token) : null;
  const requestKey = cacheKey ?? Symbol();

  const readCachedWorkspace = (): CachedWorkspaceValue | undefined => {
    if (!cacheKey) return undefined;
    const entry = workspaceCache.get(cacheKey);
    if (!entry) return undefined;
    if (entry.expiresAt <= Date.now()) {
      workspaceCache.delete(cacheKey);
      return undefined;
    }
    return entry.value;
  };

  const writeCachedWorkspace = (value: CachedWorkspaceValue) => {
    if (!cacheKey) return;
    if (workspaceCache.has(cacheKey)) {
      workspaceCache.delete(cacheKey);
    } else if (workspaceCache.size >= MAX_WORKSPACE_CACHE_ENTRIES) {
      const oldest = workspaceCache.keys().next().value;
      if (oldest !== undefined) workspaceCache.delete(oldest);
    }
    workspaceCache.set(cacheKey, { value, expiresAt: Date.now() + WORKSPACE_CACHE_TTL_MS });
  };

  const clearCache = () => {
    pendingWorkspaces.delete(requestKey);
    if (cacheKey) workspaceCache.delete(cacheKey);
  };

  async function request<T>(query: string, variables: object, schema: Schema.Codec<T>) {
    const cached = cacheKey ? workspaceCache.get(cacheKey) : undefined;
    const pending = pendingWorkspaces.get(requestKey);
    const invalidate = () => {
      if (
        cacheKey &&
        workspaceCache.get(cacheKey) === cached &&
        pendingWorkspaces.get(requestKey) === pending
      )
        clearCache();
    };
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 25000);
    try {
      const response = await send("https://api.linear.app/graphql", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: token },
        body: JSON.stringify({ query, variables }),
        signal: controller.signal,
        redirect: "error",
      });
      if (response.status === 401 || response.status === 403) {
        invalidate();
        throw new LinearFailure("access");
      }
      if (response.status === 429) throw new LinearFailure("rate");
      const payload: unknown = await response.json();
      const { data, errors } = decodeEnvelope(payload);
      if (!response.ok || errors?.length) {
        const code = errors?.[0]?.extensions?.code;
        if (code === "AUTHENTICATION_ERROR" || code === "FORBIDDEN") invalidate();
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
  async function finishCollection<T extends LinearChoice>(
    field: keyof typeof collections,
    node: Schema.Codec<T>,
    firstPage: { readonly nodes: readonly T[]; readonly pageInfo: LinearPageInfo },
  ) {
    const items: T[] = [...firstPage.nodes];
    let info: LinearPageInfo = firstPage.pageInfo;
    let after: string | null = info.hasNextPage ? info.endCursor : null;
    if (info.hasNextPage && !info.endCursor) throw new LinearFailure("request");
    while (after) {
      const result = await request(
        collectionQuery(field),
        { after },
        Schema.Struct({ items: page(node) }),
      );
      items.push(...result.items.nodes);
      info = result.items.pageInfo;
      if (info.hasNextPage && (!info.endCursor || after === info.endCursor))
        throw new LinearFailure("request");
      after = info.hasNextPage ? info.endCursor : null;
    }
    return items.sort((a, b) => a.name.localeCompare(b.name));
  }
  const getDetail = async (id: string) =>
    (await request(operations.detail, { id }, Schema.Struct({ issue: detail }))).issue;
  const write = async (query: string, variables: object) => {
    if (!(await request(query, variables, mutation)).result.success)
      throw new LinearFailure("request");
  };
  return {
    verify: () => request(operations.viewer, {}, viewer),
    peekWorkspace: readCachedWorkspace,
    clearCache,
    async workspace(workspaceOptions?: { readonly force?: boolean }) {
      const force = workspaceOptions?.force === true;
      if (!force) {
        const cached = readCachedWorkspace();
        if (cached) return cached;
        const pending = pendingWorkspaces.get(requestKey);
        if (pending) return pending;
      } else {
        clearCache();
      }
      const run = (async () => {
        const first = await request(operations.workspace, {}, workspacePageSchema);
        const [teams, projects, users, states, labels] = await Promise.all([
          finishCollection("teams", team, first.teams),
          finishCollection("projects", project, first.projects),
          finishCollection("users", named, first.users),
          finishCollection("workflowStates", workflow, first.workflowStates),
          finishCollection("issueLabels", label, first.issueLabels),
        ]);
        const value: CachedWorkspaceValue = {
          viewer: first.viewer,
          organization: first.organization,
          teams,
          projects,
          users,
          states,
          labels,
        };
        return value;
      })();
      pendingWorkspaces.set(requestKey, run);
      const clear = (value?: CachedWorkspaceValue) => {
        if (pendingWorkspaces.get(requestKey) !== run) return;
        pendingWorkspaces.delete(requestKey);
        if (value) writeCachedWorkspace(value);
      };
      void run.then(clear, () => clear());
      return run;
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
      )
        throw new LinearFailure("conflict");
      const res = await request(operations.update, { id: original.id, input }, updateMutation);
      if (!res.result.success) throw new LinearFailure("request");
      return res.result.issue ?? undefined;
    },
    async comment(issueId: string, body: string) {
      const res = await request(operations.comment, { input: { issueId, body } }, commentMutation);
      if (!res.result.success) throw new LinearFailure("request");
      return res.result.comment ?? undefined;
    },
    lifecycle: (id: string, action: "archive" | "restore" | "trash") =>
      write(operations[action], { id }),
  };
}
