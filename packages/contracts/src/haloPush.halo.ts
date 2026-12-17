import * as Schema from "effect/Schema";
import { TrimmedNonEmptyString } from "./baseSchemas.ts";

export const HaloPushDeviceRegistration = Schema.Struct({
  deviceId: TrimmedNonEmptyString.check(Schema.isMaxLength(128)),
  token: Schema.String.check(Schema.isPattern(/^[0-9a-fA-F]{64,200}$/)),
  apsEnvironment: Schema.Literals(["sandbox", "production"]),
  bundleId: TrimmedNonEmptyString.check(Schema.isMaxLength(200)),
  label: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(100))),
});
export type HaloPushDeviceRegistration = typeof HaloPushDeviceRegistration.Type;
