import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import * as Predicate from "effect/Predicate";

const overrides = { threadPopoutWindowsEnabled: true };

export const HALO_DESKTOP_CLIENT_SETTINGS = { ...DEFAULT_CLIENT_SETTINGS, ...overrides };

export function withHaloDesktopDefaults(value: unknown) {
  if (!Predicate.isObject(value)) return value;
  const settings = { ...overrides, ...value };
  // Upstream replaces an unreadable value with its own default, which is off.
  return Predicate.isBoolean(settings.threadPopoutWindowsEnabled)
    ? settings
    : { ...settings, ...overrides };
}
