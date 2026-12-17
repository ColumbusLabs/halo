export const HALO_APPROVAL_CATEGORY = "HALO_APPROVAL";
export const HALO_APPROVE_ACTION = "HALO_APPROVE";
export const HALO_DENY_ACTION = "HALO_DENY";

const MAX_FIELD_LENGTH = 512;

export interface HaloApprovalAction {
  readonly environmentId: string;
  readonly threadId: string;
  readonly requestId: string;
  readonly decision: "accept" | "decline";
}

function readIdField(data: Record<string, unknown>, key: string): string | null {
  const value = data[key];
  if (typeof value !== "string" || value.trim().length === 0 || value.length > MAX_FIELD_LENGTH) {
    return null;
  }
  return value;
}

function dataFromResponse(response: Record<string, unknown>): Record<string, unknown> | null {
  const notification = response.notification;
  if (typeof notification !== "object" || notification === null) {
    return null;
  }
  const request = (notification as { readonly request?: unknown }).request;
  if (typeof request !== "object" || request === null) {
    return null;
  }
  const content = (request as { readonly content?: unknown }).content;
  if (typeof content !== "object" || content === null) {
    return null;
  }
  const data = (content as { readonly data?: unknown }).data;
  return typeof data === "object" && data !== null && !Array.isArray(data)
    ? (data as Record<string, unknown>)
    : null;
}

export function parseHaloApprovalAction(response: unknown): HaloApprovalAction | null {
  if (typeof response !== "object" || response === null) {
    return null;
  }
  const record = response as Record<string, unknown>;
  const actionIdentifier = record.actionIdentifier;
  const decision =
    actionIdentifier === HALO_APPROVE_ACTION
      ? "accept"
      : actionIdentifier === HALO_DENY_ACTION
        ? "decline"
        : null;
  if (decision === null) {
    return null;
  }

  const data = dataFromResponse(record);
  if (data === null) {
    return null;
  }

  const environmentId = readIdField(data, "environmentId");
  const threadId = readIdField(data, "threadId");
  const requestId = readIdField(data, "requestId");
  if (environmentId === null || threadId === null || requestId === null) {
    return null;
  }

  return {
    environmentId,
    threadId,
    requestId,
    decision,
  };
}
