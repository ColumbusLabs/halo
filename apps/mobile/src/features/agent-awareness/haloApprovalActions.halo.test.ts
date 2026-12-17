import { describe, expect, it } from "vite-plus/test";

import {
  HALO_APPROVE_ACTION,
  HALO_DENY_ACTION,
  parseHaloApprovalAction,
} from "./haloApprovalActionParse.halo";

function makeResponse(actionIdentifier: unknown, data: unknown) {
  return {
    actionIdentifier,
    notification: {
      request: {
        identifier: "notif-1",
        content: { data },
      },
    },
  };
}

describe("parseHaloApprovalAction", () => {
  const validData = {
    deepLink: "/threads/env-1/thread-1",
    environmentId: "env-1",
    threadId: "thread-1",
    requestId: "req-1",
  };

  it("parses approve actions as accept", () => {
    expect(parseHaloApprovalAction(makeResponse(HALO_APPROVE_ACTION, validData))).toEqual({
      environmentId: "env-1",
      threadId: "thread-1",
      requestId: "req-1",
      decision: "accept",
    });
  });

  it("parses deny actions as decline", () => {
    expect(parseHaloApprovalAction(makeResponse(HALO_DENY_ACTION, validData))).toEqual({
      environmentId: "env-1",
      threadId: "thread-1",
      requestId: "req-1",
      decision: "decline",
    });
  });

  it("returns null for default tap or unknown action identifiers", () => {
    expect(
      parseHaloApprovalAction(
        makeResponse("expo.modules.notifications.actions.DEFAULT", validData),
      ),
    ).toBeNull();
    expect(parseHaloApprovalAction(makeResponse("OTHER_ACTION", validData))).toBeNull();
    expect(parseHaloApprovalAction(makeResponse(undefined, validData))).toBeNull();
  });

  it("rejects missing, empty, non-string, or oversized fields", () => {
    const exactLimit = "a".repeat(512);
    const overLimit = "a".repeat(513);

    expect(
      parseHaloApprovalAction(
        makeResponse(HALO_APPROVE_ACTION, {
          environmentId: exactLimit,
          threadId: exactLimit,
          requestId: exactLimit,
        }),
      ),
    ).toEqual({
      environmentId: exactLimit,
      threadId: exactLimit,
      requestId: exactLimit,
      decision: "accept",
    });

    for (const invalidData of [
      null,
      undefined,
      [],
      { threadId: "t", requestId: "r" },
      { environmentId: "e", requestId: "r" },
      { environmentId: "e", threadId: "t" },
      { environmentId: "", threadId: "t", requestId: "r" },
      { environmentId: "   ", threadId: "t", requestId: "r" },
      { environmentId: "e", threadId: 123, requestId: "r" },
      { environmentId: "e", threadId: "t", requestId: null },
      { environmentId: overLimit, threadId: "t", requestId: "r" },
      { environmentId: "e", threadId: overLimit, requestId: "r" },
      { environmentId: "e", threadId: "t", requestId: overLimit },
    ]) {
      expect(parseHaloApprovalAction(makeResponse(HALO_APPROVE_ACTION, invalidData))).toBeNull();
    }

    expect(parseHaloApprovalAction(null)).toBeNull();
    expect(parseHaloApprovalAction({})).toBeNull();
    expect(parseHaloApprovalAction({ actionIdentifier: HALO_APPROVE_ACTION })).toBeNull();
  });
});
