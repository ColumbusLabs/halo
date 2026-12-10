import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

import { useSendAfterDictation } from "./sendAfterDictation.halo";

function mountComposer() {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const draft = { text: "hello" };
  const dictation = Promise.withResolvers<void>();
  const onSubmit = vi.fn();

  function Composer(props: { readonly blocked: boolean }) {
    const send = useSendAfterDictation({
      draftKey: "thread-1",
      readResetGeneration: () => 0,
      readDraftText: () => draft.text,
      blocked: props.blocked,
      finishDictation: () => dictation.promise,
      onSubmit,
    });
    return <button onClick={() => send.sendAfterDictation("steer")} />;
  }

  const container = document.createElement("div");
  const root = createRoot(container);
  const render = (blocked: boolean) => act(() => root.render(<Composer blocked={blocked} />));
  render(true);
  act(() => container.querySelector("button")!.click());

  return {
    draft,
    onSubmit,
    render,
    finishDictation: () =>
      act(async () => {
        dictation.resolve();
        await dictation.promise;
      }),
    unmount: () => act(() => root.unmount()),
  };
}

it("sends once, with the follow-up action, after the transcript lands and sending unblocks", async () => {
  const composer = mountComposer();
  composer.draft.text = "hello spoken words";
  await composer.finishDictation();
  expect(composer.onSubmit).not.toHaveBeenCalled();

  composer.render(false);
  composer.render(true);
  composer.render(false);
  expect(composer.onSubmit.mock.calls).toEqual([["steer"]]);
  composer.unmount();
});

it("sends nothing when dictation leaves the draft unchanged", async () => {
  const composer = mountComposer();
  await composer.finishDictation();
  composer.render(false);
  expect(composer.onSubmit).not.toHaveBeenCalled();
  composer.unmount();
});

it("sends nothing when the draft is edited before sending unblocks", async () => {
  const composer = mountComposer();
  composer.draft.text = "hello spoken words";
  await composer.finishDictation();
  composer.draft.text = "something else";
  composer.render(false);
  expect(composer.onSubmit).not.toHaveBeenCalled();
  composer.unmount();
});
