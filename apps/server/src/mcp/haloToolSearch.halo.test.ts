import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Ref from "effect/Ref";
import * as Tool from "effect/ai/Tool";

import { expandHaloToolSearchTerms } from "./haloToolSearch.halo.ts";
import * as McpToolExposure from "./McpToolExposure.ts";
import { IssuesToolkit } from "./toolkits/issues/tools.ts";

const ALL_ISSUE_TOOL_NAMES = [
  "list_issues",
  "read_issue",
  "create_issue",
  "comment_on_issue",
  "set_issue_state",
  "link_issue",
  "unlink_issue",
  "list_thread_issues",
] as const;

const searchableTools = (): ReadonlyArray<McpToolExposure.SearchableTool> => [
  ...Object.values(IssuesToolkit.tools).map((tool) => ({
    name: tool.name,
    description: Tool.getDescription(tool) ?? "",
    inputSchema: Tool.getJsonSchema(tool),
  })),
  {
    name: "t3_worktree_list",
    description: "List git worktrees for a project.",
    inputSchema: { type: "object", properties: {} },
  },
];

describe("expandHaloToolSearchTerms", () => {
  it("appends issue for tracker and issue synonyms without duplicates", () => {
    expect(expandHaloToolSearchTerms(["linear"])).toEqual(["linear", "issue"]);
    expect(expandHaloToolSearchTerms(["jira", "ticket"])).toEqual(["jira", "ticket", "issue"]);
    expect(expandHaloToolSearchTerms(["issues", "issue"])).toEqual(["issues", "issue"]);
    expect(expandHaloToolSearchTerms(["worktree"])).toEqual(["worktree"]);
    expect(expandHaloToolSearchTerms(["tracker", "tracker"])).toEqual(["tracker", "issue"]);
  });
});

describe("McpToolExposure Halo issue discovery", () => {
  it.effect("returns all 8 issue tools for linear and issues queries in deferred-proxy mode", () =>
    Effect.gen(function* () {
      const announced = yield* Ref.make(0);
      const exposure = McpToolExposure.make(searchableTools, () =>
        Ref.update(announced, (n) => n + 1),
      );

      const linearResults = yield* exposure.search("session-1", "linear", {
        mode: "deferred-proxy",
      });
      const linearNames = linearResults.tools.map((tool) => tool.name);
      for (const expected of ALL_ISSUE_TOOL_NAMES) {
        expect(linearNames).toContain(expected);
      }
      expect(linearNames).not.toContain("t3_worktree_list");
      expect(yield* Ref.get(announced)).toBe(0);

      const issuesResults = yield* exposure.search("session-1", "issues", {
        mode: "deferred-proxy",
      });
      const issuesNames = issuesResults.tools.map((tool) => tool.name);
      for (const expected of ALL_ISSUE_TOOL_NAMES) {
        expect(issuesNames).toContain(expected);
      }
      expect(issuesNames).not.toContain("t3_worktree_list");
    }),
  );

  it.effect("loads and returns issue tools for jira in deferred mode", () =>
    Effect.gen(function* () {
      const announced = yield* Ref.make(0);
      const exposure = McpToolExposure.make(searchableTools, () =>
        Ref.update(announced, (n) => n + 1),
      );

      const jiraResults = yield* exposure.search("session-2", "jira", { mode: "deferred" });
      const jiraNames = jiraResults.tools.map((tool) => tool.name);
      for (const expected of ALL_ISSUE_TOOL_NAMES) {
        expect(jiraNames).toContain(expected);
      }
      expect(exposure.isListed("session-2", "list_issues", "deferred")).toBe(true);
      expect(exposure.isListed("session-2", "read_issue", "deferred")).toBe(true);
      expect(yield* Ref.get(announced)).toBe(1);
    }),
  );

  it.effect("leaves unrelated queries like worktree unaffected", () =>
    Effect.gen(function* () {
      const exposure = McpToolExposure.make(searchableTools, () => Effect.void);

      const results = yield* exposure.search("session-3", "worktree", {
        mode: "deferred-proxy",
      });
      expect(results.tools.map((tool) => tool.name)).toEqual(["t3_worktree_list"]);
    }),
  );
});
