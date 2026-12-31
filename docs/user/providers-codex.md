# Codex

Choose **Set up** on the Welcome page or **Settings → Providers → Codex → Sign in**. For another device, enable device code sign-in in ChatGPT security settings and enter the displayed code on the linked page. Alternatively choose **Use API key** or run `codex login` on the host.

## Run a task in Codex Cloud

Open **Codex Cloud** from Chats or the command palette. Choose the Halo host, project and Codex CLI account. This requires a GitHub.com origin, Codex CLI 0.175.0 or later without custom launch arguments, and a ChatGPT sign-in with access to Codex Cloud and the repository. API keys and managed ChatGPT connections don't work here.

Check the destination before sending. By default Codex uses the project's GitHub origin. Entering a saved Codex environment ID overrides that destination and can select a different repository. Your local branch selection, unpushed changes and regular chat attachments stay out of Cloud. Cloud turns use the selected account's usage allowance.

Attach images in the Cloud composer with a written prompt, including on follow-ups. Halo passes the selected images through your host to Codex Cloud. Cloud accepts PNG, JPEG, GIF and WebP. Its 3.75 MiB limit includes the encoded images, prompt and request details, so aim for less than 2.8 MiB of images combined. If the image picker is missing, update the Halo host and client. Videos and documents are available in regular chats only.

Open **Codex Cloud** on the same host to read replies, send a follow-up or restore an archived conversation. This history covers tasks started through Halo on that host. Archiving only hides the conversation in Halo. The host keeps following a turn if you close the client.

If the host loses contact, or a stop request goes unconfirmed, the remote turn may still be running. Check the thread before submitting again. For approvals or recovery, copy the resume command and run it with the same Codex CLI account and workspace. Halo doesn't automatically import replies from other clients.

## Use multiple accounts

Choose **Settings → Providers → Add provider → Codex** for a second CLI login. Sign in on the host using a fresh directory.

```bash
mkdir -p ~/.codex_personal
CODEX_HOME=~/.codex_personal codex login
```

| Instance       | Config folder | Account folder      |
| -------------- | ------------- | ------------------- |
| Codex Work     | `~/.codex`    | _(leave empty)_     |
| Codex Personal | `~/.codex`    | `~/.codex_personal` |

![Settings → Providers with a Codex instance selected; its Config folder and Account folder fields are highlighted](./images/provider-instance-card.webp)

- Both instances must share the same **Config folder**. Keep the account folder fresh—don't copy your full Codex home into it.
- The second account needs file-based credential storage (`auth.json`); see [OpenAI's credential storage guide](https://learn.chatgpt.com/docs/auth#credential-storage).
- Use a separate **Config folder** (no account folder) if you want completely isolated sessions.

To switch accounts mid-thread, pick another compatible Codex instance sharing the same **Config folder** from the model picker.

## Connect a ChatGPT account

**Add provider → Codex → Connect a ChatGPT account instead** (**ChatGPT** on mobile) runs a separate copy without CLI features such as image generation, subagents and usage windows. If remote sign-in stalls, paste the full localhost redirect into the sign-in panel.

On web or desktop finish work before **Switch to Codex CLI → Switch**. Switching stops running threads and resumes from summaries. Check the CLI login first, especially on the main instance. **Switch back** reverses the choice.

## Features and options

- **Persistent** reasoning can consume limits faster. T3 Code overrides `model_reasoning_effort` when you explicitly select a level.
- For supported accounts enable image generation in new sessions with `-c features.image_generation=true` in **Launch arguments**. For audio install and enable Sound and type `$sound`.
- For MCP OAuth select **Settings → Tools → Sign in**, approve in your browser and paste the redirect into **Finish sign-in**.
- `/feedback <description>` uploads the conversation and Codex logs to OpenAI.

## OpenAI Chrome extension

Using your signed-in Chrome profile via [OpenAI's Chrome extension](https://learn.chatgpt.com/docs/chrome-extension) requires a browser connection for the Codex thread. For remote environments, forward the remote page's port or use a reachable URL—T3 Code's built-in preview browser uses its own separate session.
