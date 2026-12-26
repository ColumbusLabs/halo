// Desktop keeps this page unthrottled while a thread pop-out is open, and an unthrottled
// page reads as visible even when its window is minimized or hidden.
let desktopWindowHidden = false;
const desktopWindowHiddenListeners = new Set<() => void>();
if (typeof window !== "undefined") {
  const onHiddenChange = window.desktopBridge?.onWindowHiddenStateChange;
  if (typeof onHiddenChange === "function") {
    onHiddenChange((hidden) => {
      if (desktopWindowHidden === hidden) return;
      desktopWindowHidden = hidden;
      for (const listener of desktopWindowHiddenListeners) listener();
    });
  }
}

function isMainDocument(doc: Document): boolean {
  return typeof window !== "undefined" && doc === window.document;
}

export function isDocumentVisible(doc: Document): boolean {
  return doc.visibilityState === "visible" && !(desktopWindowHidden && isMainDocument(doc));
}

export function subscribeDocumentVisibility(doc: Document, listener: () => void): () => void {
  const trackNativeHidden = isMainDocument(doc);
  doc.addEventListener("visibilitychange", listener);
  if (trackNativeHidden) {
    desktopWindowHiddenListeners.add(listener);
  }
  return () => {
    doc.removeEventListener("visibilitychange", listener);
    if (trackNativeHidden) {
      desktopWindowHiddenListeners.delete(listener);
    }
  };
}
