import { describe, expect, it } from "vite-plus/test";

import { haloWorkFileLabel } from "./haloWorkLabels.halo";
import { workEntryDisplayLabel } from "./MessagesTimeline.logic";

describe("haloWorkLabels", () => {
  it("formats Unix and Windows paths as basenames", () => {
    expect(haloWorkFileLabel("/Users/zach/project/src/components/App.tsx")).toBe("App.tsx");
    expect(haloWorkFileLabel("src/components/chat/MessagesTimeline.tsx")).toBe(
      "MessagesTimeline.tsx",
    );
    expect(haloWorkFileLabel("C:\\repo\\src\\index.ts")).toBe("index.ts");
    expect(haloWorkFileLabel("   ")).toBe("");
  });

  it("shows file basenames in workEntryDisplayLabel for read and edit entries", () => {
    expect(
      workEntryDisplayLabel(
        {
          id: "read-1",
          createdAt: "2026-01-01T00:00:00Z",
          label: "Read file",
          tone: "tool",
          itemType: "dynamic_tool",
          requestKind: "file-read",
          changedFiles: ["/workspace/src/deep/nested/Button.tsx"],
          toolLifecycleStatus: "completed",
        },
        "/workspace",
      ),
    ).toBe("Read Button.tsx");

    expect(
      workEntryDisplayLabel(
        {
          id: "edit-1",
          createdAt: "2026-01-01T00:00:00Z",
          label: "Edited file",
          tone: "tool",
          itemType: "file_change",
          requestKind: "file-change",
          changedFiles: [
            "/workspace/src/deep/nested/First.tsx",
            "/workspace/src/deep/nested/Second.tsx",
          ],
          toolLifecycleStatus: "completed",
        },
        "/workspace",
      ),
    ).toBe("First.tsx +1 more");
  });
});
