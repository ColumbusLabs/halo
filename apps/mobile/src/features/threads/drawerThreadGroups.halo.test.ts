import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "vite-plus/test";

import { makeRawThreadShell, makeThreadShellFixture } from "../../test-fixtures";
import { buildDrawerThreadListV2Items } from "./drawerThreadGroups.halo";

const environmentId = EnvironmentId.make("environment-1");
const NOW = "2026-06-02T00:00:00.000Z";
const modelSelection = makeRawThreadShell({}).modelSelection;

function thread(id: string, input: Partial<EnvironmentThreadShell> = {}) {
  return makeThreadShellFixture({
    environmentId,
    id: ThreadId.make(id),
    title: id,
    modelSelection,
    ...input,
  });
}

const settled = (id: string, minute: number) => ({
  settledOverride: "settled" as const,
  settledAt: new Date(Date.UTC(2026, 4, 1, 0, minute)).toISOString(),
});

const threads = [
  thread("solo"),
  thread("a1", { group: { id: "active-group", name: "Active group" } }),
  thread("a2", { group: { id: "active-group", name: "Active group" } }),
  thread("s1", { ...settled("s1", 2), group: { id: "settled-group", name: "Settled group" } }),
  thread("s2", { ...settled("s2", 1), group: { id: "settled-group", name: "Settled group" } }),
];

const build = (flatThreadGroups: boolean) =>
  buildDrawerThreadListV2Items({
    threads,
    environmentId: null,
    searchQuery: "",
    settledLimit: 10,
    now: NOW,
    // The person collapsed the active group in a grouped list.
    toggledGroupKeys: new Set(["active-group"]),
    flatThreadGroups,
  });

const ids = (layout: ReturnType<typeof build>) =>
  layout.items.map((item) => item.thread.id as string).sort();

describe("buildDrawerThreadListV2Items", () => {
  it("lists every chat of a group, collapsed or not, as its own row", () => {
    const layout = build(true);

    expect(ids(layout)).toEqual(["a1", "a2", "s1", "s2", "solo"]);
    expect(layout.groupHeadings).toEqual([]);
    expect(layout.items.every((item) => item.outline === undefined && !item.groupEnd)).toBe(true);
  });

  it("keeps upstream's collapsible group headings outside the browsing chat list", () => {
    const layout = build(false);

    expect(ids(layout)).toEqual(["solo"]);
    expect(layout.groupHeadings?.map(({ heading }) => [heading.key, heading.collapsed])).toEqual([
      ["group:active:active-group", true],
      ["group:settled:settled-group", true],
    ]);
  });
});
