import { expect, it } from "vite-plus/test";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { filterThreadListByAutomation, limitAutomationHistoryGrowth } from "./threadList.ts";

it("keeps chats in their original list when the next run changes origin", () => {
  const legacy = { source: {} };
  const chat = { source: { automationThread: false, latestRunAutomation: true } };
  const scheduled = { source: { automationThread: true, latestRunAutomation: false } };
  const rows = [legacy, scheduled, chat];
  expect(filterThreadListByAutomation(rows, false)).toEqual([legacy, chat]);
  expect(filterThreadListByAutomation(rows, true)).toEqual([scheduled]);
});

it("bounds automatic history reads when no loaded page contains an automation", () => {
  const first = {
    visibleCount: 10,
    pages: new Map([[EnvironmentId.make("host"), 1]]),
    failed: false,
  };
  expect(limitAutomationHistoryGrowth(first).visibleCount).toBe(0);
  expect(limitAutomationHistoryGrowth({ ...first, visibleCount: 35 }).visibleCount).toBe(35);
  expect(limitAutomationHistoryGrowth({ ...first, failed: true }).visibleCount).toBe(10);
});
