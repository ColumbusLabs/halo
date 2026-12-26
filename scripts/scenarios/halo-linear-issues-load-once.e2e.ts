// oxlint-disable effecttsgo/node-builtin-import -- The scenario serves a fake Linear API.
import * as NodeHttp from "node:http";

import * as Effect from "effect/Effect";
import { expect } from "e2e";

import { SCENARIO_LINEAR_PORT } from "./start-app.ts";
import { runPromise, test, WEB } from "./t3.ts";

const team = { id: "team", key: "HAL", name: "Halo" };
const state = {
  id: "todo",
  name: "Todo",
  type: "unstarted",
  color: "#888888",
  position: 1,
  team,
};
const issue = {
  id: "issue-1",
  identifier: "HAL-1",
  title: "Notifications lose their badge",
  updatedAt: "2026-03-17T19:12:28.000Z",
  priority: 2,
  archivedAt: null,
  team,
  state,
  project: null,
  assignee: null,
  description: "Steps to reproduce",
  labelIds: [],
  dueDate: null,
  url: "https://linear.app/halo/issue/HAL-1",
};
const page = (nodes: ReadonlyArray<unknown>) => ({
  nodes,
  pageInfo: { hasNextPage: false, endCursor: null },
});

function answer(query: string) {
  if (query.includes("HaloIssues")) return { issues: page([issue]) };
  if (query.includes("HaloIssueWithComments")) {
    return { issue: { ...issue, comments: page([]) } };
  }
  if (query.includes("HaloComments")) return { issue: { comments: page([]) } };
  if (query.includes("HaloIssue(")) return { issue };
  if (query.includes("HaloWorkspace")) {
    const viewer = {
      id: "me",
      name: "Ada",
      displayName: "Ada",
      email: "ada@example.invalid",
      avatarUrl: null,
    };
    const organization = { id: "org", name: "Halo Workspace", urlKey: "halo" };
    return {
      viewer,
      organization,
      teams: page([team]),
      projects: page([]),
      users: page([{ id: "me", name: "Ada" }]),
      workflowStates: page([state]),
      issueLabels: page([]),
    };
  }
  if (query.includes("items:teams")) return { items: page([team]) };
  if (query.includes("items:workflowStates")) return { items: page([state]) };
  if (query.includes("HaloOptions")) return { items: page([]) };
  const viewer = {
    id: "me",
    name: "Ada",
    displayName: "Ada",
    email: "ada@example.invalid",
    avatarUrl: null,
  };
  const organization = { id: "org", name: "Halo Workspace", urlKey: "halo" };
  return { viewer, organization, teams: { nodes: [team] } };
}

test(
  "Linear issues load once and open from the list",
  WEB,
  async ({ t3, app, browser, screen }) => {
    let upstreamRequests = 0;
    const server = NodeHttp.createServer((request, response) => {
      let body = "";
      request.on("data", (chunk) => (body += chunk));
      request.on("end", () => {
        const { query } = JSON.parse(body) as { query: string };
        if (query.includes("HaloIssues")) upstreamRequests += 1;
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify({ data: answer(query) }));
      });
    });
    await new Promise<void>((resolve) =>
      server.listen(SCENARIO_LINEAR_PORT, "127.0.0.1", () => resolve()),
    );
    try {
      await t3.project("demo");
      await t3.open("/issues");
      await app.screenshot("connect");
      await screen.getByLabel("Linear personal API key").fill("lin_api_scenario");
      let issueRequests = 0;
      await browser.route(/\/api\/halo\/linear\/graphql(?:\?|$)/, (route) => {
        if (route.request.postData?.includes("HaloIssues")) issueRequests += 1;
        return route.continue();
      });
      await screen.getByRole("button", "Connect Linear").click();
      await screen.getByText(issue.title).waitFor({ timeout: 20_000 });
      // A client rebuilt on each render would ask again without end.
      await runPromise(Effect.sleep("3 seconds"));
      await app.screenshot("list");
      expect(issueRequests).toBeGreaterThan(0);
      expect(issueRequests).toBeLessThanOrEqual(2);
      expect(upstreamRequests).toBeGreaterThan(0);
      expect(upstreamRequests).toBeLessThanOrEqual(2);

      // On a cold visit the stored account must win before a fallback can mount a second list.
      let fallbackProbes = 0;
      await browser.route(/\/api\/halo\/linear\/status(?:\?|$)/, (route) => {
        fallbackProbes++;
        return route.continue();
      });
      issueRequests = 0;
      await t3.open("/issues");
      await screen.getByText(issue.title).click();
      await screen.getByRole("button", "Start chat").waitFor({ timeout: 15_000 });
      const title = screen.getByLabel("Issue title");
      await title.fill("Unsaved draft");
      await app.screenshot("issue");
      expect(await title.inputValue()).toBe("Unsaved draft");
      expect(fallbackProbes).toBe(0);
      expect(issueRequests).toBeGreaterThan(0);
      expect(issueRequests).toBeLessThanOrEqual(2);
    } finally {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    }
  },
);
