import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import * as Predicate from "effect/Predicate";

const overrides = { threadPopoutWindowsEnabled: true };

export const HALO_DESKTOP_CLIENT_SETTINGS = { ...DEFAULT_CLIENT_SETTINGS, ...overrides };

export function withHaloDesktopDefaults(value: unknown) {
  return Predicate.isObject(value) ? { ...overrides, ...value } : value;
}
