// Halo's fold, as its mobile feed does it: every reply stays on screen and only the tool work
// between replies folds. Upstream folds a settled turn into one row that hides earlier replies too.
import { RunId } from "@t3tools/contracts";
import { formatDuration } from "@t3tools/shared/orchestrationTimingCopy";
import * as DateTime from "effect/DateTime";
import { msg } from "gt-react";

import type { MessageResolver } from "../../i18n/messages";
import type { TimelineEntry } from "../../session-logic";
import {
  computeElapsedMs,
  maxIsoTimestamp,
  timelineEntryEnd,
  timelineEntryIsCompaction,
  type TurnFold,
} from "./MessagesTimeline.logic";

type MessageEntry = Extract<TimelineEntry, { kind: "message" }>;

/** Every finished reply with text. Handed to the fold rules as replies they must not hide. */
export function haloEveryAssistantReplyEntryIds(
  timelineEntries: ReadonlyArray<TimelineEntry>,
): ReadonlySet<string> {
  return new Set(
    timelineEntries.flatMap((entry) =>
      entry.kind === "message" &&
      entry.message.role === "assistant" &&
      !entry.message.streaming &&
      entry.message.text.trim() !== ""
        ? [entry.id]
        : [],
    ),
  );
}

/** One stretch of a fold: the reply before it, its entries, and the reply closing it. */
interface Stretch {
  readonly after: MessageEntry | null;
  readonly entries: TimelineEntry[];
  closing: MessageEntry | null;
}

function visibleReply(entry: TimelineEntry, fold: TurnFold): entry is MessageEntry {
  return (
    entry.kind === "message" &&
    entry.message.role === "assistant" &&
    !fold.hiddenEntryIds.has(entry.id)
  );
}

function entryEnd(entry: TimelineEntry): string {
  const item =
    entry.kind === "work"
      ? entry.entry.projectedItem?.item
      : entry.kind === "event"
        ? entry.projectedItem.item
        : undefined;
  return item?.completedAt ? DateTime.formatIso(item.completedAt) : timelineEntryEnd(entry);
}

function stretchLabel(
  after: MessageEntry,
  closing: MessageEntry | null,
  hidden: ReadonlyArray<TimelineEntry>,
  resolve: MessageResolver,
): string {
  const workEnd = hidden.map(entryEnd).reduce<string | null>(maxIsoTimestamp, null);
  // A reply that starts after background work settled does not count the wait as work.
  const end =
    workEnd !== null && closing !== null && Date.parse(closing.createdAt) < Date.parse(workEnd)
      ? closing.createdAt
      : workEnd;
  const elapsedMs = end === null ? null : computeElapsedMs(timelineEntryEnd(after), end);
  return elapsedMs === null
    ? resolve(msg("Worked"))
    : resolve(msg`Worked for ${{ duration: formatDuration(elapsedMs, resolve) }}`);
}

function splitFold(
  fold: TurnFold,
  entries: ReadonlyArray<TimelineEntry>,
  resolve: MessageResolver,
): ReadonlyArray<TurnFold> {
  const stretches: Stretch[] = [{ after: null, entries: [], closing: null }];
  for (const entry of entries) {
    const current = stretches.at(-1)!;
    current.entries.push(entry);
    if (!visibleReply(entry, fold)) continue;
    current.closing = entry;
    stretches.push({ after: entry, entries: [], closing: null });
  }
  if (stretches.length === 1) return [fold];

  const parts: Array<TurnFold & { entryIds: Set<string>; hiddenEntryIds: Set<string> }> = [];
  // A stretch with nothing to fold keeps its entries with a neighbouring row, so every entry of
  // the turn still belongs to one.
  let unclaimed: string[] = [];
  for (const [index, stretch] of stretches.entries()) {
    const hidden = stretch.entries.filter((entry) => fold.hiddenEntryIds.has(entry.id));
    const ids = stretch.entries.map((entry) => entry.id);
    const first = stretch.entries[0];
    // A compaction divider alone is not work worth a row of its own.
    if (first === undefined || hidden.every(timelineEntryIsCompaction)) {
      const previous = parts.at(-1);
      if (previous) for (const id of ids) previous.entryIds.add(id);
      else unclaimed.push(...ids);
      continue;
    }
    const members = {
      entryIds: new Set([...unclaimed, ...ids]),
      hiddenEntryIds: new Set(hidden.map((entry) => entry.id)),
    };
    unclaimed = [];
    if (parts.length === 0) {
      // The turn's own row, with its total time. A turn that opens with a reply has nothing to
      // fold above that reply, so the row moves down to the first work.
      parts.push({
        ...fold,
        ...members,
        ...(index === 0 ? {} : { anchorEntryId: first.id, createdAt: first.createdAt }),
      });
      continue;
    }
    const after = stretch.after!;
    parts.push({
      ...members,
      runId: RunId.make(`${fold.runId}:reply:${after.id}`),
      anchorEntryId: first.id,
      createdAt: timelineEntryEnd(after),
      label: stretchLabel(after, stretch.closing, hidden, resolve),
    });
  }
  return parts.length === 0 ? [fold] : parts;
}

/** Splits each fold at the replies it leaves on screen; each stretch of work gets its own row. */
export function haloSplitTurnFoldsAtReplies(
  folds: ReadonlyMap<string, TurnFold>,
  timelineEntries: ReadonlyArray<TimelineEntry>,
  resolve: MessageResolver,
): ReadonlyMap<string, TurnFold> {
  const entryById = new Map(timelineEntries.map((entry) => [entry.id, entry]));
  const split = new Map<string, TurnFold>();
  for (const fold of folds.values()) {
    const entries = [...fold.entryIds].flatMap((id) => entryById.get(id) ?? []);
    for (const part of splitFold(fold, entries, resolve)) split.set(part.anchorEntryId, part);
  }
  return split;
}
