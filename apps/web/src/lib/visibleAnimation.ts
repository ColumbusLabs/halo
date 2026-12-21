interface ObservedAnimation {
  element: HTMLElement | SVGElement;
  intersecting: boolean;
}

interface HaloFocusBridge {
  readonly onWindowFocusChange?: (listener: (focused: boolean) => void) => () => void;
}

interface DocumentAnimationObserver {
  readonly doc: Document;
  readonly view: Window | null;
  readonly animations: Map<Element, ObservedAnimation>;
  readonly observer: IntersectionObserver;
  readonly reducedMotion: MediaQueryList | null;
  windowFocused: boolean;
  readonly updateAnimation: (animation: ObservedAnimation) => void;
  readonly dispose: () => void;
}

const documentObservers = new Map<Document, DocumentAnimationObserver>();

function readInitialWindowFocused(doc: Document): boolean {
  if (typeof doc.hasFocus !== "function") return true;
  return doc.hasFocus();
}

function getOrCreateDocumentObserver(doc: Document): DocumentAnimationObserver | null {
  const existing = documentObservers.get(doc);
  if (existing) return existing;

  const view =
    doc.defaultView ?? (typeof window !== "undefined" && doc === document ? window : null);
  const IntersectionObserverCtor =
    view?.IntersectionObserver ??
    (typeof IntersectionObserver !== "undefined" ? IntersectionObserver : undefined);
  if (typeof IntersectionObserverCtor === "undefined") return null;

  const animations = new Map<Element, ObservedAnimation>();
  const reducedMotion =
    typeof view?.matchMedia === "function"
      ? view.matchMedia("(prefers-reduced-motion: reduce)")
      : null;

  let windowFocused = readInitialWindowFocused(doc);

  const updateAnimation = (animation: ObservedAnimation) => {
    const running =
      animation.intersecting &&
      doc.visibilityState === "visible" &&
      windowFocused &&
      !reducedMotion?.matches;
    animation.element.style.setProperty(
      "--visible-animation-state",
      running ? "running" : "paused",
    );
    animation.element.style.setProperty(
      "--visible-animation-will-change",
      running ? "transform" : "auto",
    );
  };

  const updateAnimations = () => {
    for (const animation of animations.values()) updateAnimation(animation);
  };

  const handleVisibilityChange = () => {
    if (doc.visibilityState === "visible" && typeof doc.hasFocus === "function" && doc.hasFocus()) {
      windowFocused = true;
    }
    updateAnimations();
  };

  const handleWindowFocus = () => {
    windowFocused = true;
    updateAnimations();
  };

  const handleWindowBlur = () => {
    windowFocused = false;
    updateAnimations();
  };

  const observer = new IntersectionObserverCtor((entries, source) => {
    if (source !== observer) return;
    for (const entry of entries) {
      const animation = animations.get(entry.target);
      if (!animation) continue;
      animation.intersecting = entry.isIntersecting;
      updateAnimation(animation);
    }
  });

  reducedMotion?.addEventListener("change", updateAnimations);
  doc.addEventListener("visibilitychange", handleVisibilityChange);
  view?.addEventListener("focus", handleWindowFocus);
  view?.addEventListener("blur", handleWindowBlur);
  const haloBridge = (view as (Window & { haloDesktopBridge?: HaloFocusBridge }) | null)
    ?.haloDesktopBridge;
  const unsubscribeDesktopFocus =
    haloBridge?.onWindowFocusChange?.((focused) => {
      windowFocused = focused;
      updateAnimations();
    }) ?? null;

  const state: DocumentAnimationObserver = {
    doc,
    view,
    animations,
    observer,
    reducedMotion,
    get windowFocused() {
      return windowFocused;
    },
    set windowFocused(value: boolean) {
      windowFocused = value;
    },
    updateAnimation,
    dispose() {
      observer.disconnect();
      reducedMotion?.removeEventListener("change", updateAnimations);
      doc.removeEventListener("visibilitychange", handleVisibilityChange);
      view?.removeEventListener("focus", handleWindowFocus);
      view?.removeEventListener("blur", handleWindowBlur);
      unsubscribeDesktopFocus?.();
      documentObservers.delete(doc);
    },
  };

  documentObservers.set(doc, state);
  return state;
}

export function observeVisibleAnimation(element: HTMLElement | SVGElement | null) {
  if (element === null) return;
  element.style.setProperty("--visible-animation-state", "paused");
  element.style.setProperty("--visible-animation-will-change", "auto");
  const ownerDoc = element.ownerDocument;
  if (!ownerDoc) return;

  const docObserver = getOrCreateDocumentObserver(ownerDoc);
  if (docObserver === null) return;

  const animation: ObservedAnimation = { element, intersecting: false };
  docObserver.animations.set(element, animation);
  docObserver.observer.observe(element);

  return () => {
    if (docObserver.animations.get(element) !== animation) return;
    docObserver.animations.delete(element);
    docObserver.observer.unobserve(element);
    element.style.setProperty("--visible-animation-state", "paused");
    element.style.setProperty("--visible-animation-will-change", "auto");
    if (docObserver.animations.size === 0) {
      docObserver.dispose();
    }
  };
}
