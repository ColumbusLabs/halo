import { isWindowInView, subscribeWindowInView } from "./documentActivity";

interface ObservedAnimation {
  element: HTMLElement | SVGElement;
  intersecting: boolean;
}

interface DocumentAnimationObserver {
  readonly animations: Map<Element, ObservedAnimation>;
  readonly observer: IntersectionObserver;
  readonly dispose: () => void;
}

const documentObservers = new Map<Document, DocumentAnimationObserver>();

function getOrCreateDocumentObserver(doc: Document): DocumentAnimationObserver | null {
  const existing = documentObservers.get(doc);
  if (existing) return existing;

  const view =
    doc.defaultView ?? (typeof window !== "undefined" && doc === window.document ? window : null);
  if (view === null) return null;
  const IntersectionObserverCtor =
    view.IntersectionObserver ??
    (typeof IntersectionObserver !== "undefined" ? IntersectionObserver : undefined);
  if (typeof IntersectionObserverCtor === "undefined") return null;

  const animations = new Map<Element, ObservedAnimation>();
  const reducedMotion =
    typeof view.matchMedia === "function"
      ? view.matchMedia("(prefers-reduced-motion: reduce)")
      : null;

  const updateAnimation = (animation: ObservedAnimation) => {
    const running = animation.intersecting && isWindowInView(view) && !reducedMotion?.matches;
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
  const unsubscribeVisibility = subscribeWindowInView(updateAnimations, view);

  const state: DocumentAnimationObserver = {
    animations,
    observer,
    dispose() {
      observer.disconnect();
      reducedMotion?.removeEventListener("change", updateAnimations);
      unsubscribeVisibility();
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
