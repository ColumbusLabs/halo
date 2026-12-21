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
  it("tracks focus and visibility per owner document so main window blur does not pause popouts", async () => {
    const mainEl = document.createElement("div");
    mainEl.style.cssText = "width: 24px; height: 24px;";
    document.body.append(mainEl);
    onTestFinished(() => mainEl.remove());

    const { doc: popoutDoc, win: popoutWin } = createPopoutIframe();
    const popoutEl = popoutDoc.createElement("div");
    popoutEl.style.cssText = "width: 24px; height: 24px;";
    popoutDoc.body.append(popoutEl);

    const stopMain = observeVisibleAnimation(mainEl);
    const stopPopout = observeVisibleAnimation(popoutEl);
    onTestFinished(() => stopMain?.());
    onTestFinished(() => stopPopout?.());

    // Focus both windows so intersecting elements begin running.
    window.dispatchEvent(new Event("focus"));
    popoutWin.dispatchEvent(new Event("focus"));

    await vi.waitFor(() => {
      expect(mainEl.style.getPropertyValue("--visible-animation-state")).toBe("running");
      expect(popoutEl.style.getPropertyValue("--visible-animation-state")).toBe("running");
    });

    // Blurring the main window must pause only the main window element, keeping the popout running.
    window.dispatchEvent(new Event("blur"));
    expect(mainEl.style.getPropertyValue("--visible-animation-state")).toBe("paused");
    expect(popoutEl.style.getPropertyValue("--visible-animation-state")).toBe("running");

    // Blurring the popout pauses only the popout; re-focusing resumes it.
    window.dispatchEvent(new Event("focus"));
    expect(mainEl.style.getPropertyValue("--visible-animation-state")).toBe("running");

    popoutWin.dispatchEvent(new Event("blur"));
    expect(popoutEl.style.getPropertyValue("--visible-animation-state")).toBe("paused");
    expect(mainEl.style.getPropertyValue("--visible-animation-state")).toBe("running");

    popoutWin.dispatchEvent(new Event("focus"));
    expect(popoutEl.style.getPropertyValue("--visible-animation-state")).toBe("running");

    // Hiding the popout document pauses only the popout element, and showing it resumes it.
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
  });
});
