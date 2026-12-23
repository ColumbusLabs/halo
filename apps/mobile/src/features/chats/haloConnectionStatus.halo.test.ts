import type { WorkspaceEnvironment } from "@t3tools/client-runtime/state/workspace";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it } from "vite-plus/test";

import type { WorkspaceState } from "../../state/workspaceModel";
import { deriveHaloConnectionStatus } from "./haloConnectionStatus.halo";

const MAC = EnvironmentId.make("mac");

function environment(overrides: Partial<WorkspaceEnvironment> = {}): WorkspaceEnvironment {
  return {
    environmentId: MAC,
    environmentLabel: "Mac",
    displayUrl: "",
    isRelayManaged: false,
    isEnabled: true,
    isPinned: false,
    connectionState: "reconnecting",
    connectionError: null,
    connectionErrorTraceId: null,
    ...overrides,
  };
}

function status(
  state: Partial<WorkspaceState>,
  struggling = false,
  environments = [environment()],
) {
  return deriveHaloConnectionStatus({
    struggling,
    environments,
    state: {
      isLoadingConnections: false,
      hasConnections: true,
      hasReadyEnvironment: false,
      hasConnectingEnvironment: false,
      connectingEnvironments: [],
      connectionState: "reconnecting",
      connectionError: null,
      networkStatus: "online",
      hasLoadedShellSnapshot: true,
      hasPendingShellSnapshot: false,
      hasSyncingConnectedEnvironment: false,
      shellSnapshotError: null,
      ...state,
    },
  });
}

describe("deriveHaloConnectionStatus", () => {
  it("offers a retry only once retries have kept failing", () => {
    const failing = {
      hasConnectingEnvironment: true,
      connectingEnvironments: [environment({ connectionError: "No answer." })],
      connectionError: "No answer.",
    };
    expect(status(failing)).toEqual({ kind: "reconnecting", retryIds: [] });
    expect(status(failing, true)).toEqual({ kind: "unreachable", retryIds: [MAC] });
  });

  it("does not invite a retry that would restart a slow setup", () => {
    const slow = environment({ connectionState: "connecting" });
    const connecting = { hasConnectingEnvironment: true, connectionError: "Sign in." };
    // The error belongs to another, blocked machine.
    expect(status({ ...connecting, connectingEnvironments: [slow] }, true)).toEqual({
      kind: "reconnecting",
      retryIds: [],
    });

    const failing = environment({
      environmentId: EnvironmentId.make("studio"),
      connectionError: "No answer.",
    });
    expect(status({ ...connecting, connectingEnvironments: [slow, failing] }, true)).toEqual({
      kind: "unreachable",
      retryIds: [failing.environmentId],
    });
  });

  it("retries every enabled machine that is down while the device is offline", () => {
    const environments = [
      environment({ connectionState: "offline" }),
      environment({ environmentId: EnvironmentId.make("off"), isEnabled: false }),
    ];
    expect(status({ networkStatus: "offline" }, false, environments)).toEqual({
      kind: "offline",
      retryIds: [MAC],
    });
  });

  it("sends a blocked connection to settings instead of retrying it", () => {
    expect(status({ connectionError: "Sign in." }, true)).toEqual({
      kind: "blocked",
      retryIds: [],
    });
  });

  it("reports syncing once a machine is connected", () => {
    expect(status({ hasReadyEnvironment: true, connectionError: "Other Mac" }).kind).toBe(
      "syncing",
    );
  });
});
