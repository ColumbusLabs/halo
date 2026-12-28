import { assert, it } from "@effect/vitest";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import { decodeClientSettingsJson } from "@t3tools/shared/clientSettingsFile";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import { getClientSettings } from "../ipc/methods/clientSettings.ts";
import * as DesktopClientSettings from "./DesktopClientSettings.ts";

it.effect("defaults desktop pop-outs to on and preserves a saved opt-out", () =>
  Effect.gen(function* () {
    const get = getClientSettings.handler(undefined);
    const defaults = yield* get.pipe(Effect.provide(DesktopClientSettings.layerTest()));
    assert.deepEqual(defaults, { ...DEFAULT_CLIENT_SETTINGS, threadPopoutWindowsEnabled: true });

    const legacy = yield* decodeClientSettingsJson('{"settings":{"timestampFormat":"12-hour"}}');
    assert.isTrue(legacy.threadPopoutWindowsEnabled);
    assert.equal(legacy.timestampFormat, "12-hour");

    const saved = yield* decodeClientSettingsJson('{"threadPopoutWindowsEnabled":false}');
    const result = yield* get.pipe(
      Effect.provide(DesktopClientSettings.layerTest(Option.some(saved))),
    );
    assert.deepEqual(result, { ...DEFAULT_CLIENT_SETTINGS, threadPopoutWindowsEnabled: false });

    const unreadable = yield* decodeClientSettingsJson(
      '{"threadPopoutWindowsEnabled":null,"fontSizeCode":19,"fontSizeInterface":17}',
    );
    assert.deepEqual(unreadable, {
      ...DEFAULT_CLIENT_SETTINGS,
      fontSizeInterface: 17,
      threadPopoutWindowsEnabled: true,
    });

    for (const invalid of ['{"settings":null}', '{"settings":[]}']) {
      assert.isTrue(yield* Effect.isFailure(decodeClientSettingsJson(invalid)));
    }
  }),
);
