import { EnvironmentId, ProjectId, ScheduledTaskId } from "@t3tools/contracts/baseSchemas";
import {
  MAX_FIXED_TIMES_OF_DAY,
  createFixedTimeDraftRow,
  evaluateFixedTimesSaveGuard,
  removeFixedTimeRow,
  resolveFixedTimesSupport,
  suggestNextFixedTime,
} from "@t3tools/contracts/fixedTimes.halo";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ScheduledTask } from "@t3tools/contracts/scheduledTask";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { appAtomRegistry } from "../../state/atom-registry";
import {
  markScheduledTaskEditorSaved,
  rebaseScheduledTaskEditor,
  scheduledTaskEditorHasChanges,
  scheduledTaskEditorSessionAtom,
  startScheduledTaskEditor,
  updateScheduledTaskEditor,
} from "./scheduled-task-editor-state";
import {
  DEFAULT_SCHEDULE,
  editDraft,
  hasScheduledTaskDraftChanges,
  scheduleDraftForTask,
  scheduleFromDraft,
} from "./scheduledTaskDraft";

const multiTask: ScheduledTask = {
  id: ScheduledTaskId.make("mobile-multi"),
  title: "Daily check",
  prompt: "Run status check",
  enabled: true,
  schedule: { type: "fixed_times", timesOfDay: ["14:37", "07:37"] },
  projectId: ProjectId.make("project"),
  threadId: null,
  sendMode: "queue",
  workspaceStrategy: { type: "root" },
  modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
  runtimeMode: "full-access",
  interactionMode: "default",
  createdBy: "user",
  creationSource: "mobile",
  createdAt: "2026-07-01T00:00:00.000Z",
  updatedAt: "2026-07-01T00:00:00.000Z",
  nextRunAt: "2026-07-01T11:37:00.000Z",
  lastRunAt: null,
  lastRunStatus: "never",
  lastRunError: null,
  runCount: 0,
};

describe("mobile fixed_times draft", () => {
  afterEach(() => {
    appAtomRegistry.set(scheduledTaskEditorSessionAtom, null);
  });

  it("round-trips fixed_times with shared weekdays and detects extra-time changes", () => {
    const initial = editDraft(multiTask);
    expect(initial.schedule.mode).toBe("fixed_time");
    expect(initial.schedule.timeOfDay).toBe("07:37");
    expect(initial.schedule.extraTimesOfDay?.map((row) => row.value)).toEqual(["14:37"]);
    expect(scheduleFromDraft(initial.schedule)).toEqual({
      type: "fixed_times",
      timesOfDay: ["07:37", "14:37"],
    });
    expect(hasScheduledTaskDraftChanges(initial, initial)).toBe(false);

    const added = {
      ...initial,
      schedule: {
        ...initial.schedule,
        extraTimesOfDay: [
          ...(initial.schedule.extraTimesOfDay ?? []),
          createFixedTimeDraftRow("23:00"),
        ],
      },
    };
    expect(hasScheduledTaskDraftChanges(initial, added)).toBe(true);
    expect(scheduleFromDraft(added.schedule)).toEqual({
      type: "fixed_times",
      timesOfDay: ["07:37", "14:37", "23:00"],
    });
  });

  it("blocks incomplete extra rows and empty weekdays, and collapses single distinct time", () => {
    const draft = scheduleDraftForTask({
      schedule: {
        type: "fixed_times",
        timesOfDay: ["05:00", "11:00", "17:00", "23:00"],
        weekdays: [1, 2, 3, 4, 5],
      },
    });
    expect(scheduleFromDraft(draft)).toEqual({
      type: "fixed_times",
      timesOfDay: ["05:00", "11:00", "17:00", "23:00"],
      weekdays: [1, 2, 3, 4, 5],
    });
    expect(
      scheduleFromDraft({
        ...draft,
        extraTimesOfDay: [createFixedTimeDraftRow("")],
      }),
    ).toBeNull();
    expect(scheduleFromDraft({ ...draft, weekdays: [] })).toBeNull();

    // Duplicate times collapse to fixed_time.
    expect(
      scheduleFromDraft({
        ...DEFAULT_SCHEDULE,
        timeOfDay: "06:00",
        extraTimesOfDay: [createFixedTimeDraftRow("6:00")],
        weekdays: [2],
      }),
    ).toEqual({
      type: "fixed_time",
      timeOfDay: "06:00",
      weekdays: [2],
    });

    // Minimum one row is preserved and next suggested time avoids collisions.
    const removed = removeFixedTimeRow("07:37", [createFixedTimeDraftRow("14:37")], 0);
    expect(removed).toEqual({ timeOfDay: "14:37", extraTimesOfDay: [] });
    expect(removeFixedTimeRow(removed.timeOfDay, removed.extraTimesOfDay, 0)).toEqual(removed);
    expect(suggestNextFixedTime(["07:37", "08:37"])).toBe("09:37");
  });

  it("enforces the 1440 raw times cap and preserves fixed_times across pause and resume", () => {
    const initial = editDraft(multiTask);
    const paused = { ...initial, enabled: false };
    expect(hasScheduledTaskDraftChanges(initial, paused)).toBe(true);
    expect(scheduleFromDraft(paused.schedule)).toEqual({
      type: "fixed_times",
      timesOfDay: ["07:37", "14:37"],
    });
    const resumed = { ...paused, enabled: true };
    expect(hasScheduledTaskDraftChanges(initial, resumed)).toBe(false);
    expect(scheduleFromDraft(resumed.schedule)).toEqual({
      type: "fixed_times",
      timesOfDay: ["07:37", "14:37"],
    });

    const atCap = {
      ...DEFAULT_SCHEDULE,
      timeOfDay: "00:00",
      extraTimesOfDay: Array.from({ length: MAX_FIXED_TIMES_OF_DAY - 1 }, (_, index) => {
        const minute = index + 1;
        const hh = String(Math.floor(minute / 60)).padStart(2, "0");
        const mm = String(minute % 60).padStart(2, "0");
        return createFixedTimeDraftRow(`${hh}:${mm}`);
      }),
    };
    const built = scheduleFromDraft(atCap);
    expect(built?.type).toBe("fixed_times");
    if (built?.type === "fixed_times") {
      expect(built.timesOfDay).toHaveLength(MAX_FIXED_TIMES_OF_DAY);
    }

    const overCap = {
      ...DEFAULT_SCHEDULE,
      timeOfDay: "09:00",
      extraTimesOfDay: Array.from({ length: MAX_FIXED_TIMES_OF_DAY }, () =>
        createFixedTimeDraftRow("09:00"),
      ),
    };
    expect(scheduleFromDraft(overCap)).toBeNull();
  });

  it("guards saves on unknown/stale/unsupported environments and tracks editor session switches and pause/resume", () => {
    const envA = EnvironmentId.make("env-a");
    const envB = EnvironmentId.make("env-b");
    const initialDraft = editDraft(multiTask);
    const multiSchedule = scheduleFromDraft(initialDraft.schedule);
    expect(multiSchedule?.type).toBe("fixed_times");

    // Loading, errored with stale previousSuccess, and disconnected environments stay unknown (no false unsupported alert).
    for (const support of [
      resolveFixedTimesSupport({ connected: true, loaded: false, supportsFixedTimes: undefined }),
      resolveFixedTimesSupport({
        connected: true,
        loaded: true,
        error: "Connection dropped",
        supportsFixedTimes: false,
      }),
      resolveFixedTimesSupport({ connected: false, loaded: true, supportsFixedTimes: true }),
    ]) {
      expect(support).toBe("unknown");
      expect(evaluateFixedTimesSaveGuard(multiSchedule, support)).toBe("block_unknown");
    }

    // Explicit unsupported environment rejects fixed_times while allowing single fixed_time.
    const unsupported = resolveFixedTimesSupport({
      connected: true,
      loaded: true,
      error: null,
      supportsFixedTimes: undefined,
    });
    expect(evaluateFixedTimesSaveGuard(multiSchedule, unsupported)).toBe("reject_unsupported");
    expect(
      evaluateFixedTimesSaveGuard(
        scheduleFromDraft({ ...initialDraft.schedule, extraTimesOfDay: [] }),
        unsupported,
      ),
    ).toBe("allow");

    // Editor session tracks pause/resume and detects environment switch before React commits.
    startScheduledTaskEditor({
      environmentId: envA,
      environmentLabel: "Env A",
      draft: initialDraft,
    });
    updateScheduledTaskEditor(
      (current) => (current ? { ...current, draft: { ...current.draft, enabled: false } } : null),
      null,
    );
    const pausedSession = appAtomRegistry.get(scheduledTaskEditorSessionAtom);
    expect(
      scheduledTaskEditorHasChanges(pausedSession?.initial ?? null, pausedSession?.current ?? null),
    ).toBe(true);
    expect(scheduleFromDraft(pausedSession!.current!.draft.schedule)).toEqual({
      type: "fixed_times",
      timesOfDay: ["07:37", "14:37"],
    });
    markScheduledTaskEditorSaved();
    const savedSession = appAtomRegistry.get(scheduledTaskEditorSessionAtom);
    expect(
      scheduledTaskEditorHasChanges(savedSession?.initial ?? null, savedSession?.current ?? null),
    ).toBe(false);

    // Switching environment updates the session environmentId immediately, guarding stale envA saves.
    updateScheduledTaskEditor(
      (current) =>
        current ? { ...current, environmentId: envB, environmentLabel: "Env B" } : null,
      null,
    );
    expect(appAtomRegistry.get(scheduledTaskEditorSessionAtom)?.current?.environmentId).toBe(envB);
  });

  it("takes run times added elsewhere while keeping a local edit", () => {
    const environmentId = EnvironmentId.make("env-rebase");
    const single = editDraft({
      ...multiTask,
      schedule: { type: "fixed_time", timeOfDay: "07:37" },
    });
    startScheduledTaskEditor({ environmentId, environmentLabel: "Mac", draft: single });
    updateScheduledTaskEditor(
      (current) => current && { ...current, draft: { ...current.draft, title: "Mine" } },
      null,
    );
    rebaseScheduledTaskEditor(environmentId, multiTask);
    const draft = appAtomRegistry.get(scheduledTaskEditorSessionAtom)?.current?.draft;
    expect(draft?.title).toBe("Mine");
    expect(draft && scheduleFromDraft(draft.schedule)).toEqual({
      type: "fixed_times",
      timesOfDay: ["07:37", "14:37"],
    });
  });
});
