import type { DesktopTheme } from "@t3tools/contracts/ipc";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- Pre-window startup reads a tiny JSON file synchronously before BrowserWindow creation.
import * as NodeFS from "node:fs";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- Pre-window startup reads a tiny JSON file synchronously before BrowserWindow creation.
import * as NodePath from "node:path";

import {
  HALO_DARK_WINDOW_BACKGROUND,
  HALO_LIGHT_WINDOW_BACKGROUND,
} from "../haloDesktopIdentity.halo.ts";

export const HALO_SET_WINDOW_THEME_CHANNEL = "desktop:halo-set-window-theme";
const HALO_WINDOW_THEME_FILE = "halo-window-theme.json";

export interface HaloWindowThemeState {
  readonly themeSource: DesktopTheme;
  readonly backgroundColor: string;
}

function isDesktopTheme(value: unknown): value is DesktopTheme {
  return value === "light" || value === "dark" || value === "system";
}

function toHexByte(value: number): string {
  return Math.max(0, Math.min(255, Math.round(value)))
    .toString(16)
    .padStart(2, "0");
}

/**
 * Normalizes a hex (`#rgb` / `#rrggbb`), `rgb(...)`, `rgba(...)`, or `color(srgb ...)` color
 * into a 6-digit lowercase `#rrggbb` hex string for Electron's `BrowserWindow` background.
 */
export function normalizeHaloWindowBackgroundColor(
  value: string | null | undefined,
): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim().toLowerCase();
  if (trimmed.length === 0) return null;

  const shortHex = /^#([0-9a-f]{3})$/u.exec(trimmed);
  if (shortHex?.[1]) {
    const [r, g, b] = shortHex[1];
    return `#${r}${r}${g}${g}${b}${b}`;
  }

  const fullHex = /^#([0-9a-f]{6})$/u.exec(trimmed);
  if (fullHex?.[1]) {
    return `#${fullHex[1]}`;
  }

  const rgbMatch =
    /^rgba?\(\s*(\d+(?:\.\d+)?)\s*[, ]\s*(\d+(?:\.\d+)?)\s*[, ]\s*(\d+(?:\.\d+)?)(?:\s*(?:,|\/)\s*(\d+(?:\.\d+)?%?))?\s*\)$/u.exec(
      trimmed,
    );
  if (rgbMatch) {
    const alphaRaw = rgbMatch[4];
    if (alphaRaw !== undefined) {
      const alpha = alphaRaw.endsWith("%") ? Number(alphaRaw.slice(0, -1)) / 100 : Number(alphaRaw);
      if (!Number.isFinite(alpha) || alpha <= 0) return null;
    }
    const r = Number(rgbMatch[1]);
    const g = Number(rgbMatch[2]);
    const b = Number(rgbMatch[3]);
    if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b)) {
      return `#${toHexByte(r)}${toHexByte(g)}${toHexByte(b)}`;
    }
  }

  const srgbMatch =
    /^color\(\s*srgb\s+([0-9.]+)\s+([0-9.]+)\s+([0-9.]+)(?:\s*\/\s*([0-9.]+%?))?\s*\)$/u.exec(
      trimmed,
    );
  if (srgbMatch) {
    const alphaRaw = srgbMatch[4];
    if (alphaRaw !== undefined) {
      const alpha = alphaRaw.endsWith("%") ? Number(alphaRaw.slice(0, -1)) / 100 : Number(alphaRaw);
      if (!Number.isFinite(alpha) || alpha <= 0) return null;
    }
    const r = Number(srgbMatch[1]) * 255;
    const g = Number(srgbMatch[2]) * 255;
    const b = Number(srgbMatch[3]) * 255;
    if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b)) {
      return `#${toHexByte(r)}${toHexByte(g)}${toHexByte(b)}`;
    }
  }

  return null;
}

function isHexColorDark(hex: string): boolean {
  const r = parseInt(hex.slice(1, 3), 16);
  const g = parseInt(hex.slice(3, 5), 16);
  const b = parseInt(hex.slice(5, 7), 16);
  // Relative sRGB luma threshold (0-255 scale).
  return 0.299 * r + 0.587 * g + 0.114 * b < 128;
}

function defaultHaloWindowBackgroundColor(shouldUseDarkColors: boolean): string {
  return shouldUseDarkColors ? HALO_DARK_WINDOW_BACKGROUND : HALO_LIGHT_WINDOW_BACKGROUND;
}

function haloWindowThemeFilePath(stateDir: string): string {
  return NodePath.join(stateDir, HALO_WINDOW_THEME_FILE);
}

function parsePersistedHaloWindowTheme(raw: string): HaloWindowThemeState | null {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null) return null;
    const record = parsed as Record<string, unknown>;
    if (!isDesktopTheme(record.themeSource)) return null;
    const backgroundColor = normalizeHaloWindowBackgroundColor(
      typeof record.backgroundColor === "string" ? record.backgroundColor : null,
    );
    if (backgroundColor === null) return null;
    return { themeSource: record.themeSource, backgroundColor };
  } catch {
    return null;
  }
}

export function readPersistedHaloWindowTheme(stateDir: string): HaloWindowThemeState | null {
  try {
    const raw = NodeFS.readFileSync(haloWindowThemeFilePath(stateDir), "utf8");
    return parsePersistedHaloWindowTheme(raw);
  } catch {
    return null;
  }
}

function writePersistedHaloWindowTheme(
  stateDir: string,
  state: HaloWindowThemeState,
): HaloWindowThemeState {
  const normalizedBackground =
    normalizeHaloWindowBackgroundColor(state.backgroundColor) ??
    defaultHaloWindowBackgroundColor(state.themeSource === "dark");
  const normalized: HaloWindowThemeState = {
    themeSource: state.themeSource,
    backgroundColor: normalizedBackground,
  };
  try {
    NodeFS.mkdirSync(stateDir, { recursive: true });
    NodeFS.writeFileSync(
      haloWindowThemeFilePath(stateDir),
      `${JSON.stringify(normalized)}\n`,
      "utf8",
    );
  } catch {
    // Non-fatal: the window still falls back to Halo's default canvas background.
  }
  return normalized;
}

let liveWindowTheme: HaloWindowThemeState | null = null;

export function getLiveHaloWindowTheme(): HaloWindowThemeState | null {
  return liveWindowTheme;
}

export function setLiveHaloWindowTheme(state: HaloWindowThemeState | null): void {
  liveWindowTheme = state;
}

export function setLiveHaloWindowThemeSource(themeSource: DesktopTheme): void {
  if (liveWindowTheme === null) return;
  liveWindowTheme = {
    ...liveWindowTheme,
    themeSource,
  };
}

export function resolveHaloWindowBackgroundColor(
  shouldUseDarkColors: boolean,
  persisted: HaloWindowThemeState | null = liveWindowTheme,
): string {
  const fallback = defaultHaloWindowBackgroundColor(shouldUseDarkColors);
  if (persisted === null) return fallback;
  const normalized = normalizeHaloWindowBackgroundColor(persisted.backgroundColor);
  if (normalized === null) return fallback;
  // If OS appearance switched while following system, never paint a stale dark/light mismatch.
  if (persisted.themeSource === "system" && isHexColorDark(normalized) !== shouldUseDarkColors) {
    return fallback;
  }
  if (persisted.themeSource === "dark" && !shouldUseDarkColors) {
    return fallback;
  }
  if (persisted.themeSource === "light" && shouldUseDarkColors) {
    return fallback;
  }
  return normalized;
}

export function loadPersistedHaloWindowTheme(stateDir: string): HaloWindowThemeState | null {
  const persisted = readPersistedHaloWindowTheme(stateDir);
  if (persisted !== null) {
    liveWindowTheme = persisted;
  }
  return persisted;
}

export function persistHaloWindowTheme(input: {
  readonly stateDir: string;
  readonly themeSource: DesktopTheme;
  readonly backgroundColor: string | null | undefined;
  readonly shouldUseDarkColors: boolean;
}): HaloWindowThemeState {
  const backgroundColor =
    normalizeHaloWindowBackgroundColor(input.backgroundColor) ??
    defaultHaloWindowBackgroundColor(
      input.themeSource === "system" ? input.shouldUseDarkColors : input.themeSource === "dark",
    );
  const persisted = writePersistedHaloWindowTheme(input.stateDir, {
    themeSource: input.themeSource,
    backgroundColor,
  });
  liveWindowTheme = persisted;
  return persisted;
}

/**
 * Updates the persisted theme source from upstream `setTheme` IPC without overwriting a saved
 * custom canvas color that still matches the resolved light/dark polarity.
 */
export function persistHaloWindowThemeSource(input: {
  readonly stateDir: string;
  readonly themeSource: DesktopTheme;
  readonly shouldUseDarkColors: boolean;
}): HaloWindowThemeState {
  const effectiveDark =
    input.themeSource === "system" ? input.shouldUseDarkColors : input.themeSource === "dark";
  const existing = liveWindowTheme ?? readPersistedHaloWindowTheme(input.stateDir);
  const existingColor =
    existing !== null ? normalizeHaloWindowBackgroundColor(existing.backgroundColor) : null;
  const backgroundColor =
    existingColor !== null && isHexColorDark(existingColor) === effectiveDark
      ? existingColor
      : defaultHaloWindowBackgroundColor(effectiveDark);
  const persisted = writePersistedHaloWindowTheme(input.stateDir, {
    themeSource: input.themeSource,
    backgroundColor,
  });
  liveWindowTheme = persisted;
  return persisted;
}
