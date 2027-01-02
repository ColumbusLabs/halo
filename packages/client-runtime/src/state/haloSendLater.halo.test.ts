// oxlint-disable effecttsgo/global-date -- Tests exercise the local calendar.
import { MessageId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { HaloHeldMessage } from "@t3tools/contracts/haloSendLater.halo";
import {
  formatComposerContextReference,
  toComposerContextId,
} from "@t3tools/shared/composerContextReferences";
import { describe, expect, it } from "vite-plus/test";

import {
  editableHeldText,
  editHeldText,
  heldMessageStatus,
  heldMessageTitle,
  sendLaterChoices,
  sendLaterLabel,
  sendLaterTime,
} from "./haloSendLater.halo.ts";

const now = new Date(2027, 0, 4, 15, 30);
const time = (date: Date) =>
  date.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" }).replace(/\s/u, " ");
const at = (...parts: [number, number, number, number, number?]) =>
  new Date(...parts).toISOString();
const reference = formatComposerContextReference({
  kind: "file",
  contextId: toComposerContextId("file-1"),
  label: "plan.pdf",
});
const held: HaloHeldMessage = {
  id: MessageId.make("message-1"),
  startsThread: true,
  threadId: ThreadId.make("thread-1"),
  projectId: ProjectId.make("project-1"),
  title: "Read the plan",
  text: `Read ${reference} twice`,
  attachmentNames: ["plan.pdf"],
  modelSelection: null,
  runAt: at(2027, 0, 4, 16, 30),
  createdAt: at(2027, 0, 4, 15, 30),
  status: "waiting",
  error: null,
};

describe("send later", () => {
  it("offers an hour, three hours and tomorrow morning", () => {
    expect(sendLaterChoices(now, time)).toEqual([
      { id: "one-hour", label: "In 1 hour", when: "4:30 PM" },
      { id: "three-hours", label: "In 3 hours", when: "6:30 PM" },
      { id: "tomorrow", label: "Tomorrow", when: "9:00 AM" },
    ]);
    expect(sendLaterTime("one-hour", now)).toBe(at(2027, 0, 4, 16, 30));
    expect(sendLaterTime("tomorrow", new Date(2026, 11, 31, 23))).toBe(at(2027, 0, 1, 9));
  });

  it("names the day only when it is not today", () => {
    const label = (runAt: string) => sendLaterLabel(runAt, now, time, undefined, "en-US");
    expect(label(at(2027, 0, 4, 16, 30))).toBe("Sends at 4:30 PM");
    expect(label(at(2027, 0, 5, 0, 5))).toBe("Sends tomorrow at 12:05 AM");
    expect(label(at(2027, 0, 7, 9))).toBe("Sends Thu at 9:00 AM");
    expect(label(at(2027, 0, 11, 9))).toBe("Sends Jan 11 at 9:00 AM");
    expect(label(at(2028, 0, 11, 9))).toBe("Sends Jan 11, 2028 at 9:00 AM");
    expect(heldMessageStatus({ ...held, status: "failed" }, now, time)).toBe("Not sent");
  });

  it("names a message by its title, its text or its files", () => {
    expect(heldMessageTitle(held)).toBe("Read the plan");
    expect(heldMessageTitle({ ...held, startsThread: false })).toBe("Read [plan.pdf] twice");
    expect(heldMessageTitle({ ...held, startsThread: false, text: "" })).toBe("plan.pdf");
  });

  it("keeps references through an edit, and drops the ones taken out", () => {
    const shown = editableHeldText(held.text);
    expect(shown).toBe("Read [plan.pdf] twice");
    expect(editHeldText(held, shown)).toBeNull();
    expect(editHeldText(held, "Summarise [plan.pdf]")).toEqual({
      type: "edit",
      id: "message-1",
      text: `Summarise ${reference}`,
      title: "Summarise plan.pdf",
    });
    expect(editHeldText({ ...held, startsThread: false }, "Never mind")).toEqual({
      type: "edit",
      id: "message-1",
      text: "Never mind",
    });
  });
});
