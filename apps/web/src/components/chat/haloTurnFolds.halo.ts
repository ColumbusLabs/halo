// Halo's fold, as its mobile feed does it: every reply stays on screen and only the tool work
// between replies folds. Upstream folds a settled turn into one row that hides earlier replies too.
import { toolGroupAction } from "@t3tools/client-runtime/work-log/presentation";
import { RunId } from "@t3tools/contracts/baseSchemas";
import { formatDuration } from "@t3tools/shared/orchestrationTimingCopy";
import { collectToolFilePaths } from "@t3tools/shared/toolActivity";
import * as DateTime from "effect/DateTime";
import { msg, part, plural } from "gt-react";

import type { MessageResolver } from "../../i18n/messages";
import { workEntryDisplayIndicatesToolFailure, type TimelineEntry } from "../../session-logic";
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
      (entry.message.text.trim() !== "" || (entry.message.attachments?.length ?? 0) > 0)
        ? [entry.id]
        : [],
    ),
  );
}

/**
 * Upstream hides a finished delegated task's wake because its turn's single fold already shows the
 * task. Halo keeps it: the row names the task's model, and a fold split at replies can hold
 * nothing else.
 */
export function haloCollapsedWakeIds(
  _completedWakeIds: ReadonlySet<string> | undefined,
): ReadonlyArray<string> {
  return [];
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
  const end = item?.completedAt ?? item?.updatedAt;
  return end ? DateTime.formatIso(end) : timelineEntryEnd(entry);
}

function isReasoningOnlyStretch(hidden: ReadonlyArray<TimelineEntry>): boolean {
  const nonCompaction = hidden.filter((entry) => !timelineEntryIsCompaction(entry));
  if (nonCompaction.length === 0) return false;
  let hasReasoning = false;
  for (const entry of nonCompaction) {
    if (entry.kind !== "work") return false;
    if (entry.entry.itemType === "reasoning") {
      hasReasoning = true;
      continue;
    }
    if (entry.entry.projectedItem?.item.deferredWork !== undefined) continue;
    return false;
  }
  return hasReasoning;
}

function changedFileCount(hidden: ReadonlyArray<TimelineEntry>): number {
  const paths = new Set<string>();
  for (const entry of hidden) {
    if (entry.kind !== "work") continue;
    const work = entry.entry;
    if (
      work.toolLifecycleStatus !== "completed" ||
      workEntryDisplayIndicatesToolFailure(work) ||
      toolGroupAction(work) !== "edit"
    ) {
      continue;
    }
    for (const path of work.changedFiles ?? collectToolFilePaths(work.toolData)) {
      paths.add(path);
    }
  }
  return paths.size;
}

function appendChangedFiles(
  baseLabel: string,
  hidden: ReadonlyArray<TimelineEntry>,
  resolve: MessageResolver,
): string {
  const changedFiles = changedFileCount(hidden);
  if (changedFiles === 0) return baseLabel;
  return resolve(
    msg`${{ worked: baseLabel }} · ${plural(
      { count: changedFiles },
      {
        one: part`changed ${{ count: changedFiles }} file`,
        other: part`changed ${{ count: changedFiles }} files`,
      },
    )}`,
  );
}

function swapWorkedToThought(foldLabel: string, resolve: MessageResolver): string | null {
  if (foldLabel === resolve(msg("Worked"))) {
    return resolve(msg("Thought"));
  }
  const marker = "\u0000";
  const template = resolve(msg`Worked for ${{ duration: marker }}`);
  const [prefix, suffix] = template.split(marker);
  if (
    prefix !== undefined &&
    suffix !== undefined &&
    foldLabel.startsWith(prefix) &&
    foldLabel.endsWith(suffix)
  ) {
    const duration = foldLabel.slice(prefix.length, foldLabel.length - suffix.length);
    if (duration.length > 0) {
      if (duration === formatDuration(0, resolve)) return resolve(msg("Thought"));
      return resolve(msg`Thought for ${{ duration }}`);
    }
  }
  return null;
}

function isStoppedFoldLabel(foldLabel: string, resolve: MessageResolver): boolean {
  if (foldLabel === resolve(msg("You stopped this response"))) return true;
  const marker = "\u0000";
  const template = resolve(msg`You stopped after ${{ duration: marker }}`);
  const [prefix, suffix] = template.split(marker);
  return (
    prefix !== undefined &&
    suffix !== undefined &&
    foldLabel.startsWith(prefix) &&
    foldLabel.endsWith(suffix)
  );
}

function enrichFoldLabel(
  fold: TurnFold,
  hidden: ReadonlyArray<TimelineEntry>,
  resolve: MessageResolver,
): string {
  if (isStoppedFoldLabel(fold.label, resolve)) return fold.label;
  const postSteer = String(fold.runId).includes(":steer:");
  const base =
    !postSteer && isReasoningOnlyStretch(hidden)
      ? (swapWorkedToThought(fold.label, resolve) ?? fold.label)
      : fold.label;
  return appendChangedFiles(base, hidden, resolve);
}

function stretchLabel(
  after: MessageEntry,
  closing: MessageEntry | null,
  hidden: ReadonlyArray<TimelineEntry>,
  resolve: MessageResolver,
): string {
  // The stretch runs until the next reply starts, so thinking after the last tool counts too,
  // while background work that settles after that reply does not.
  const end =
    closing?.createdAt ?? hidden.map(entryEnd).reduce<string | null>(maxIsoTimestamp, null);
  const elapsedMs = end === null ? null : computeElapsedMs(timelineEntryEnd(after), end);
  const duration =
    elapsedMs !== null && elapsedMs >= 1000 ? formatDuration(elapsedMs, resolve) : null;
  const base = isReasoningOnlyStretch(hidden)
    ? duration
      ? resolve(msg`Thought for ${{ duration }}`)
      : resolve(msg("Thought"))
    : duration
      ? resolve(msg`Worked for ${{ duration }}`)
      : resolve(msg("Worked"));
  return appendChangedFiles(base, hidden, resolve);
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
  if (stretches.length === 1) {
    const hidden = entries.filter((entry) => fold.hiddenEntryIds.has(entry.id));
    const label = enrichFoldLabel(fold, hidden, resolve);
    return [label === fold.label ? fold : { ...fold, label }];
  }
  // Replies kept on screen can leave a fold with no work under it; it gets no row.
  if (
    !entries.some((entry) => fold.hiddenEntryIds.has(entry.id) && !timelineEntryIsCompaction(entry))
  )
    return [];

  const parts: Array<TurnFold & { entryIds: Set<string>; hiddenEntryIds: Set<string> }> = [];
  // A stretch with nothing to fold keeps its entries with a neighbouring row, so every entry of
  // the turn still belongs to one.
  let unclaimed: string[] = [];
  let unclaimedHidden: string[] = [];
  for (const [index, stretch] of stretches.entries()) {
    const hidden = stretch.entries.filter((entry) => fold.hiddenEntryIds.has(entry.id));
    const ids = stretch.entries.map((entry) => entry.id);
    const hiddenIds = hidden.map((entry) => entry.id);
    const first = stretch.entries[0];
    // A compaction divider alone is not work worth a row of its own; it stays folded with a
    // neighbouring row, so only the latest divider shows, as upstream keeps it.
    if (first === undefined || hidden.every(timelineEntryIsCompaction)) {
      const previous = parts.at(-1);
      if (previous) {
        for (const id of ids) previous.entryIds.add(id);
        for (const id of hiddenIds) previous.hiddenEntryIds.add(id);
      } else {
        unclaimed.push(...ids);
        unclaimedHidden.push(...hiddenIds);
      }
      continue;
    }
    const members = {
      entryIds: new Set([...unclaimed, ...ids]),
      hiddenEntryIds: new Set([...unclaimedHidden, ...hiddenIds]),
    };
    unclaimed = [];
    unclaimedHidden = [];
    if (parts.length === 0) {
      // The turn's own row, with its total time. A turn that opens with a reply has nothing to
      // fold above that reply, so the row moves down to the first work.
      parts.push({
        ...fold,
        ...members,
        label: enrichFoldLabel(fold, hidden, resolve),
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
  return parts;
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
