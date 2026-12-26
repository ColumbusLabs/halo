import { describe, expect, it, onTestFinished, vi } from "vite-plus/test";

import { observeVisibleAnimation } from "./visibleAnimation";

function createPopoutIframe() {
  const iframe = document.createElement("iframe");
  iframe.style.cssText = "width: 300px; height: 200px; border: 0;";
  document.body.append(iframe);
  onTestFinished(() => iframe.remove());
  const doc = iframe.contentDocument!;
  const win = iframe.contentWindow!;
  doc.open();
  doc.write("<!doctype html><html><body></body></html>");
  doc.close();
  return { iframe, doc, win };
}

describe("observeVisibleAnimation popout owner document tracking", () => {
  it("keeps visible windows running without focus or after blur while tracking visibility per owner document", async () => {
    const mainHasFocusSpy = vi.spyOn(document, "hasFocus").mockReturnValue(false);
    onTestFinished(() => mainHasFocusSpy.mockRestore());

    const mainEl = document.createElement("div");
    mainEl.style.cssText = "width: 24px; height: 24px;";
    document.body.append(mainEl);
    onTestFinished(() => mainEl.remove());

    const { doc: popoutDoc, win: popoutWin } = createPopoutIframe();
    const popoutHasFocusSpy = vi.spyOn(popoutDoc, "hasFocus").mockReturnValue(false);
    onTestFinished(() => popoutHasFocusSpy.mockRestore());

    const popoutEl = popoutDoc.createElement("div");
    popoutEl.style.cssText = "width: 24px; height: 24px;";
    popoutDoc.body.append(popoutEl);

    const stopMain = observeVisibleAnimation(mainEl);
    const stopPopout = observeVisibleAnimation(popoutEl);
    onTestFinished(() => stopMain?.());
    onTestFinished(() => stopPopout?.());

    // Intersecting elements in visible windows run immediately even when neither document has focus.
    await vi.waitFor(() => {
      expect(mainEl.style.getPropertyValue("--visible-animation-state")).toBe("running");
      expect(popoutEl.style.getPropertyValue("--visible-animation-state")).toBe("running");
    });

    // Blurring either window keeps animations running while the windows remain visible.
    window.dispatchEvent(new Event("blur"));
    expect(mainEl.style.getPropertyValue("--visible-animation-state")).toBe("running");
    expect(popoutEl.style.getPropertyValue("--visible-animation-state")).toBe("running");

    popoutWin.dispatchEvent(new Event("blur"));
    expect(popoutEl.style.getPropertyValue("--visible-animation-state")).toBe("running");
    expect(mainEl.style.getPropertyValue("--visible-animation-state")).toBe("running");

    // Hiding the main document pauses only the main element, and showing it resumes without focus.
    const originalMainVisibility = Object.getOwnPropertyDescriptor(document, "visibilityState");
    onTestFinished(() => {
      if (originalMainVisibility) {
        Object.defineProperty(document, "visibilityState", originalMainVisibility);
      } else {
        delete (document as { visibilityState?: DocumentVisibilityState }).visibilityState;
      }
    });
    let mainVisibility: DocumentVisibilityState = "hidden";
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      get: () => mainVisibility,
    });
    document.dispatchEvent(new Event("visibilitychange"));
    expect(mainEl.style.getPropertyValue("--visible-animation-state")).toBe("paused");
    expect(popoutEl.style.getPropertyValue("--visible-animation-state")).toBe("running");

    mainVisibility = "visible";
    document.dispatchEvent(new Event("visibilitychange"));
    expect(mainEl.style.getPropertyValue("--visible-animation-state")).toBe("running");
    expect(popoutEl.style.getPropertyValue("--visible-animation-state")).toBe("running");

    // Hiding the popout document pauses only the popout element, and showing it resumes without focus.
    let popoutVisibility: DocumentVisibilityState = "hidden";
    Object.defineProperty(popoutDoc, "visibilityState", {
      configurable: true,
      get: () => popoutVisibility,
    });
    popoutDoc.dispatchEvent(new Event("visibilitychange"));
    expect(popoutEl.style.getPropertyValue("--visible-animation-state")).toBe("paused");
    expect(mainEl.style.getPropertyValue("--visible-animation-state")).toBe("running");

    popoutVisibility = "visible";
    popoutDoc.dispatchEvent(new Event("visibilitychange"));
    expect(popoutEl.style.getPropertyValue("--visible-animation-state")).toBe("running");
    expect(mainEl.style.getPropertyValue("--visible-animation-state")).toBe("running");
  });
});
