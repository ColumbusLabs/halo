import { describe, expect, it } from "@effect/vitest";
import { EnvironmentId, ProjectId, ScheduledTaskId } from "@t3tools/contracts/baseSchemas";
import { MAX_FIXED_TIMES_OF_DAY } from "@t3tools/contracts/fixedTimes.halo";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ScheduledTask } from "@t3tools/contracts/scheduledTask";

import { m } from "../../i18n/messages.ts";
import {
  editDraft,
  hasHiddenFixedTimesEditConflict,
  hasScheduledTaskDraftChanges,
  rebaseScheduledTaskEditorSession,
} from "./scheduledTaskDraft.ts";
import {
  DEFAULT_SCHEDULE,
  describeSchedule,
  scheduleDraftForTask,
  scheduleFromDraft,
} from "./scheduledTaskForm.ts";

const projectA = ProjectId.make("project-a");
const selection = { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" };

const baseTask: ScheduledTask = {
  id: ScheduledTaskId.make("nitro-fixed-times"),
  title: "Daily summary",
  prompt: "Summarize activity",
  enabled: true,
  schedule: { type: "fixed_times", timesOfDay: ["07:37", "14:37"] },
  projectId: projectA,
  threadId: null,
  threadMode: "new_thread",
  sendMode: "queue",
  workspaceStrategy: { type: "root" },
  modelSelection: selection,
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

function editorSession(saved: ScheduledTask) {
  const draft = editDraft(saved);
  return { key: "session", environmentId: EnvironmentId.make("env"), draft, base: draft };
}

describe("Nitro fixed_times compatibility", () => {
  it("includes additionalTimes in draftSignature and canonicalizes schedules and labels", () => {
    const unsorted: ScheduledTask = {
      ...baseTask,
      schedule: { type: "fixed_times", timesOfDay: ["14:37", "7:37", "07:37"], weekdays: [5, 1] },
    };
    const draft = editDraft(unsorted);
    expect(draft.schedule.timeOfDay).toBe("07:37");
    expect(draft.schedule.additionalTimes).toEqual(["14:37"]);
    expect(hasScheduledTaskDraftChanges(draft, { ...draft })).toBe(false);
    expect(
      hasScheduledTaskDraftChanges(draft, {
        ...draft,
        schedule: { ...draft.schedule, additionalTimes: ["14:37", "20:00"] },
      }),
    ).toBe(true);
    expect(
      hasScheduledTaskDraftChanges(
        { ...draft, schedule: { ...draft.schedule, additionalTimes: undefined } },
        { ...draft, schedule: { ...draft.schedule, additionalTimes: [] } },
      ),
    ).toBe(false);

    expect(scheduleFromDraft(draft.schedule)).toEqual({
      type: "fixed_times",
      timesOfDay: ["07:37", "14:37"],
      weekdays: [1, 5],
    });

    const formatted = describeSchedule(unsorted, "America/New_York", m, "en-US");
    expect(formatted).not.toContain("07:37, 07:37");
    expect(formatted).toContain("7:37");
    expect(formatted).toContain("2:37");
  });

  it("rebases timeOfDay and additionalTimes as one logical field across concurrent edits and pause/resume", () => {
    // 1. Single-time task upgraded to fixed_times elsewhere while title & enabled are edited locally.
    const singleTask: ScheduledTask = {
      ...baseTask,
      schedule: { type: "fixed_time", timeOfDay: "09:00" },
    };
    const openedSingle = editorSession(singleTask);
    const pausedLocally = {
      ...openedSingle,
      draft: { ...openedSingle.draft, title: "Paused summary", enabled: false },
    };
    const upgradedRemote: ScheduledTask = {
      ...singleTask,
      schedule: { type: "fixed_times", timesOfDay: ["09:00", "14:00", "20:00"] },
    };
    const rebasedUpgraded = rebaseScheduledTaskEditorSession(pausedLocally, upgradedRemote);
    expect(rebasedUpgraded.draft.title).toBe("Paused summary");
    expect(rebasedUpgraded.draft.enabled).toBe(false);
    expect(rebasedUpgraded.draft.schedule.timeOfDay).toBe("09:00");
    expect(rebasedUpgraded.draft.schedule.additionalTimes).toEqual(["14:00", "20:00"]);
    expect(
      hasHiddenFixedTimesEditConflict(
        rebasedUpgraded.base.schedule,
        rebasedUpgraded.draft.schedule,
        upgradedRemote,
      ),
    ).toBe(false);
    expect(scheduleFromDraft(rebasedUpgraded.draft.schedule)).toEqual({
      type: "fixed_times",
      timesOfDay: ["09:00", "14:00", "20:00"],
    });

    // 2. Existing multi-time task updated remotely while paused/resumed locally preserves all remote slots.
    const openedMulti = editorSession(baseTask);
    const resumedLocally = {
      ...openedMulti,
      draft: { ...openedMulti.draft, enabled: false },
    };
    const changedRemote: ScheduledTask = {
      ...baseTask,
      schedule: { type: "fixed_times", timesOfDay: ["06:00", "12:00", "18:00"] },
    };
    const rebasedMulti = rebaseScheduledTaskEditorSession(resumedLocally, changedRemote);
    expect(rebasedMulti.draft.enabled).toBe(false);
    expect(rebasedMulti.draft.schedule.timeOfDay).toBe("06:00");
    expect(rebasedMulti.draft.schedule.additionalTimes).toEqual(["12:00", "18:00"]);
    expect(
      hasHiddenFixedTimesEditConflict(
        rebasedMulti.base.schedule,
        rebasedMulti.draft.schedule,
        changedRemote,
      ),
    ).toBe(false);

    // 3. Remote reduces fixed_times back to fixed_time while untouched locally.
    const reducedRemote: ScheduledTask = {
      ...baseTask,
      schedule: { type: "fixed_time", timeOfDay: "08:30" },
    };
    const rebasedReduced = rebaseScheduledTaskEditorSession(resumedLocally, reducedRemote);
    expect(rebasedReduced.draft.schedule.timeOfDay).toBe("08:30");
    expect(rebasedReduced.draft.schedule.additionalTimes).toEqual([]);
    expect(
      hasHiddenFixedTimesEditConflict(
        rebasedReduced.base.schedule,
        rebasedReduced.draft.schedule,
        reducedRemote,
      ),
    ).toBe(false);
    expect(scheduleFromDraft(rebasedReduced.draft.schedule)).toEqual({
      type: "fixed_time",
      timeOfDay: "08:30",
    });

    // 4. Remote pauses/resumes task while local edits weekdays on multi-time task.
    const weekdaysEdited = {
      ...openedMulti,
      draft: {
        ...openedMulti.draft,
        schedule: { ...openedMulti.draft.schedule, weekdays: [1, 2, 3, 4, 5] },
      },
    };
    const remotePaused = rebaseScheduledTaskEditorSession(weekdaysEdited, {
      ...baseTask,
      enabled: false,
    });
    expect(remotePaused.draft.enabled).toBe(false);
    expect(scheduleFromDraft(remotePaused.draft.schedule)).toEqual({
      type: "fixed_times",
      timesOfDay: ["07:37", "14:37"],
      weekdays: [1, 2, 3, 4, 5],
    });
  });

  it("prevents destructive hidden slot edits including collisions and concurrent fixed_times changes", () => {
    // Collision with hidden slot is refused (both padded and unpadded).
    expect(
      scheduleFromDraft({
        ...DEFAULT_SCHEDULE,
        timeOfDay: "14:37",
        additionalTimes: ["14:37"],
      }),
    ).toBeNull();
    expect(
      scheduleFromDraft({
        ...DEFAULT_SCHEDULE,
        timeOfDay: "7:37",
        additionalTimes: ["07:37", "14:37"],
      }),
    ).toBeNull();

    // Editing the visible slot of an existing multi-time task triggers conflict guard.
    const openedMulti = editorSession(baseTask);
    const editedVisible = {
      ...openedMulti.draft.schedule,
      timeOfDay: "08:00",
    };
    expect(
      hasHiddenFixedTimesEditConflict(openedMulti.base.schedule, editedVisible, baseTask),
    ).toBe(true);

    // Concurrent conversion from single-time to fixed_times while local edited timeOfDay.
    const singleTask: ScheduledTask = {
      ...baseTask,
      schedule: { type: "fixed_time", timeOfDay: "09:00" },
    };
    const openedSingle = editorSession(singleTask);
    const localTimeEdited = {
      ...openedSingle,
      draft: {
        ...openedSingle.draft,
        schedule: { ...openedSingle.draft.schedule, timeOfDay: "10:00" },
      },
    };
    const remoteMulti: ScheduledTask = {
      ...singleTask,
      schedule: { type: "fixed_times", timesOfDay: ["09:00", "14:00"] },
    };
    const rebased = rebaseScheduledTaskEditorSession(localTimeEdited, remoteMulti);
    // Rebase keeps local edit as one logical field rather than mixing local primary with remote extras.
    expect(rebased.draft.schedule.timeOfDay).toBe("10:00");
    expect(rebased.draft.schedule.additionalTimes).toEqual([]);
    // Save guard blocks overwriting the concurrent multi-time schedule.
    expect(
      hasHiddenFixedTimesEditConflict(rebased.base.schedule, rebased.draft.schedule, remoteMulti),
    ).toBe(true);

    // Even if user reverts timeOfDay back to "09:00", draft still lacks remote "14:00" -> still blocked!
    const reverted = {
      ...rebased.draft.schedule,
      timeOfDay: "09:00",
    };
    expect(hasHiddenFixedTimesEditConflict(rebased.base.schedule, reverted, remoteMulti)).toBe(
      true,
    );

    expect(
      hasHiddenFixedTimesEditConflict(
        openedSingle.base.schedule,
        {
          ...openedSingle.draft.schedule,
          mode: "interval",
        },
        remoteMulti,
      ),
    ).toBe(true);

    // Explicitly switching schedule mode to interval is allowed (not a hidden-slot edit).
    const switchedToInterval = {
      ...openedMulti.draft.schedule,
      mode: "interval" as const,
    };
    expect(
      hasHiddenFixedTimesEditConflict(openedMulti.base.schedule, switchedToInterval, baseTask),
    ).toBe(false);
  });

  it("enforces the 1440 raw times cap consistently", () => {
    const allMinutes = Array.from({ length: MAX_FIXED_TIMES_OF_DAY }, (_, minute) => {
      const hour = String(Math.floor(minute / 60)).padStart(2, "0");
      const min = String(minute % 60).padStart(2, "0");
      return `${hour}:${min}`;
    });
    const atCapDraft = scheduleDraftForTask({
      schedule: { type: "fixed_times", timesOfDay: allMinutes },
    });
    expect(scheduleFromDraft(atCapDraft)).toEqual({
      type: "fixed_times",
      timesOfDay: allMinutes,
    });
    expect(
      scheduleFromDraft({
        ...atCapDraft,
        additionalTimes: [...(atCapDraft.additionalTimes ?? []), "00:00"],
      }),
    ).toBeNull();
  });
});
