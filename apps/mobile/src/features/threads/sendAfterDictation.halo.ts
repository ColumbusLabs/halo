import type { ActiveTurnComposerAction } from "@t3tools/client-runtime/state/composer-dispatch";
import { useEffect, useEffectEvent, useRef, useState } from "react";

/** Stops dictation and sends the draft once the transcript has landed in it. */
export function useSendAfterDictation(props: {
  readonly draftKey: string;
  readonly readResetGeneration: () => number;
  readonly readDraftText: () => string;
  readonly blocked: boolean;
  readonly finishDictation: () => Promise<void>;
  readonly onSubmit: (followUp?: ActiveTurnComposerAction) => void;
}) {
  type HeldSend = {
    readonly draftKey: string;
    readonly generation: number;
    readonly followUp?: ActiveTurnComposerAction;
    readonly text: string;
  };
  const pending = useRef(false);
  const [releasedSend, setReleasedSend] = useState<HeldSend | null>(null);
  const consumedSend = useRef<HeldSend | null>(null);
  const sendReleased = useEffectEvent((held: HeldSend) => {
    if (
      held.draftKey === props.draftKey &&
      held.generation === props.readResetGeneration() &&
      held.text === props.readDraftText()
    ) {
      props.onSubmit(held.followUp);
    }
  });
  // Dictation is idle by now, so a block has another cause; holding the send would fire it later
  // when that clears (e.g. removing a failed upload), so drop it instead.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- submits from the render where the transcript joined the draft
  useEffect(() => {
    if (!releasedSend || consumedSend.current === releasedSend) return;
    consumedSend.current = releasedSend;
    if (!props.blocked) sendReleased(releasedSend);
  }, [releasedSend, props.blocked]);
  return {
    sendAfterDictation: (followUp?: ActiveTurnComposerAction) => {
      if (pending.current) return;
      pending.current = true;
      const { draftKey, readDraftText } = props;
      const generation = props.readResetGeneration();
      const before = readDraftText();
      void props
        .finishDictation()
        .then(
          () => {
            const text = readDraftText();
            // Cancel, errors and silence leave the draft alone; only a transcript sends it.
            if (text !== before) setReleasedSend({ draftKey, generation, followUp, text });
          },
          () => {},
        )
        .finally(() => {
          pending.current = false;
        });
    },
  };
}
