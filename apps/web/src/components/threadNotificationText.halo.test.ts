import { mSource } from "gt-react";
import { describe, expect, it } from "vite-plus/test";

import { haloThreadNotificationText } from "./threadNotificationText.halo";

type Input = Parameters<typeof haloThreadNotificationText>[0];

const text = (
  overrides: Partial<Omit<Input, "thread">> & {
    readonly title?: string;
    readonly lastError?: string | null;
  } = {},
) => {
  const { title = "Fix the login bug", lastError = null, ...input } = overrides;
  return haloThreadNotificationText({
    kind: "completion",
    status: "ready",
    statusTitle: "Thread completed",
    projectTitle: "halo",
    thread: { title, source: { lastError } },
    m: mSource,
    ...input,
  });
};

describe("Halo thread notification text", () => {
  it("titles a completion with the chat and quotes the reply as plain text", () => {
    expect(
      text({
        reply: "## Fixed\n\nThe `session` cookie was **never** set. See [auth.ts](src/auth.ts).",
      }),
    ).toEqual({
      title: "Fix the login bug",
      body: "Fixed The session cookie was never set. See auth.ts.",
    });
  });

  it("cuts a long reply at a word and marks the cut", () => {
    const { body } = text({ reply: "word ".repeat(60) });
    expect(body.length).toBeLessThanOrEqual(160);
    expect(body.endsWith("word…")).toBe(true);
  });

  it("says what happened when there is no reply to quote", () => {
    expect(text({ reply: null }).body).toBe("Thread completed");
    expect(text({ reply: "```ts\nconst a = 1;\n```" }).body).toBe("Thread completed");
  });

  it("quotes the error of a failed run, not the last reply", () => {
    expect(
      text({
        kind: "input",
        status: "failed",
        statusTitle: "Thread failed",
        reply: "Trying again.",
        lastError: "Provider process exited with code 1",
      }).body,
    ).toBe("Provider process exited with code 1");
  });

  it("keeps the status as the body of a request", () => {
    expect(
      text({
        kind: "input",
        status: "approval",
        statusTitle: "Approval needed",
        reply: "I need to run a command.",
      }),
    ).toEqual({ title: "Fix the login bug", body: "Approval needed" });
  });

  it("falls back to the project, then the status, for an unnamed chat", () => {
    expect(text({ title: "New thread" }).title).toBe("halo");
    expect(text({ title: " ", projectTitle: undefined }).title).toBe("Thread completed");
  });
});
