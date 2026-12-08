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
});
