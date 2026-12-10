import { describe, expect, it } from "vite-plus/test";

import { createFreshReplyRows, HALO_FRESH_REPLY_ITEM_TYPE } from "./freshReplyRows.halo";

const message = (id: string) => ({ id, type: "message" });
const fold = (id: string) => ({ id, type: "run-fold" });
const none: ReadonlySet<string> = new Set();

describe("createFreshReplyRows", () => {
  it("types a reply that joins the tail apart until it is measured, then on its own", () => {
    const fresh = createFreshReplyRows();
    fresh.open("t", [message("user"), message("reply-1")]);
    const next = [message("user"), message("reply-1"), fold("fold"), message("reply-2")];

    expect(fresh.itemType("t", next, 1, "reply-1", none)).toBeUndefined();
    expect(fresh.itemType("t", next, 3, "reply-2", none)).toBe(HALO_FRESH_REPLY_ITEM_TYPE);

    expect(fresh.settle("reply-1")).toBe(false);
    expect(fresh.settle("reply-2")).toBe(true);
    expect(fresh.itemType("t", next, 3, "reply-2", new Set(["reply-2"]))).toBe(
      `${HALO_FRESH_REPLY_ITEM_TYPE}:reply-2`,
    );
  });

  it("still finds a new reply above the run's live fold", () => {
    const fresh = createFreshReplyRows();
    fresh.open("t", [message("user"), fold("live")]);
    const next = [message("user"), message("reply"), fold("live")];

    expect(fresh.itemType("t", next, 1, "reply", none)).toBe(HALO_FRESH_REPLY_ITEM_TYPE);
  });

  it("leaves history loaded above the feed's rows on the usual type", () => {
    const fresh = createFreshReplyRows();
    fresh.open("t", [message("user"), message("reply-1")]);
    const next = [message("old-reply"), message("user"), message("reply-1")];

    expect(fresh.itemType("t", next, 0, "old-reply", none)).toBeUndefined();
  });

  it("ignores a read whose index no longer holds the row", () => {
    const fresh = createFreshReplyRows();
    fresh.open("t", [message("user")]);

    expect(
      fresh.itemType("t", [message("user"), message("reply")], 1, "other", none),
    ).toBeUndefined();
  });

  it("starts over for another thread and ignores reads before it opens", () => {
    const fresh = createFreshReplyRows();
    fresh.open("a", [message("reply-a")]);
    const threadB = [message("user-b"), message("reply-b")];

    expect(fresh.itemType("b", threadB, 1, "reply-b", none)).toBeUndefined();
    fresh.open("b", threadB);
    expect(fresh.itemType("b", threadB, 1, "reply-b", none)).toBeUndefined();
  });

  it("absorbs rows synced while detail is stale before treating live tail replies as fresh", () => {
    const fresh = createFreshReplyRows();
    const cached = [message("user-1"), message("reply-1")];
    fresh.open("t", cached, false);

    const synced = [...cached, message("user-2"), message("reply-2")];
    fresh.open("t", synced, true);
    expect(fresh.itemType("t", synced, 3, "reply-2", none)).toBeUndefined();

    const live = [...synced, message("reply-3")];
    expect(fresh.itemType("t", live, 4, "reply-3", none)).toBe(HALO_FRESH_REPLY_ITEM_TYPE);
  });

  it("re-arms sync absorption on reconnect without dropping existing fresh tail reply types", () => {
    const fresh = createFreshReplyRows();
    const initial = [message("user-1"), message("reply-1")];
    fresh.open("t", initial, true);

    // A live tail reply arrives and graduates.
    const withLive = [...initial, message("reply-2")];
    expect(fresh.itemType("t", withLive, 2, "reply-2", none)).toBe(HALO_FRESH_REPLY_ITEM_TYPE);
    expect(fresh.settle("reply-2")).toBe(true);
    const graduated = new Set(["reply-2"]);

    // Thread backgrounds (detailLive -> false), then returns with a catch-up reply.
    fresh.open("t", withLive, false);
    expect(fresh.itemType("t", withLive, 2, "reply-2", graduated)).toBe(
      `${HALO_FRESH_REPLY_ITEM_TYPE}:reply-2`,
    );
    const afterReconnect = [...withLive, message("reply-3")];
    fresh.open("t", afterReconnect, true);
    expect(fresh.itemType("t", afterReconnect, 2, "reply-2", graduated)).toBe(
      `${HALO_FRESH_REPLY_ITEM_TYPE}:reply-2`,
    );
    expect(fresh.itemType("t", afterReconnect, 3, "reply-3", graduated)).toBeUndefined();

    // Next live reply after resync gets a fresh type again.
    const nextLive = [...afterReconnect, message("reply-4")];
    expect(fresh.itemType("t", nextLive, 4, "reply-4", graduated)).toBe(HALO_FRESH_REPLY_ITEM_TYPE);
  });
});
