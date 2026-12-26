// Halo's fold, as its mobile feed does it: every reply stays on screen and only the tool work
// between replies folds. Upstream folds a settled turn into one row that hides earlier replies too.
import { toolGroupAction } from "@t3tools/client-runtime/work-log/presentation";
import { RunId } from "@t3tools/contracts/baseSchemas";
import { formatWholeSecondsDuration } from "@t3tools/shared/orchestrationTimingCopy";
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

const replyEntryIdsCache = new WeakMap<ReadonlyArray<TimelineEntry>, ReadonlySet<string>>();

function hasNonWhitespace(text: string): boolean {
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    if (code <= 0x20) continue;
    if (code < 0x7f) return true;
    if (code !== 0xa0 && code !== 0xfeff && !/\s/u.test(text[index]!)) return true;
  }
  return false;
}

/** Every finished reply with text. Handed to the fold rules as replies they must not hide. */
export function haloEveryAssistantReplyEntryIds(
  timelineEntries: ReadonlyArray<TimelineEntry>,
): ReadonlySet<string> {
  const cached = replyEntryIdsCache.get(timelineEntries);
  if (cached !== undefined) return cached;
  const ids = new Set<string>();
  for (let index = 0; index < timelineEntries.length; index += 1) {
    const entry = timelineEntries[index]!;
    if (
      entry.kind === "message" &&
      entry.message.role === "assistant" &&
      !entry.message.streaming &&
      (hasNonWhitespace(entry.message.text) || (entry.message.attachments?.length ?? 0) > 0)
    ) {
      ids.add(entry.id);
    }
  }
  replyEntryIdsCache.set(timelineEntries, ids);
  return ids;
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

interface FoldLabelTemplates {
  readonly workedExact: string;
  readonly thoughtExact: string;
  readonly zeroDuration: string;
  readonly workedPrefix: string | undefined;
  readonly workedSuffix: string | undefined;
  readonly stoppedExact: string;
  readonly stoppedPrefix: string | undefined;
  readonly stoppedSuffix: string | undefined;
}

const foldLabelTemplatesCache = new WeakMap<MessageResolver, FoldLabelTemplates>();

function getFoldLabelTemplates(resolve: MessageResolver): FoldLabelTemplates {
  const cached = foldLabelTemplatesCache.get(resolve);
  if (cached !== undefined) return cached;
  const marker = "\u0000";
  const [workedPrefix, workedSuffix] = resolve(msg`Worked for ${{ duration: marker }}`).split(
    marker,
  );
  const [stoppedPrefix, stoppedSuffix] = resolve(
    msg`You stopped after ${{ duration: marker }}`,
  ).split(marker);
  const templates: FoldLabelTemplates = {
    workedExact: resolve(msg("Worked")),
    thoughtExact: resolve(msg("Thought")),
    zeroDuration: formatWholeSecondsDuration(0, resolve),
    workedPrefix,
    workedSuffix,
    stoppedExact: resolve(msg("You stopped this response")),
    stoppedPrefix,
    stoppedSuffix,
  };
  foldLabelTemplatesCache.set(resolve, templates);
  return templates;
}

function swapWorkedToThought(
  foldLabel: string,
  resolve: MessageResolver,
  templates: FoldLabelTemplates,
): string | null {
  if (foldLabel === templates.workedExact) {
    return templates.thoughtExact;
  }
  const { workedPrefix: prefix, workedSuffix: suffix } = templates;
  if (
    prefix !== undefined &&
    suffix !== undefined &&
    foldLabel.startsWith(prefix) &&
    foldLabel.endsWith(suffix)
  ) {
    const duration = foldLabel.slice(prefix.length, foldLabel.length - suffix.length);
    if (duration.length > 0) {
      if (duration === templates.zeroDuration) return templates.thoughtExact;
      return resolve(msg`Thought for ${{ duration }}`);
    }
  }
  return null;
}

function isStoppedFoldLabel(foldLabel: string, templates: FoldLabelTemplates): boolean {
  if (foldLabel === templates.stoppedExact) return true;
  const { stoppedPrefix: prefix, stoppedSuffix: suffix } = templates;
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
  templates: FoldLabelTemplates,
): string {
  if (isStoppedFoldLabel(fold.label, templates)) return fold.label;
  const postSteer = String(fold.runId).includes(":steer:");
  const base =
    !postSteer && isReasoningOnlyStretch(hidden)
      ? (swapWorkedToThought(fold.label, resolve, templates) ?? fold.label)
      : fold.label;
  return appendChangedFiles(base, hidden, resolve);
}

function stretchLabel(
  after: MessageEntry,
  closing: MessageEntry | null,
  hidden: ReadonlyArray<TimelineEntry>,
  resolve: MessageResolver,
  templates: FoldLabelTemplates,
): string {
  // The stretch runs until the next reply starts, so thinking after the last tool counts too,
  // while background work that settles after that reply does not.
  let end: string | null = closing?.createdAt ?? null;
  if (end === null) {
    for (let index = 0; index < hidden.length; index += 1) {
      end = maxIsoTimestamp(end, entryEnd(hidden[index]!));
    }
  }
  const elapsedMs = end === null ? null : computeElapsedMs(timelineEntryEnd(after), end);
  const duration =
    elapsedMs !== null && elapsedMs >= 1000 ? formatWholeSecondsDuration(elapsedMs, resolve) : null;
  const base = isReasoningOnlyStretch(hidden)
    ? duration
      ? resolve(msg`Thought for ${{ duration }}`)
      : templates.thoughtExact
    : duration
      ? resolve(msg`Worked for ${{ duration }}`)
      : templates.workedExact;
  return appendChangedFiles(base, hidden, resolve);
}

function splitFold(
  fold: TurnFold,
  entries: ReadonlyArray<TimelineEntry>,
  resolve: MessageResolver,
  templates: FoldLabelTemplates,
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
    const label = enrichFoldLabel(fold, hidden, resolve, templates);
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
        label: enrichFoldLabel(fold, hidden, resolve, templates),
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
      label: stretchLabel(after, stretch.closing, hidden, resolve, templates),
    });
  }
  return parts;
}

interface CachedFoldSplit {
  readonly runId: TurnFold["runId"];
  readonly anchorEntryId: string;
  readonly createdAt: string;
  readonly label: string;
  readonly entries: ReadonlyArray<WeakRef<TimelineEntry>>;
  readonly hiddenFlags: ReadonlyArray<boolean>;
  readonly parts: ReadonlyArray<TurnFold>;
}

const FOLD_SPLIT_CACHE_LIMIT = 400;
const foldSplitCacheByResolver = new WeakMap<MessageResolver, Map<string, CachedFoldSplit>>();

function getFoldSplitCache(resolve: MessageResolver): Map<string, CachedFoldSplit> {
  let cache = foldSplitCacheByResolver.get(resolve);
  if (cache === undefined) {
    cache = new Map();
    foldSplitCacheByResolver.set(resolve, cache);
  }
  return cache;
}

function matchesCachedFoldSplit(
  cached: CachedFoldSplit,
  fold: TurnFold,
  entries: ReadonlyArray<TimelineEntry>,
): boolean {
  if (
    cached.runId !== fold.runId ||
    cached.anchorEntryId !== fold.anchorEntryId ||
    cached.createdAt !== fold.createdAt ||
    cached.label !== fold.label ||
    cached.entries.length !== entries.length
  ) {
    return false;
  }
  for (let index = 0; index < entries.length; index += 1) {
    const entry = entries[index]!;
    if (cached.entries[index]!.deref() !== entry) return false;
    if (cached.hiddenFlags[index] !== fold.hiddenEntryIds.has(entry.id)) return false;
  }
  return true;
}

/** Splits each fold at the replies it leaves on screen; each stretch of work gets its own row. */
export function haloSplitTurnFoldsAtReplies(
  folds: ReadonlyMap<string, TurnFold>,
  timelineEntries: ReadonlyArray<TimelineEntry>,
  resolve: MessageResolver,
): ReadonlyMap<string, TurnFold> {
  if (folds.size === 0) return new Map();
  const entryById = new Map<string, TimelineEntry>();
  for (let index = 0; index < timelineEntries.length; index += 1) {
    const entry = timelineEntries[index]!;
    entryById.set(entry.id, entry);
  }
  const templates = getFoldLabelTemplates(resolve);
  const foldCache = getFoldSplitCache(resolve);
  const split = new Map<string, TurnFold>();
  for (const fold of folds.values()) {
    const entries: TimelineEntry[] = [];
    for (const id of fold.entryIds) {
      const entry = entryById.get(id);
      if (entry !== undefined) entries.push(entry);
    }
    const cacheKey = `${String(fold.runId)}\0${fold.anchorEntryId}`;
    const cached = foldCache.get(cacheKey);
    let parts: ReadonlyArray<TurnFold>;
    if (cached !== undefined && matchesCachedFoldSplit(cached, fold, entries)) {
      parts = cached.parts;
    } else {
      parts = splitFold(fold, entries, resolve, templates);
      const hiddenFlags = entries.map((entry) => fold.hiddenEntryIds.has(entry.id));
      foldCache.delete(cacheKey);
      foldCache.set(cacheKey, {
        runId: fold.runId,
        anchorEntryId: fold.anchorEntryId,
        createdAt: fold.createdAt,
        label: fold.label,
        entries: entries.map((entry) => new WeakRef(entry)),
        hiddenFlags,
        parts,
      });
      if (foldCache.size > FOLD_SPLIT_CACHE_LIMIT) {
        const oldest = foldCache.keys().next().value;
        if (oldest !== undefined) foldCache.delete(oldest);
      }
    }
    for (let index = 0; index < parts.length; index += 1) {
      const part = parts[index]!;
      split.set(part.anchorEntryId, part);
    }
  }
  return split;
}
