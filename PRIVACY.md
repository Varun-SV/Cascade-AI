# Privacy notice

Cascade AI is an open-source program you run yourself: the CLI, the SDK and the desktop app run on your own computer. This notice says what Cascade handles and where it goes. Cascade Cloud, the optional hosted web app, has its own account data, described at the end.

## Sign in with ChatGPT

When you choose **Continue with ChatGPT** (`cascade chatgpt signin`, or Settings in the desktop app), your browser opens OpenAI's sign-in page. If you agree there, OpenAI gives Cascade:

- your ChatGPT account's **email address and name**, and an **account ID**, from OpenAI's sign-in (the `openid`, `profile` and `email` scopes). Cascade uses them only to show which account is signed in and to let you switch between accounts;
- **sign-in tokens** (an access token and a refresh token) that let Cascade send your requests to your ChatGPT plan.

Where they are kept, and what happens to them:

- **Only on your computer**, in `~/.cascade-ai/chatgpt-accounts.json`, readable by your user account only. They are never sent to Cascade's authors or to Cascade Cloud, never synced (Cascade's key sync leaves them out), and never written to logs.
- They are used **only by Cascade**, for requests you start (a run, a chat, a command). Cascade makes no background requests on your plan, and no other program or person's activity can use your sign-in.
- Cascade cannot read your ChatGPT conversations, and the sign-in does not give it access to them.
- The VS Code extension can use your plan when you let Cascade run on your computer. It hands the question to the Cascade terminal program there and gets the answer: it never receives the sign-in or its tokens.
- Requests you run on your plan go from your computer to OpenAI, under OpenAI's own terms and privacy policy. Usage counts against your plan's limits; see *Manage usage* in your ChatGPT settings.
- Sign-ins cannot be exported or copied to another computer. To use your plan on another machine, sign in on that machine.

To stop: `cascade chatgpt signout` (or **Sign out** in the desktop app) revokes the sign-in with OpenAI and deletes it from your computer. You can also disconnect Cascade in your ChatGPT settings.

## OpenRouter

When you choose **Sign in with OpenRouter**, OpenRouter asks you to let Cascade use your account, and gives it an API key. Cascade gets nothing else from it: no name, no email address.

- **What you ask** goes to OpenRouter and on to whoever runs the model, under their terms. Those who run free models may keep it and train on it. Your [privacy settings at OpenRouter](https://openrouter.ai/settings/privacy) decide who may be used.
- **The key** is kept where your other keys are: in your browser on the web, and in `~/.cascade-ai/credentials.json`, readable by your user account only, in the CLI and the desktop app (in `credentials-openrouter.json` beside it, if you also use another compatible endpoint). On the web your browser fetches it from OpenRouter itself; Cascade's server sees it only with the runs you start, like any key.

To stop, remove the key in Cascade (`cascade openrouter signout` in the terminal) and delete it at [openrouter.ai/settings/keys](https://openrouter.ai/settings/keys).

## GitHub Copilot

When you choose **Continue with GitHub Copilot**, GitHub asks you to let Cascade act for you. Cascade asks for no access to your repositories. GitHub gives it a sign-in token, and Cascade looks up your **GitHub user name** with it, to show who is connected.

- **What you ask** in runs that use your Copilot plan goes to GitHub, under GitHub's terms, and counts against your plan. On a plan of your own (not one from a company), GitHub may use it to train its models unless you [switch that off](https://github.com/settings/copilot).
- **On your computer** (CLI and desktop app) the sign-in is kept in `~/.cascade-ai/copilot-account.json`, readable by your user account only. It is never synced, never written to logs, and sent only to GitHub and to GitHub's own kit, which runs on your computer.
- **On the web** the server keeps the sign-in, encrypted and tied to your account, and uses it only for runs you start and watch yourself: not for scheduled tasks, and not for apps you connected.
- GitHub's kit writes a conversation down while it is going on. Cascade deletes that as soon as the answer is there. The kit's own usage reports to GitHub are switched off.

To stop: `cascade copilot signout`, or **Disconnect** in the desktop app or on the web. On the web this also withdraws Cascade's access at GitHub. From the CLI and the desktop app you do that at [github.com/settings/apps/authorizations](https://github.com/settings/apps/authorizations).

## Connections

**Hugging Face** receives your browser sign-in and grants Cascade profile and inference access. Cascade checks your username, lists models and sends prompts and tool results to Hugging Face and the selected inference provider. Their data policies and charges apply. The CLI and desktop store the grant in `~/.cascade-ai/huggingface.json` with owner-only file permissions where supported. A web grant is stored encrypted for your Cascade user. These grants stay out of settings sync. Disconnect removes the saved grant and requests revocation. If revocation fails, remove the authorization in Hugging Face too.

**Connected apps** receive the arguments of their tools. A query may include content from a project or chat. Results can appear in the chat and be sent to your model providers. An app’s underlying authorization may be broader than the tools Cascade makes available. Read-only presets restrict the tools for that specific connection. Another connection to the same service can have different permissions. Desktop and CLI store the preset’s grant on this computer. Web OAuth grants are encrypted on the server. Removing a preset removes the saved connection here. Revoke access with the provider as well. [Connection settings and scope](docs/connections.md)

## Everything else Cascade does on your computer

- **Provider keys** you add are stored on your computer (`~/.cascade-ai`), sent only to the provider they belong to.
- **Your files and prompts** go only to the model providers you configured, for the runs you start. Files under `privacy.paths` local-only rules, and those in `.cascadeignore`, are not sent to cloud models.
- **Your voice**, when you dictate a message, is turned into text on your own device (desktop app, web app and terminal alike). The recording is never uploaded, and it is not saved: only in the Windows terminal does it pass through a temporary file on your computer, deleted as soon as it has been read. The speech model is downloaded once from Hugging Face, which sees that download as any website would.
- **Answers read aloud** use your device's own voices. Voices that would send the text to an online service are not used.
- **Telemetry** is off unless you turn it on (`telemetry.enabled`).

## Cascade Cloud (the hosted web app)

If you use Cascade Cloud, its server keeps your account (email and sign-in), your chats and runs, and the provider keys you save there for your apps and scheduled tasks (encrypted). Cascade Cloud never uses a ChatGPT sign-in: the ChatGPT plan works only in the CLI, the desktop app, and the VS Code extension when it runs on your computer. If you connect GitHub Copilot, it keeps that sign-in (see above).

- **What the people who run the server can read:** your chats (messages, answers, and the steps and thinking shown under them), memories and saved files, because they are stored so that you find them again. They are not end-to-end encrypted. Deleting a chat removes it from the server.
- **What they can't:** the settings you sync, which are encrypted on your device with a passphrase only you have.
- **A run in your browser's Linux VM or Python sandbox** keeps its files in your tab. Its commands and their output pass through the server to the model provider you chose, and are neither stored nor logged there; what you see of them in an answer or its steps is part of the chat.
- **The server's log** says how the engine is doing, never what you asked, searched for or got.
- **A chat you share by link** can be read by anyone who has the link, until you stop sharing it. The page does not say whose it is.
- **Notifications**, if you turn them on in a browser, go through that browser's own service (Google, Mozilla, Microsoft or Apple). They are encrypted for your browser and carry a chat's title and a short line, not the answer.

## Contact

Questions, or a request about your data: open an issue at https://github.com/Varun-SV/Cascade-AI/issues, or write to varunsv@therevprogamers.com. Security problems: see [SECURITY.md](SECURITY.md).

*Last updated: 24 December 2026.*
