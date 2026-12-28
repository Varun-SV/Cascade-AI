# Cascade AI for VS Code

Review a selection, explain a function, suggest tests or ask a focused question, and see what Cascade reports for the model, tier, tokens and cost. Open the existing local dashboard to follow agents in your project.

This is an **unpublished test build** for desktop VS Code 1.95 or newer.

## Try it without a key

1. Open this `vscode` folder in VS Code. Trust the checkout only after reviewing its contents.
2. Press **F5** and choose **Run Cascade AI**. No build or root dependency install is needed.
3. In the new Extension Development Host window, open the Command Palette and run **Cascade AI: Run Offline Demo**.
4. The report should explain why `average([])` returns `NaN` and show a fix and two checks. The demo is a static example and makes no network request.

## Review real code

1. At [cascadeai.in](https://cascadeai.in), add a model provider under **Settings → API keys**. In **Connected apps**, make a dedicated key for VS Code. If your server offers **Save keys from this browser**, use it only if you agree to store your provider credentials with Cascade for app requests. See the [Connected apps guide](https://cascadeai.in/docs/other-apps).
2. Run **Cascade AI: Set API Key** and paste the `csk_` app key. Never paste a provider secret here.
3. Open `sample/average.js`, select the function including its comment, right-click and choose **Cascade AI → Review Selection**. Choose **Fast**, **Balanced** or **Quality** and check the confirmation before sending.
4. The report opens beside the source. Use **Ask About Selection** for a specific question. Each request starts a new Cascade conversation.

Fast uses one model. Balanced and Quality allow Cascade to orchestrate multiple models. A run can incur charges. Cancelling stops the client request. Check Cascade history before retrying because processing may already have started.

## Watch local agents

If you already use the Cascade CLI, start `cascade dashboard --port 4891` in the project you intend to monitor. Run **Cascade AI: Open Live Agent Tree**. Sign in to the dashboard there if prompted. Its sessions are independent of the hosted selection reviews. If the port differs, change `cascadeAi.dashboardPort` in VS Code User Settings. The dashboard must be reachable on the desktop machine's IPv4 loopback address.

## Data and credentials

Only a confirmed review or question sends the selected text, language and prompt to `https://cascadeai.in/v1/chat/completions` and the configured model providers. The request can appear in your Cascade history. Remove secrets before sending. The extension reads no other files, executes no shell commands, changes no source files and adds no telemetry. The local dashboard has its own permissions and can operate tools.

The app key stays in VS Code SecretStorage and is sent only to the hosted API. **Forget API Key** clears the local copy. Revoke the key in Connected apps to disable it. The extension never sends that key to the local dashboard.

## Develop and package

From this directory, use Node.js 22.22.2 or newer for development.

```sh
npm test
npm run package
code --install-extension cascade-ai-vscode-0.1.1.vsix
```

The tests use Node's built-in runner. Packaging fetches the pinned VS Code packaging tool with npx. Install the VSIX through **Extensions → … → Install from VSIX…** if the `code` command is unavailable. Uninstall the test build before running the same extension with F5.
