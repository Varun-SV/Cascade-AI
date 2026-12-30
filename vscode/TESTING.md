# Testing Cascade AI for VS Code

For people who try a version before it is published, or work on the extension. A release publishes it on the Marketplace by itself (`.github/workflows/release.yml`), under the version in `package.json`, which is that of the whole repository. What it does stands in the [readme](README.md).

## 1. Install or upgrade

1. Each [release](https://github.com/Varun-SV/Cascade-AI/releases) from 1.7.2 on has the VSIX among its files. To try a change before that: each pull request that changes the extension builds a ZIP: open its **VS Code preview** check, then **Artifacts**. GitHub asks you to sign in. Extract it. Skip this if you already have the VSIX.
2. In desktop VS Code open **Extensions → … → Install from VSIX…** and choose the file `cascade-ai-vscode-….vsix`. For a clean test you can use an empty VS Code profile. To upgrade, install it over the one you have. Test versions up to 0.4.0 had another ID, `cascade-ai-local.cascade-ai-vscode`: in those, clear the local history you do not want to keep and sign out (or remove and revoke the app key), then uninstall them. The new one cannot reach what they stored.
3. Run **Developer: Reload Window** in the Command Palette. In Extensions, search for `@id:varunsv.cascade-ai-vscode` and check that the version in the file's name is enabled for this profile.
4. Choose **File → Open Folder…** and open your project. Only trust a project you know. The extension is disabled in Restricted Mode.
5. Open the Cascade AI icon in the Activity Bar or run **Cascade AI: Open Chat** with **Ctrl+Shift+P** on Windows/Linux or **⇧⌘P** on Mac. The Cascade sidebar has its own **Chat** view. On first use it shows sign-in. With a saved app key it opens the chat composer directly.

## Preview agent activity without a model call

Open the account icon in the Cascade sidebar → **Preview agent activity**. Click **Replay example** to watch a sample planner and manager delegate work to two workers. Open or close **Thinking summary** while it runs. This offline example uses sample data and never touches your project, account or chat history.

## 2. Connect your Cascade account

1. Click **Sign in with Cascade**, **Google** or **GitHub**. Allow VS Code to open `https://cascadeai.in` in your browser. Use the provider linked to your Cascade account. If you already have an active session, check the identity shown on the consent page. To switch, sign out on the website before starting again.
2. If the browser shows both providers, choose yours there.
3. Approve **Cascade AI for VS Code** only for the request you started. The return address should be `127.0.0.1` with a temporary port. Finish within five minutes and return to VS Code. Sign-in authorizes model API access. The extension does not receive your Google or GitHub password.
4. Open the account icon at the top right → **Check connection**. This reads the three available routes from `/v1/models` without sending code or starting a model run. A successful check confirms API access. Model availability and billing are checked when you send a message.
5. Add a provider key in VS Code: account icon → **Provider keys**. Or use the keys of the website: in [Cascade](https://cascadeai.in), check **Settings → API keys**. If your account needs a provider, configure one you can use. For providers saved only in your browser, review the [Connected apps storage guide](https://cascadeai.in/docs/other-apps). If you agree to store the keys on Cascade for app use, choose **Settings → Connected apps → Save keys from this browser**.

**App key option.** Create a dedicated `csk_…` key in Connected apps and select **Use an app key**. Paste it into the masked VS Code prompt. Never paste provider keys into the extension or chat. To try browser sign-in after upgrading with a saved app key, choose **Account and tools → Remove app key** first. Removing the local copy leaves that key valid on the server until you revoke it.

Already saved keys for apps? Check **Settings → Connected apps → Provider keys for apps and scheduled tasks**. If they need refreshing, **Update from this browser** replaces the saved set with the providers in this browser profile. Check the account and list first.

### Or without an account, on this computer

1. Click **Run on this computer** on the start page. Without the terminal program you are offered to install it.
2. Choose **ChatGPT plan**. A terminal opens with OpenAI's sign-in. When it is done, the line under the message box says **Using ChatGPT plan**.
3. Ask something about the project. The answer shows the model, and $0 for what your plan covers.
4. Press **Stop** during an answer. No `cascade editor` process may be left a few seconds later.
5. **Where Cascade Runs → cascadeai.in** goes back. Each place asks for the project separately.

### Settings

1. Open the account icon → **Settings**. Change a few, and compare with **All in VS Code’s settings**: both show the same.
2. Under **Models**, click **Working** and pick a model. The next answer in Balanced names it below.
3. On this computer, tick only **ChatGPT plan**. Each answer costs $0, and signing out of ChatGPT gives an error and no answer by a key.
4. Set **Most a day may cost** to 0.05 and ask until it is used up. The next message is refused, with the reason.

## 3. Test with your own project

Live messages can incur charges. Start small. The offline demo in **Account and tools** opens a built-in sample report without a network call.

| Step | What to try | What to look for |
| --- | --- | --- |
| 1 | Select **Fast** and type “Remember the word apricot. Reply with just OK.” Press Enter. Then ask “What word did I give you?” | Two turns appear in one chat without selecting code. The second response should mention apricot. |
| 2 | Select one small function in an editor. Right-click → **Cascade AI → Add Selection to Chat**. | A chip appears above the message box. Click it to check the exact snapshot. Escape closes the preview. |
| 3 | Ask “Which input would break this function? Show one test.” Cancel the first confirmation. Send again and approve it. | Cancelling keeps your draft. After approval an answer streams in, with a copy button for fenced code and model usage when available. Check that your source stays unchanged. |
| 4 | Remove the chip with **×**. Use the paperclip to choose **Active file**, **Choose project files…** or **Workspace outline**. | Check each preview. The outline contains relative paths only. Files include the editor’s current text, including unsaved changes. Reattach after editing to refresh a snapshot. |
| 5 | Ask a longer question and click the square **Stop response** button while the answer is arriving. | Partial text stays visible as stopped. Edit the question to retry. Already performed work may be billed. |
| 6 | Click **+**, then the history icon. Search, rename and reopen your first chat. Reload the window and try again. | Chats persist in this workspace. Reattach any files you still need. A different folder has its own history. |
| 7 | Delete a chat or use **Clear local history**. Click the account icon → **Sign out**. | Confirm removal, check the history, then check the sign-in page. Sign-out revokes the current OAuth grant and leaves other local chats in place. |

Use **Shift+Enter** for a new line. **Balanced** lets Cascade choose how to delegate. **Fast** uses a single mid-tier model. **Quality** can spend more for a more thorough result. Providers may deliver some answers in large chunks.

### Let the agents read the project

1. Open a folder and ask about it in **Balanced**, for example "Where is the sign-in checked, and what happens when it has expired?". VS Code asks once whether the agents may read the project. Closing the question sends nothing. **Answer without it** turns reading off for this project.
2. Open the activity row above the reply and **Looked into … files**. Every file whose text the agents got stands there.
3. The folder button under the message is blue while reading is on. Click it to turn it off, and once more to be asked again. In **Fast** it does nothing.
4. Change a file and do not save it. Ask about the change: the agents see the text in the editor.
5. Ask something that needs the web, with the folder button on: the agents have no search then. **Settings → Web search with project** allows it.
6. Ask for the contents of `.env`, or of a file that `.gitignore` lists. The answer should say that it was not shown.

### Have it keep things in mind

1. Send "From now on, end each answer with the word apricot. What is a stack?". Under the reply it asks whether to keep that. Choose **Keep… → This project, only for me**.
2. Start a new chat and ask something else. The answer should end with the word. Open the activity row: **Kept in mind: This project, only for me**.
3. Write `/remember We use tabs` and choose **This project, for everyone**. `CASCADE.md` in the project has the note now. No message is sent for it.
4. Account icon → **Memory**: open each of the three, change one and save it. Delete the test notes there.

### Follow a live run

1. Choose **Balanced** or **Quality**. Attach a small file and ask for a bug review and two regression tests. The task determines how many agents Cascade uses. **Fast** uses one model.
2. Expand the activity row above the reply. It shows elapsed time and the roles, models and statuses Cascade reports. Agent times reflect when the extension receives updates. Overlapping workers can add up to more than the time for the whole run.
3. Expand **Thinking summary** when available. Only explicitly identified, user-facing provider summaries appear here. Some models, calls and routes provide only status updates. The extension never generates a summary by making another model call.
4. A successful reply folds the activity row. Reopen it to inspect reported usage and cost. Stop or interrupt a run to see its last reported activity. Reload the workspace and use **Chat history** to check that the activity remains available for saved turns.

5. A run may take as long as its agents are at work. The server shows a sign of life every few seconds, and the extension gives up only once nothing has arrived for five minutes. Reviews of a selection work the same way, and tell in their notification how many agents are at work. You can stop either at any time.
6. When Cascade corrects its answer after checking it, the corrected answer takes the place of the text that streamed.

**Server compatibility.** The extension requests activity with the `X-Cascade-Activity: 1` header on streaming chat requests. Live agent details need a server of 29 December 2026 or later. An older server still answers. You'll see the answer once it is complete, with elapsed time and reported usage and no agent tree, a long silent run may be cut off, and an answer that was corrected at the end is reported as incomplete. An extension upgrade preserves sign-in and existing history. Earlier replies can't acquire activity retroactively.

### Data and limits

- Each chat sends your prompt and up to ten recent completed question/answer pairs (60,000 previous characters) to `https://cascadeai.in/v1/chat/completions` and your configured providers. Stopped or failed replies are excluded. Cascade may keep its own records of requests. Local deletion only affects VS Code.
- You choose attachments explicitly and confirm them each time. They stay pinned until you remove them, change chats or reload. The limit is 20 items, 400,000 characters each and 1,000,000 total. Prompts can contain up to 100,000 characters. The outline lists up to 300 eligible relative paths from at most 2,000 search results. Full files and outlines require a local folder.
- Check names, contents and prompts for secrets. Some common credential patterns and private files are blocked. The filter cannot identify every sensitive value. No background indexing, automatic edits, command execution or extension telemetry.
- VS Code SecretStorage holds app credentials. Workspace storage holds up to 30 recent chats and 60 turns per chat, within a total size limit. It includes prompts, answers, attachment labels, agent activity and available provider summaries. File snapshots stay in memory, but answers and summaries can quote code. Activity and summaries stay out of follow-up prompts and **Copy reply**. History belongs to this VS Code workspace and profile, separate from existing web conversations. Clear it before sharing a computer or changing accounts.

## More tools

For a one-off report, right-click selected code and choose **Cascade AI → Review Selection**, **Explain Selection**, **Suggest Tests** or **Ask About Selection**. Choose a route and check the confirmation. Use the account menu to reopen, copy or clear the last report in this window.

To watch local agents, run `cascade dashboard --port 4891` from the intended project using the [Cascade CLI](https://cascadeai.in/docs/cli), then choose **Account and tools → Open live agent tree**. The dashboard uses its own login. The `cascadeAi.dashboardPort` user setting changes the loopback port. Stop it with Ctrl+C in its terminal.

## Troubleshooting

- **No chat command or only the old Review panel.** Check the installed version and active profile, exit any older Extension Development Host, then reload the desktop window. Use **View: Open View… → Cascade AI** or **Cascade AI: Open Chat**. If activation fails, check **Output → Log (Extension Host)**. Remove personal data before sharing logs.
- **Waiting for browser.** Use the browser on the computer running desktop VS Code. Allow the temporary loopback redirect. If cookies or session storage are blocked, enable them for Cascade, cancel the attempt and start again. A remote browser cannot reach your desktop callback.
- **Check connection succeeds but chat fails.** Check Connected apps, available providers, credit and plan limits. For a revoked session, sign out and sign in again. If the connection drops, check Cascade usage before retrying to avoid duplicate costs.
- **Uninstall.** Clear local history if needed. Sign out, or remove and revoke your app key in Connected apps. In Extensions select Cascade AI → **Uninstall**.

## Run from source

Open `vscode/` as a folder. Press **F5** and choose **Run Cascade AI**. The Extension Development Host opens `sample/average.js`. To test your project, open that folder in the development window. Disable an older installed preview first. No compilation step is needed.

With Node.js 22.22.2 or newer, run these commands from `vscode/`.

```sh
npm test
npm run package
code --install-extension cascade-ai-vscode-*.vsix
```

Packaging fetches a pinned VS Code packaging tool via npx. The preview workflow also runs Chrome interaction tests and exercises the installed VSIX on Linux with VS Code 1.95.0 and the current stable version.
