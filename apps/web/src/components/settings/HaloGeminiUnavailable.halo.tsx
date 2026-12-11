import { T, Var } from "gt-react";

/** A server that predates Gemini dictation reports no Gemini key at all. */
export function HaloGeminiUnavailable({ environment }: { environment: string }) {
  return (
    <p>
      <T>
        Update <Var>{environment}</Var> to use Gemini dictation.
      </T>
    </p>
  );
}
