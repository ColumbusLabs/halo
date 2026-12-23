import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import {
  type EnvironmentId,
  RuntimeRequestId,
  type ThreadId,
} from "@t3tools/contracts/baseSchemas";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Notifications from "expo-notifications";
import { msg } from "gt-react-native";

import { m } from "../../i18n/messages";
import {
  HALO_APPROVAL_CATEGORY,
  HALO_APPROVE_ACTION,
  HALO_DENY_ACTION,
  type HaloApprovalAction,
} from "./haloApprovalActionParse.halo";

const APPROVAL_RETRY_ATTEMPTS = 5;
const APPROVAL_RETRY_DELAY_MS = 2_000;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

export async function registerHaloApprovalCategory(): Promise<void> {
  if (
    !("setNotificationCategoryAsync" in Notifications) ||
    typeof Notifications.setNotificationCategoryAsync !== "function"
  ) {
    return;
  }
  try {
    // Not `await import("react-native")`: that runs every getter, and PushNotificationIOS throws.
    if (process.env.EXPO_OS !== "ios") {
      return;
    }
    await Notifications.setNotificationCategoryAsync(HALO_APPROVAL_CATEGORY, [
      {
        identifier: HALO_APPROVE_ACTION,
        buttonTitle: m(msg("Approve")),
        options: {
          opensAppToForeground: true,
          isAuthenticationRequired: true,
        },
      },
      {
        identifier: HALO_DENY_ACTION,
        buttonTitle: m(msg("Deny")),
        options: {
          opensAppToForeground: true,
          isAuthenticationRequired: true,
          isDestructive: true,
        },
      },
    ]);
  } catch (error) {
    console.warn("[notifications] failed to register Halo approval category", error);
  }
}

export async function respondToApprovalFromNotification(action: HaloApprovalAction): Promise<void> {
  try {
    const [
      { runAtomCommand },
      { appAtomRegistry },
      { readEnvironmentScope, readEnvironmentScopeDenied },
      { threadEnvironment },
    ] = await Promise.all([
      import("@t3tools/client-runtime/state/runtime"),
      import("../../state/atom-registry"),
      import("../../state/session"),
      import("../../state/threads"),
    ]);

    const environmentId = action.environmentId as EnvironmentId;
    const threadId = action.threadId as ThreadId;
    const requestId = RuntimeRequestId.make(action.requestId);

    for (let attempt = 0; attempt < APPROVAL_RETRY_ATTEMPTS; attempt += 1) {
      if (attempt > 0) {
        await sleep(APPROVAL_RETRY_DELAY_MS);
      }
      if (readEnvironmentScopeDenied(environmentId, AuthOrchestrationOperateScope)) {
        return;
      }
      if (!readEnvironmentScope(environmentId, AuthOrchestrationOperateScope)) {
        continue;
      }
      try {
        const result = await runAtomCommand(
          appAtomRegistry,
          threadEnvironment.respondToApproval,
          {
            environmentId,
            input: {
              threadId,
              requestId,
              decision: action.decision,
            },
          },
          { reportFailure: false },
        );
        if (AsyncResult.isSuccess(result)) {
          return;
        }
      } catch {
        // Retry on transient transport or runtime failures up to the attempt cap.
      }
    }
  } catch (error) {
    console.warn("[notifications] failed to respond to Halo approval notification", error);
  }
}
