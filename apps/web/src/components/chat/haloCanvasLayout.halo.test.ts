import { describe, expect, it } from "vite-plus/test";
import { resolveChatCanvasLayout, type ChatCanvasPreview } from "./chatCanvasLayout";
import {
  HALO_SIDEBAR_DEFAULT_WIDTH,
  resolveHaloSidebarDefaultWidth,
} from "./haloCanvasLayout.halo";

const preview: ChatCanvasPreview = {
  key: "browser:1",
  width: null,
  position: null,
  source: { width: 1440, height: 900 },
};

describe("Halo chat canvas layout", () => {
  const withCard = (
    width: number,
    player: ChatCanvasPreview | null = null,
    cardWidth = 320,
    maxChatWidth = 736,
  ) =>
    resolveChatCanvasLayout({
      container: { width, height: 900 },
      maxChatWidth,
      composerHeight: 180,
      detailsCard: { left: width - cardWidth - 12, right: width - 12, bottom: 400 },
      preview: player,
    });

  it("centers chat symmetrically between the sidebar and details card and aligns with window center", () => {
    const viewportWidth = 1600;
    const sidebarWidth = resolveHaloSidebarDefaultWidth(viewportWidth);
    const cardWidth = 324;
    const canvasWidth = viewportWidth - sidebarWidth;
    const result = withCard(canvasWidth, null, cardWidth, 832);
    const detailsCardLeft = canvasWidth - cardWidth - 12;
    const rightGap = detailsCardLeft - (result.chat.left + result.chat.width);
    const chatCenterInWindow = sidebarWidth + result.chat.left + result.chat.width / 2;
    expect(result.chat).toEqual({ left: 48, width: 832, insetStart: 0, insetEnd: 336 });
    expect(rightGap).toBe(result.chat.left);
    expect(chatCenterInWindow).toBe(viewportWidth / 2);
  });

  it("still centers across the full canvas when no details card is inline", () => {
    const result = resolveChatCanvasLayout({
      container: { width: 1500, height: 900 },
      maxChatWidth: 736,
      composerHeight: 180,
      preview: null,
    });
    expect(result.chat).toEqual({ left: 382, width: 736, insetStart: 0, insetEnd: 0 });
  });

  it("narrows chat only after it reaches the left padding beside the card", () => {
    expect(withCard(1108, null, 280).chat).toMatchObject({ left: 48, width: 736 });
    expect(withCard(1028, null, 280).chat).toEqual({
      left: 48,
      width: 656,
      insetStart: 0,
      insetEnd: 276,
    });
    expect(withCard(1012, null, 280).chat).toMatchObject({ left: 48, width: 640 });
  });

  it("keeps chat inside its lane beside a resized preview on the left", () => {
    const player = { ...preview, width: 240, position: { x: 12, y: 200 } };
    expect(withCard(1228, player, 280).chat).toEqual({
      left: 264,
      width: 640,
      insetStart: 216,
      insetEnd: 276,
    });
  });
});

describe("Halo responsive sidebar default width", () => {
  it("scales smoothly with viewport width and clamps at compact and wide bounds", () => {
    expect(resolveHaloSidebarDefaultWidth(0)).toBe(HALO_SIDEBAR_DEFAULT_WIDTH);
    expect(resolveHaloSidebarDefaultWidth(1200)).toBe(280);
    expect(resolveHaloSidebarDefaultWidth(1512)).toBe(318);
    expect(resolveHaloSidebarDefaultWidth(1600)).toBe(336);
    expect(resolveHaloSidebarDefaultWidth(1920)).toBe(368);
  });
});
