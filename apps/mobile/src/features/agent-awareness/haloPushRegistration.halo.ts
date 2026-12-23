import type { HaloPushDeviceRegistration } from "@t3tools/contracts/haloPush.halo";

const APNS_TOKEN_PATTERN = /^[0-9a-fA-F]{64,200}$/;

export interface HaloPushRegistrationInput {
  readonly deviceId: string | null | undefined;
  readonly token: string | null | undefined;
  readonly appVariant: unknown;
  readonly bundleId: string | null | undefined;
  readonly deviceName?: string | null | undefined;
}

export function buildHaloPushRegistration(
  input: HaloPushRegistrationInput,
): HaloPushDeviceRegistration | null {
  const deviceId = input.deviceId?.trim() ?? "";
  const token = input.token?.trim() ?? "";
  const bundleId = input.bundleId?.trim() ?? "";
  if (
    !deviceId ||
    deviceId.length > 128 ||
    !APNS_TOKEN_PATTERN.test(token) ||
    !bundleId ||
    bundleId.length > 200
  ) {
    return null;
  }
  const label = input.deviceName?.trim().slice(0, 100);
  return {
    deviceId,
    token,
    apsEnvironment: input.appVariant === "development" ? "sandbox" : "production",
    bundleId,
    ...(label ? { label } : {}),
  };
}
