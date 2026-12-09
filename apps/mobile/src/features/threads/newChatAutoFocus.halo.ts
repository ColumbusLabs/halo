export const NEW_CHAT_AUTO_FOCUS_TTL_MS = 2_000;

let armedId = 0;
let armedAt: number | null = null;
let consumedId = 0;

export function armNewChatAutoFocus(now = Date.now()): number {
  armedId += 1;
  armedAt = now;
  return armedId;
}

export function readPendingNewChatAutoFocus(now = Date.now()): number | null {
  if (armedId > consumedId && armedAt !== null && now - armedAt <= NEW_CHAT_AUTO_FOCUS_TTL_MS) {
    return armedId;
  }
  return null;
}

export function markNewChatAutoFocusConsumed(id: number): void {
  consumedId = Math.max(consumedId, id);
}

export function resetNewChatAutoFocusForTests(): void {
  armedId = 0;
  armedAt = null;
  consumedId = 0;
}
