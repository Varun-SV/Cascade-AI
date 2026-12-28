# Cascade AI for VS Code

Review selected code, explain a function, draft tests or ask a question. Each answer opens beside the editor with the model, tier, token count and cost that Cascade reports. The local agent tree is available from the same sidebar.

**Test build for desktop VS Code 1.95 or newer.** There is no Marketplace release. You can try the demo offline without the Cascade CLI or a provider account.

## Try the sample review

1. Download the `cascade-ai-vscode` ZIP from a successful **VS Code preview** run in GitHub Actions. Sign in to GitHub if prompted and extract the ZIP.
2. In desktop VS Code, open **Extensions → … → Install from VSIX…** and choose the extracted `.vsix`. Use an empty profile to keep your test separate. Open a trusted folder you control.
3. Open the Cascade AI icon in the Activity Bar and choose **Try an offline demo**. You can also use the Command Palette and run **Cascade AI: Run Offline Demo**.
4. The sample answer explains why `average([])` returns `NaN`. Check the proposed guard and the two regression checks. The answer is built in. It never contacts a provider.

To try your own selection, paste this example in a JavaScript file and select the comment and function.

```js
// An empty list should average to zero.
function average(values) {
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}
```

## Connect your account

1. Sign in at [cascadeai.in](https://cascadeai.in). Under **Settings → Connected apps**, create a key for VS Code. It begins with `csk_` and appears once.
2. Click **Add key** in the sidebar, or run **Cascade AI: Set API Key**. Paste the app key into the masked prompt. Keep your model provider key out of this field.
3. Choose **Check connection**. This calls `GET /v1/models` with the app key. It checks sign-in and the available routes without starting a model run. A successful check does not verify provider billing or availability.
4. A live review needs a model provider available to Connected apps. In Cascade, add a provider under **Settings → API keys**. If you agree to store your provider credentials with Cascade for apps, use **Connected apps → Save keys from this browser**. Read the [setup and storage guide](https://cascadeai.in/docs/other-apps) before deciding.

## Review a selection

Choose **Review**, **Explain**, **Tests** or **Ask**. The sidebar shows the active file and line range. Add a focus such as “Only check empty inputs” or “Use Vitest”, then choose a route. Press the run button or **Ctrl+Enter** (**⌘+Enter** on macOS) in the text box. You can also right-click a selection and use the **Cascade AI** submenu.

| Route | What runs | A useful first test |
| --- | --- | --- |
| Fast | One mid-tier model | Explain a short function |
| Balanced | Cascade chooses how to delegate | Review the sample for correctness |
| Quality | Cascade favors quality and can spend more | Suggest boundary and regression tests |

Review the confirmation before sending. Each confirmed request starts a new conversation and can incur provider charges. **Cancel request** stops the client request. Work already performed can still be billed. Check your Cascade history before retrying.

The report never edits your source. Use **Last answer** to reopen it or copy its text without running Cascade again. **Clear** discards the last answer and closes the report. It has no effect on the clipboard or your Cascade history.

## Watch agents on this computer

The existing local dashboard uses its own login and sessions. It is independent of hosted code reviews. If you use the [Cascade CLI](https://cascadeai.in/docs/cli), run this in the project you want to monitor.

```sh
cascade dashboard --port 4891
```

Select **Open live agent tree**. The desktop must be able to reach the dashboard at `127.0.0.1`. Use the **User** setting `cascadeAi.dashboardPort` for another port. Check the port and the intended project before entering a dashboard password. Stop the dashboard in its terminal with **Ctrl+C**.

## Privacy and limits

- Live requests send the selected text, its language and the task prompt, including any question you enter, to `https://cascadeai.in/v1/chat/completions` and configured providers. Cascade can retain the conversation. File names and line ranges are displayed locally. The extension does not attach workspace paths, nearby files or previous answers.
- Send a single nonempty selection up to 24,000 characters and an optional question up to 2,000 characters. The extension blocks some obvious keys. Always check your selection and question for secrets.
- The app key lives in VS Code SecretStorage. **Forget key** clears that local copy. Revoke it in Connected apps to disable it on the server. The local dashboard receives no cloud key.
- The extension keeps the latest result in memory, runs no shell commands and adds no telemetry. The local dashboard has its own tool permissions. Review any suggested code before using it.
- Desktop VS Code and a trusted workspace are required. The hosted API is fixed for this build. The browser version of VS Code, self-hosted model endpoints, automatic edits and multi-turn chat are outside this pilot.

## Run from source

Open the `vscode` folder itself in VS Code and press **F5**. Choose **Run Cascade AI**. The new Extension Development Host opens the sample folder containing `average.js`. No build or root dependency install is needed. Uninstall or disable a previously installed test build first.

For offline unit tests and packaging, use Node.js 22.22.2 or newer in this directory.

```sh
npm test
npm run package
code --install-extension cascade-ai-vscode-0.1.2.vsix
```

Packaging fetches the pinned VS Code packaging tool with npx. The preview workflow also runs Chrome checks and tests the installed extension in VS Code on Linux. To uninstall, open Extensions, select Cascade AI and choose **Uninstall**.
