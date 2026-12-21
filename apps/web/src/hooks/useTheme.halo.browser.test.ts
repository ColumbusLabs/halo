import { describe, expect, it, vi } from "vite-plus/test";

import "../index.css";
import "../haloTheme.halo.css";
import {
  GROVE_THEME,
  HALO_CHARCOAL_THEME,
  OCEAN_THEME,
  THEME_APPEARANCE_MODE_STORAGE_KEY,
  THEME_HALVES_STORAGE_KEY,
} from "../themePalette";
import * as theme from "./useTheme";

class FakeMediaQueryList extends EventTarget {
  constructor(public matches: boolean) {
    super();
  }
  media = "(prefers-color-scheme: dark)";
  flip(matches: boolean) {
    this.matches = matches;
    this.dispatchEvent(new Event("change"));
  }
}

const realMatchMedia = window.matchMedia;

function setupThemeTest(options: {
  systemDark: boolean;
  storage?: Record<string, string>;
  haloSetWindowTheme?: ReturnType<typeof vi.fn>;
  desktopSetTheme?: ReturnType<typeof vi.fn>;
}) {
  localStorage.clear();
  for (const [key, value] of Object.entries(options.storage ?? {})) {
    localStorage.setItem(key, value);
  }
  document.documentElement.classList.remove("dark");
  delete document.documentElement.dataset.themeId;
  document.documentElement.style.backgroundColor = "";
  document.body.style.backgroundColor = "";

  const prevDesktopBridge = window.desktopBridge;
  const prevHaloBridge = (window as { haloDesktopBridge?: unknown }).haloDesktopBridge;
  (window as { desktopBridge?: unknown }).desktopBridge = options.desktopSetTheme
    ? { setTheme: options.desktopSetTheme }
    : undefined;
  (window as { haloDesktopBridge?: unknown }).haloDesktopBridge = options.haloSetWindowTheme
    ? { setWindowTheme: options.haloSetWindowTheme }
    : undefined;

  const mq = new FakeMediaQueryList(options.systemDark);
  window.matchMedia = ((query: string) =>
    query === mq.media ? mq : realMatchMedia.call(window, query)) as typeof window.matchMedia;

  theme.refreshTheme();

  return {
    mq,
    [Symbol.dispose]: () => {
      window.matchMedia = realMatchMedia;
      (window as { desktopBridge?: unknown }).desktopBridge = prevDesktopBridge;
      (window as { haloDesktopBridge?: unknown }).haloDesktopBridge = prevHaloBridge;
      localStorage.clear();
      document.documentElement.classList.remove("dark");
      delete document.documentElement.dataset.themeId;
    },
  };
}

describe("Halo theme IPC and legacy halo-charcoal", () => {
  it("uses haloDesktopBridge.setWindowTheme without sending duplicate desktopBridge.setTheme IPC", () => {
    const haloSetWindowTheme = vi.fn(async () => undefined);
    const desktopSetTheme = vi.fn(async () => undefined);

    using _env = setupThemeTest({
      systemDark: true,
      storage: {
        "t3code:theme": OCEAN_THEME.id,
        [THEME_APPEARANCE_MODE_STORAGE_KEY]: "dark",
      },
      haloSetWindowTheme,
      desktopSetTheme,
    });

    expect(haloSetWindowTheme).toHaveBeenCalledTimes(1);
    expect(haloSetWindowTheme).toHaveBeenCalledWith(
      expect.objectContaining({
        themeSource: "dark",
        backgroundColor: expect.stringMatching(/^oklch|^rgb|^#/),
      }),
    );
    expect(desktopSetTheme).not.toHaveBeenCalled();

    theme.setTheme(GROVE_THEME.id);
    expect(haloSetWindowTheme).toHaveBeenCalledTimes(2);
    expect(desktopSetTheme).not.toHaveBeenCalled();
  });

  it("falls back to desktopBridge.setTheme when haloDesktopBridge.setWindowTheme is absent", () => {
    const desktopSetTheme = vi.fn(async () => undefined);

    using _env = setupThemeTest({
      systemDark: false,
      storage: {
        "t3code:theme": "light",
        [THEME_APPEARANCE_MODE_STORAGE_KEY]: "light",
      },
      desktopSetTheme,
    });

    expect(desktopSetTheme).toHaveBeenCalledTimes(1);
    expect(desktopSetTheme).toHaveBeenCalledWith("light");
  });

  it("normalizes legacy halo-charcoal in browser storage across light and system modes", () => {
    using env = setupThemeTest({
      systemDark: false,
      storage: {
        "t3code:theme": HALO_CHARCOAL_THEME.id,
        [THEME_APPEARANCE_MODE_STORAGE_KEY]: "light",
      },
    });

    expect(theme.getThemeSnapshot().resolvedTheme).toBe("light");
    expect(document.documentElement.classList.contains("dark")).toBe(false);
    expect(document.documentElement.dataset.themeId).toBeUndefined();

    // System mode follows OS changes cleanly.
    theme.setAppearanceMode("system");
    const unsubscribe = theme.subscribeRenderedAppearance(() => {});
    expect(theme.getRenderedAppearance()).toBe("light");
    env.mq.flip(true);
    expect(theme.getRenderedAppearance()).toBe("dark");
    expect(document.documentElement.classList.contains("dark")).toBe(true);
    expect(document.documentElement.dataset.themeId).toBeUndefined();
    unsubscribe();
  });

  it("honors custom halves when legacy halo-charcoal is saved as the dark half on a themed base", () => {
    using env = setupThemeTest({
      systemDark: true,
      storage: {
        "t3code:theme": GROVE_THEME.id,
        [THEME_APPEARANCE_MODE_STORAGE_KEY]: "system",
        [THEME_HALVES_STORAGE_KEY]: JSON.stringify({ dark: HALO_CHARCOAL_THEME.id }),
      },
    });

    const unsubscribe = theme.subscribeRenderedAppearance(() => {});
    expect(theme.getThemeSnapshot().resolvedTheme).toBe("dark");
    expect(document.documentElement.classList.contains("dark")).toBe(true);
    expect(document.documentElement.dataset.themeId).toBeUndefined();

    env.mq.flip(false);
    expect(theme.getThemeSnapshot().resolvedTheme).toBe("light");
    expect(document.documentElement.classList.contains("dark")).toBe(false);
    expect(document.documentElement.dataset.themeId).toBe(GROVE_THEME.id);
    unsubscribe();
  });
});
