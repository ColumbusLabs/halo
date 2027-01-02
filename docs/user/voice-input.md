# Voice input

Press the microphone or `mod+shift+d` on web or desktop. **Stop** lets you review the draft. **Send** finishes and submits immediately. Escape discards. Browser recording needs HTTPS or localhost. Use desktop for remote HTTP hosts.

## Choose where audio goes

Open **Settings → Voice → Transcribe with** (**Transcribe on** on mobile).

- **On device**. Mobile defaults to local recognition on iOS 26+ or Android 12+ with compatible Google speech services. Keep Android open. macOS 26+ desktop also offers Apple Speech.
- **Connected environment**. Select the machine and download a model there. The host discards audio after transcription and won't silently switch hosts. M4A needs FFmpeg on the host's `PATH`.
- **Cloud**. Configure a key or [secret](./secrets.md) on the environment. It forwards audio to OpenAI, Grok, OpenRouter, ElevenLabs or Gemini. Gemini takes a Google [Gemini API key](https://aistudio.google.com/apikey).
- **Gemini** (Halo mobile). Sends finished recordings straight from your phone to Google's Gemini Transcribe with your own [Gemini API key](https://aistudio.google.com/apikey), with no environment needed. The key is stored only on that phone. **Smart cleanup** removes filler words and applies spoken corrections, but may also act on phrases like "delete the last sentence", so it's off by default. Environment dictionaries and cleanup don't apply.
- **OpenAI** (Halo mobile). Sends finished recordings straight from your phone to OpenAI's GPT Transcribe with your own [OpenAI API key](https://platform.openai.com/api-keys), with no environment needed. The key is stored only on that phone, separate from any OpenAI key saved on an environment. Environment dictionaries and cleanup don't apply, and filler words aren't removed the way they are when an environment sends the audio.

**Clean up transcripts** sends the transcript and surrounding draft to a [text generation model](./text-generation.md), even after local dictation. Leave it off to avoid that extra request.

## Send a recording

Enable **Raw audio** for compatible models. Recordings can upload as soon as attached, skip transcription and remain in sent messages. Other models still dictate. Codex needs a CLI connection for audio. [Antigravity](./providers-antigravity.md#skills-and-attachments) allows 20 MiB per audio file. Audio-capable ACP agents receive up to 10 MiB of WAV per message.

## Troubleshooting

Under **Settings → Voice → Advanced**, use **Test microphone** for local playback, check microphone priority and choose **Models → Use model** after downloading. Add unusual terms to your dictionary. To hide the microphone turn off both transcription and raw audio, or disable **Enable dictation** on mobile.
