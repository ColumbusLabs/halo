export const HALO_FRESH_REPLY_ITEM_TYPE = "message:assistant-fresh";

export interface FeedRowIdentity {
  readonly id: string;
  readonly type: string;
}

/**
 * A new tail reply first renders one word, but LegendList sizes an unmeasured row at its type's
 * running average, so it gets its own type until measured. After that it keeps a type of its own:
 * LegendList adds later growth to a type without counting the row, which would inflate the average.
 */
export function createFreshReplyRows() {
  let scope: string | null = null;
  let liveSettled = false;
  let settled = new Set<string>();
  const tailBorn = new Set<string>();
  return {
    /**
     * Records the rows a thread opened with, which are never fresh. While `detailLive` is false
     * (initial cache sync or reconnect after backgrounding), re-arms sync absorption so catch-up
     * rows settle before new live tail replies receive fresh item types.
     */
    open(threadKey: string, rows: ReadonlyArray<FeedRowIdentity>, detailLive = true) {
      if (scope === threadKey && liveSettled && detailLive) return;
      if (scope !== threadKey) {
        scope = threadKey;
        liveSettled = false;
        settled = new Set();
        tailBorn.clear();
      } else if (!detailLive) {
        liveSettled = false;
      }
      if (rows.length === 0) return;
      for (const row of rows) {
        settled.add(row.id);
      }
      if (detailLive) liveSettled = true;
    },
    /** Records a row's first measurement; true when it is a tail reply that now needs its own type. */
    settle(id: string) {
      settled.add(id);
      return tailBorn.has(id);
    },
    /**
     * The reply row's item type, or undefined for the feed's usual one. `graduated` holds the tail
     * replies `settle` reported, kept by the caller so LegendList is handed a new type reader and
     * drops the type it cached for the row.
     */
    itemType(
      threadKey: string,
      rows: ReadonlyArray<FeedRowIdentity>,
      index: number,
      id: string,
      graduated: ReadonlySet<string>,
    ) {
      if (scope !== threadKey || rows[index]?.id !== id) return undefined;
      if (tailBorn.has(id)) {
        return graduated.has(id)
          ? `${HALO_FRESH_REPLY_ITEM_TYPE}:${id}`
          : HALO_FRESH_REPLY_ITEM_TYPE;
      }
      if (!liveSettled || settled.has(id)) return undefined;
      // Only messages mark the tail: the live work fold and its rows stay below a new reply.
      for (let i = rows.length - 1; i > index; i--) {
        const later = rows[i];
        if (later === undefined || (later.type === "message" && settled.has(later.id))) {
          return undefined;
        }
      }
      tailBorn.add(id);
      return HALO_FRESH_REPLY_ITEM_TYPE;
    },
  };
}
