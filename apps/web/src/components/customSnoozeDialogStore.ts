import { create } from "zustand";

export type SnoozeChoice = { readonly snoozedUntil: string };
/** Halo's send later picks a time in the same dialog, under its own names. */
export type TimePurpose = { readonly for: "send-later"; readonly initial?: Date };
type Request = {
  readonly resolve: (choice: SnoozeChoice | null) => void;
  readonly purpose?: TimePurpose | undefined;
};

export const useCustomSnoozeRequest = create<{ request: Request | null }>(() => ({
  request: null,
}));

export function requestCustomSnooze(purpose?: TimePurpose): Promise<SnoozeChoice | null> {
  useCustomSnoozeRequest.getState().request?.resolve(null);
  return new Promise((resolve) =>
    useCustomSnoozeRequest.setState({ request: { resolve, purpose } }),
  );
}

export function finishCustomSnooze(choice: SnoozeChoice | null) {
  const request = useCustomSnoozeRequest.getState().request;
  useCustomSnoozeRequest.setState({ request: null });
  request?.resolve(choice);
}
