# Cascade AI for VS Code

Ask about your code, and watch a team of AI agents work on the answer. One plans, others do the work, and the result is checked before you see it.

**This is a preview.** Tell us what you run into: [report a problem](https://github.com/Varun-SV/Cascade-AI/issues).

![The Cascade sidebar in VS Code: a new chat, the agents at work, and an answer with its cost](https://raw.githubusercontent.com/Varun-SV/Cascade-AI/main/vscode/media/screenshots/sidebar.png)

## Complete Autonomous in a terminal

In a trusted project, start Cascade CLI 1.10.0 or later in the integrated terminal. Enter `/auto complete <task>`, check the folder and type `RUN` to confirm one run. **⚠ Cascade can execute permitted commands, delete files and send data without asking. Some actions cannot be undone.** Press Esc to stop. The next task uses your usual settings. Sidebar chat stays read-only.

## What you can do

- **Ask about the whole project.** The agents look up what your question needs: they search, list folders and read files. You allow it once for each project, and each reply says which files they read.
- **Chat in the sidebar.** Attach a selection, a file or an outline of your project yourself, too. Your chats stay in the workspace, and you can go on with them later.
- **See the agents at work:** who does what, for how long and with which model, and a summary of the thinking where the model gives one.
- **Have it keep things in mind:** in all your projects, in this one for everyone, or in this one only for you. Write `/remember` and a note in the chat. When a message says something lasting, like "from now on, answer in German", you are asked whether to keep it.
- **Review a selection.** Right-click some code and choose **Cascade AI → Review Selection**, **Explain Selection**, **Suggest Tests** or **Ask About Selection**.
- **Choose how much effort goes in.** **Fast** uses one model. **Balanced** lets Cascade decide. **Quality** can spend more for a more thorough result.
- **See what it cost,** below each answer, when the model reports it.
- **Use your ChatGPT plan or GitHub Copilot:** let Cascade run on this computer instead of on cascadeai.in. See [below](#run-on-this-computer).
- **See a website while it is built:** open an HTML file and click **Preview Website** at the top right. The page runs beside your code, with its styles, scripts and pictures, and changes as you type. **Change a part** lets you click something in it and puts it into your message. The page runs apart from VS Code, without a network, unless you allow an address.
- **Set it up your way:** the account icon → **Settings** has the models for planning, managing and working, what may be used on this computer, limits for a message and for a day, thinking, skills, and the web search, with a service of your own if you like.

## Get started

1. Open a project you trust, and click the Cascade icon in the bar at the side.
2. Sign in with **Cascade**, **Google** or **GitHub**. Your browser opens for that.
3. Cascade works with your own AI providers. Click the account icon, then **Provider keys**, and add a key of Anthropic, OpenAI, Google Gemini, OpenRouter or another service that works like OpenAI.
4. Ask something. The first time, VS Code asks whether the agents may read this project.

Want a look first? The account icon has **Preview agent activity** and an offline demo. Neither needs an account.

## Run on this computer

Cascade can answer here, without an account at cascadeai.in. It then uses the Cascade terminal program with what is set up there: your **ChatGPT plan**, **GitHub Copilot**, provider keys, or Ollama.

1. On the start page click **Run on this computer**, or run **Cascade AI: Where Cascade Runs** at any time.
2. If the program is missing, **Install** runs `npm install -g cascade-ai` in a terminal. That needs [Node.js](https://nodejs.org) 22.22.2 or newer.
3. Choose which models to use, for example **ChatGPT plan**, and sign in with your browser. Eligible use counts against your plan and not as API costs. The line under the message box shows when it is in use, and leads to your usage.

Everything else works as described here: the agents read your project only if you allow it, and change and run nothing. Provider keys that you keep in VS Code are used only when nothing else is set up on this computer.

## Connections

Open **Cascade AI → Connections** in the sidebar or run **Cascade AI: Connections**. On this computer, use Cascade CLI 1.11.0 or newer. Sign in to Hugging Face, OpenRouter, a ChatGPT plan or GitHub Copilot where available. The CLI handles browser sign-in, and the extension reads configuration flags.

GitLab, Linear, Notion, Sentry and Atlassian start with read-only tools. After sign-in choose **Enable in local sidebar** to allow an app in local chats across projects. Search terms may contain project details. App results can be sent to your chosen models. Use **Disable in local sidebar** to turn it off. Reconnecting turns it off until you opt in again. Project access stays read-only.

In cloud mode the menu opens Connections for hosted chat or the provider keys used by the extension. Web sign-ins stay on the web.

## What is sent, and where

This is about cascadeai.in, where Cascade runs unless you change it. **On this computer** the same rules hold for your project, but your messages, what you attach and what the agents read go straight to your AI providers. Nothing goes to cascadeai.in, no chat is kept there, and your sign-ins stay in the terminal program: the extension never sees them.


- Nothing is sent until you do. You choose what to attach, and are asked before attached code goes out. There is no indexing in the background, and the extension collects no usage data.
- Your message, what you attached, what the agents read and the recent messages of that chat go to cascadeai.in and to the AI providers you use there. They can charge you for it.
- **The agents read your project only if you allow it,** and only while they work on a message of yours. You are asked once for each project and account, and again when another folder is added. The folder button under your message turns it off. **Fast** never reads it.
- They get the lines they search for and the files they open, of the project alone. Hidden files, what `.gitignore` lists, links out of the project, and files that usually hold secrets stay out. Text that looks like a key is replaced before it leaves your computer.
- While they can read your project, the web is off for them, so that no search and no address takes your code elsewhere. If you need both, there is a setting for searching: a search then goes to a search service and can contain words from your project. For a question that is only about the web, turn the folder button off. A review of a selection that takes `CASCADE.md` along never uses the web.
- The extension does not change your code or run commands. The one file of a project it writes to is `CASCADE.md`, when you add a note for everyone.
- **Your notes are plain files** that you can open, change and empty: account icon → **Memory**. Those for all projects, and those for this project only for you, stay on this computer. Those for everyone are in `CASCADE.md` in the project, which Cascade in the terminal reads as well. Nothing is noted without your click.
- The notes go along with each message, `CASCADE.md` only while the agents may read the project, and not when `.gitignore` lists it. When you are asked before something is sent, the notes are named there, too. Signing out or clearing the chats leaves them. Each reply says which ones it had, and a setting turns them off.
- Sign-ins and provider keys are kept in VS Code's secret storage. The keys go to cascadeai.in with each request, are used for that run and are not saved there.
- **Sign out** ends the sign-in and leaves your provider keys in VS Code: remove them under **Provider keys**. An app key that you remove here stays valid until you revoke it on [cascadeai.in](https://cascadeai.in) under **Settings → Connected apps**.
- Chats are kept in this workspace, and answers in them can quote your code. **Chat history → Clear local history** deletes them from VS Code only. Your Cascade account keeps the chats too, on [cascadeai.in](https://cascadeai.in), where you can delete them.
- Leaving out files and text that look secret cannot catch everything. Keep passwords out of your code, and check what you attach.

## Good to know

- An answer is written while you watch. With OpenRouter, Ollama and OpenAI-compatible services it usually appears once it is complete.
- A run may take as long as its agents are at work, and you can stop it at any time. Work that is done already may still be billed.
- It needs a desktop version of VS Code, 1.95 or newer. It has been tested on Linux. Windows and macOS are not confirmed yet.
- Only folders on this computer can be read, not those of a remote window. A file can have up to 8 MB, and the agents read long ones in parts.
- You can attach up to 20 items to a message, with 400,000 characters each and 1,000,000 together. That is about 10,000 lines of code in one file. What is too long for the model is shortened first.
- A request stops at 50 cents, unless you set another limit under **Settings → Costs**. A big file, or a question about a large project, can need more. There you can also limit what all runs of a day cost together.
- **Never want to pay for keys?** On this computer, tick only **ChatGPT plan** under **Settings → Models**. Then nothing else is used, even where it is set up.
- **As in the terminal** in the settings means: what Cascade is set to on this computer holds. **Automatic** goes before it, for VS Code only.
- **Settings → Advanced → Explain risky commands** is off by default. Turn it on and open a new VS Code terminal with Cascade CLI 1.9.3 or later. Cascade can send a shell or Git command to your configured model for a short explanation before you decide whether to allow it. Your provider may charge for this. An explicit CLI setting takes priority. Sidebar chat remains read-only, whether it runs locally or online.

## If something does not work

- **Cascade is not found on this computer.** Restart VS Code after installing it. If that does not help, enter the path of the `cascade` program in the settings under **Program**: `which cascade` shows it, or `where cascade` on Windows.
- **It cannot reach cascadeai.in on a company network.** Turn on the VS Code setting **Http: Electron Fetch** and reload the window. VS Code then connects the way your browser does, with its proxy, its sign-in and the certificates of your company. If you know the address of the proxy, you can enter it under **Http: Proxy** instead, and Cascade on this computer uses it, too. The message says what was in the way, and **Details** shows a log that you can send to your IT or to us: it names what was tried and the kind of error, with no address, no key and nothing of what you sent. A company can also block cascadeai.in or the AI providers. Then only its IT can allow them.
- **The browser does not come back to VS Code.** Use the browser on the same computer, and allow it to open the local address. Then cancel and sign in again.
- **You are signed in, but a chat fails.** Open **Provider keys**, choose the key and then **Check**. See on the provider's website that it has credit left.
- **You saved keys on the website for your apps.** Cascade uses those as long as there are none in VS Code.
- **You had a test version before.** That one was named `cascade-ai-local.cascade-ai-vscode`, and this one cannot reach its sign-in or chats. So first, in the old one, clear the local history of each project you do not want to keep and sign out, or remove your app key and revoke it on the website. Then uninstall it, or you see Cascade twice. You sign in once more here.

Cascade also runs [on the web](https://cascadeai.in), on the desktop and in the terminal. It is [open source](https://github.com/Varun-SV/Cascade-AI) under the MIT licence.
