import { useEffect, useEffectEvent, useRef, useState } from "react";

import { isElementOfAnyWindow } from "./ownerWindow";
import "./haloHoverPeek.halo.css";

// Long enough that crossing the button on the way elsewhere opens nothing.
const OPEN_DELAY_MS = 100;
// Time to travel between the button and its panel, or to correct a slip off the edge.
const CLOSE_DELAY_MS = 200;
const EDGE_SLACK_PX = 12;
const CONTEXT_MENU_OPEN_MS = 300;

const EDITABLE_SELECTOR = "input, textarea, [contenteditable]:not([contenteditable='false'])";
// Menus, pickers and tooltips a panel opens draw outside it.
const POPUP_LAYER_SELECTOR = "[data-base-ui-portal], [data-context-menu]";

interface HoverPeekOptions {
  /** Marks `<html>` with `data-halo-peek-<id>` while the panel shows. */
  readonly id: "sidebar" | "details";
  readonly document: Document;
  readonly triggerSelector: string;
  readonly panelSelector: string;
}

function closestElement(target: EventTarget | null, selector: string): Element | null {
  return isElementOfAnyWindow(target) ? target.closest(selector) : null;
}

function isNear(element: Element | null, event: PointerEvent): boolean {
  if (!element) return false;
  const rect = element.getBoundingClientRect();
  return (
    rect.width > 0 &&
    event.clientX >= rect.left - EDGE_SLACK_PX &&
    event.clientX <= rect.right + EDGE_SLACK_PX &&
    event.clientY >= rect.top - EDGE_SLACK_PX &&
    event.clientY <= rect.bottom + EDGE_SLACK_PX
  );
}

/** Shows a closed panel while the mouse rests on its toggle or on the panel itself. */
export function createHaloHoverPeek(
  { id, document: doc, triggerSelector, panelSelector }: HoverPeekOptions,
  onChange: (peeking: boolean) => void,
) {
  const root = doc.documentElement;
  const attribute = `data-halo-peek-${id}`;
  let enabled = false;
  let peeking = false;
  let overTrigger = false;
  // A panel closed with its own toggle must not come straight back under the resting mouse.
  let blocked = false;
  let contextMenuAt: number | null = null;
  let openTimer: ReturnType<typeof setTimeout> | undefined;
  let closeTimer: ReturnType<typeof setTimeout> | undefined;

  const cancelOpen = () => {
    clearTimeout(openTimer);
    openTimer = undefined;
  };
  const cancelClose = () => {
    clearTimeout(closeTimer);
    closeTimer = undefined;
  };
  const isHeld = () => {
    const panel = doc.querySelector(panelSelector);
    if (!panel) return false;
    const active = doc.activeElement;
    return (
      (active !== null && panel.contains(active) && active.matches(EDITABLE_SELECTOR)) ||
      panel.querySelector("[data-popup-open]") !== null
    );
  };
  const scheduleClose = () => {
    if (closeTimer !== undefined) return;
    closeTimer = setTimeout(() => {
      closeTimer = undefined;
      if (isHeld()) scheduleClose();
      else end();
    }, CLOSE_DELAY_MS);
  };
  const onPointerMove = (event: PointerEvent) => {
    if (contextMenuAt !== null && event.timeStamp - contextMenuAt > CONTEXT_MENU_OPEN_MS) {
      contextMenuAt = null;
    }
    if (
      event.buttons !== 0 ||
      closestElement(event.target, POPUP_LAYER_SELECTOR) ||
      isNear(doc.querySelector(panelSelector), event) ||
      isNear(doc.querySelector(triggerSelector), event)
    ) {
      cancelClose();
    } else {
      scheduleClose();
    }
  };
  // A native context menu takes the mouse out of the page while it is open.
  const onContextMenu = (event: MouseEvent) => {
    contextMenuAt = closestElement(event.target, panelSelector) ? event.timeStamp : null;
  };
  const onMouseLeave = () => {
    overTrigger = false;
    cancelOpen();
    if (peeking && contextMenuAt === null) scheduleClose();
  };
  const begin = () => {
    openTimer = undefined;
    peeking = true;
    root.setAttribute(attribute, "");
    doc.addEventListener("pointermove", onPointerMove, true);
    doc.addEventListener("contextmenu", onContextMenu, true);
    onChange(true);
  };
  const end = () => {
    cancelOpen();
    cancelClose();
    if (!peeking) return;
    peeking = false;
    blocked = overTrigger;
    contextMenuAt = null;
    root.removeAttribute(attribute);
    doc.removeEventListener("pointermove", onPointerMove, true);
    doc.removeEventListener("contextmenu", onContextMenu, true);
    onChange(false);
  };
  const onPointerOver = (event: PointerEvent) => {
    if (event.pointerType !== "mouse") return;
    if (!closestElement(event.target, triggerSelector)) {
      overTrigger = false;
      blocked = false;
      cancelOpen();
      return;
    }
    if (overTrigger) return;
    overTrigger = true;
    if (!enabled || blocked || peeking || event.buttons !== 0) return;
    cancelOpen();
    openTimer = setTimeout(begin, OPEN_DELAY_MS);
  };
  doc.addEventListener("pointerover", onPointerOver, true);
  root.addEventListener("mouseleave", onMouseLeave);

  return {
    /** Off while the panel is open for good, which also ends a peek. */
    setEnabled(next: boolean) {
      if (next === enabled) return;
      enabled = next;
      if (next) {
        blocked = overTrigger;
      } else {
        cancelOpen();
        end();
      }
    },
    end,
    dispose() {
      end();
      doc.removeEventListener("pointerover", onPointerOver, true);
      root.removeEventListener("mouseleave", onMouseLeave);
    },
  };
}

export function useHaloHoverPeek({
  enabled,
  id,
  document: doc,
  triggerSelector,
  panelSelector,
}: HoverPeekOptions & { readonly enabled: boolean }) {
  const [peeking, setPeeking] = useState(false);
  const controller = useRef<ReturnType<typeof createHaloHoverPeek> | null>(null);
  const startEnabled = useEffectEvent(() => enabled);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- owns the document pointer listeners that detect the hover
  useEffect(() => {
    const peek = createHaloHoverPeek(
      { id, document: doc, triggerSelector, panelSelector },
      setPeeking,
    );
    peek.setEnabled(startEnabled());
    controller.current = peek;
    return () => {
      controller.current = null;
      peek.dispose();
    };
  }, [id, doc, triggerSelector, panelSelector]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tells the listeners above when a click, shortcut or store opened the panel for good
  useEffect(() => {
    controller.current?.setEnabled(enabled);
  }, [enabled]);
  return { peeking: enabled && peeking, endPeek: () => controller.current?.end() };
}
