import { describe, expect, it } from "vite-plus/test";

import { sanitizeLastOpenedChatModel } from "./lastOpenedChatModel.halo";

describe("sanitizeLastOpenedChatModel", () => {
  it("restores a saved model and drops malformed ones", () => {
    const lastOpenedChatModel = {
      environmentId: "env-a",
      instanceId: "claudeAgent",
      model: "claude-sonnet-4-6",
    };
    expect(sanitizeLastOpenedChatModel({ lastOpenedChatModel })).toEqual({ lastOpenedChatModel });
    expect(
      sanitizeLastOpenedChatModel({ lastOpenedChatModel: { environmentId: "env-a" } }),
    ).toStrictEqual({});
    expect(sanitizeLastOpenedChatModel({})).toStrictEqual({});
  });
});
