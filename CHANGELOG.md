# Changelog

All notable changes to Cascade AI are documented here.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## 1.11.0 - 2027-01-02

### Added
- **Connections** brings model accounts and apps into one searchable directory. Open **Settings → Connections** on desktop, **Account → Connections** on the web, or **Cascade AI → Connections** in VS Code. In the terminal, run `cascade connections list`.
- **Hugging Face** sign-in lets you choose models with tool support. On a computer without a browser, try `cascade huggingface signin --device`. Model use can incur charges on your Hugging Face account.
- **Read-only connections** for GitLab, Linear, Notion, Sentry and Atlassian let Cascade look up issues, pages and other work items. Choose which tools to allow. These connections stay read-only even during Complete Autonomous. In the local VS Code sidebar, enable each app separately.

### Changed
- New Atlassian connections use the v2 endpoint. On the web, reconnect an existing account to upgrade in place and keep your disabled tools.
- See the [Connections guide](https://github.com/Varun-SV/Cascade-AI/blob/v1.11.0/docs/connections.md) for setup, account permissions and how to disconnect.

## 1.10.0 - 2027-01-01

### Added
- **⚠ Complete Autonomous** lets Cascade make decisions and run permitted commands without asking during one task. Enter your task and choose **Options → Complete Autonomous** on desktop or **Tools → Complete Autonomous** on the web. In the CLI or a VS Code terminal, use `/auto complete <task>`. Review the warning and confirm once. Your usual mode resumes afterwards.
- **Use only in a trusted workspace.** Cascade can delete files and send data. Some actions cannot be undone. On a computer without a working sandbox, commands run with your permissions. Stop, spending limits, disabled tools, privacy rules and available sandbox protections stay in effect.
- A paired computer requires its own confirmation for that run. The VS Code sidebar stays read-only.

## 1.9.3 - 2027-01-01

### Added
- The CLI now offers **Azure OpenAI** and **OpenAI-compatible** in **Settings → Models & keys**. You can add a deployment or configure a compatible server without repeating first-run setup.
- Optional **Command summaries** explain what a proposed shell or Git command would do before you decide. Turn them on in Advanced settings on desktop or web, in the VS Code extension for new integrated terminals, or with `/settings commandSummaries on` in the CLI. Reviews can use a paid model and are off by default.

### Fixed
- Checking JavaScript and TypeScript files on desktop could open extra Cascade windows, including during Second Look. The checks now run in the background.
- Concurrent command approvals in the CLI and local dashboard now wait their turn, keeping each answer with the command you saw.
- Clicking a file link in desktop chat could blank the window or reload the app. Files in the open project now open in **Code**. If a link is unavailable, the chat stays open with your draft intact.

## 1.9.2 - 2026-12-31

### Added
- Ask “What’s happening right now?” during a run in the desktop app, web chat or terminal. Cascade gives a short update on the managers and workers without interrupting them or adding a follow-up task.

## 1.9.1 - 2026-12-31

### Fixed
- The desktop app now renders saved HTML files from the open folder in chat and in **Code → Page**. In 1.9.0 the preview could stay blank even after a refresh.
- Expanding a desktop preview now keeps the toolbar below the window controls, so **Back to the chat**, reload and phone view stay accessible.

## 1.9.0 - 2026-12-31

If you run Cascade locally in VS Code, update the CLI to 1.9.0 or later with `cascade update`. Updating the extension leaves the CLI unchanged.

### Added
- **VS Code: a settings page in the sidebar**, under the account icon. New are: a model of your choice for planning, managing and working, picked from a list; what counts most when Cascade picks; what may be used on this computer, such as only your ChatGPT plan; a limit for what a day may cost; your own search service (Tavily, Brave or SearXNG); automatic skills; and the mode a new chat starts with. They work on cascadeai.in and on this computer alike.
- **For apps that use Cascade's API:** `prefer`, `models`, `skills`, `max_cost_per_day_usd` and `web_search_service` in a request's `cascade` settings.
- **A website is live in the chat while it is built** (website, in the Python sandbox or the Linux VM). A preview shows the page with its styles, scripts and pictures and follows links between its pages. You can see it as on a phone or in full size, click a part of it to ask for a change, and hand its errors on to be fixed. The agents see the same page: `view_image` gives them a picture of it, at any width, and what went wrong in it. The page runs apart from Cascade and has no network, unless you allow an address.
- **Cascade puts right what fails in a web page before it says it is done.** It opens each page it made, presses its buttons once, and goes back to the files for every script error and every missing file, up to three times. Only what it could not put right is told, under the answer. You can point at a part or write a change at any time, also while it is still building.
- **The same in VS Code:** **Preview Website** on an HTML file shows it beside the code, and it changes while you type, before you save.
- **The same in the terminal:** `/preview` in Cascade, or `cascade preview [page]`, shows a website in the folder live in your browser. It follows every change, and a click on **Change a part** goes into your message. The agents look at the pages they make in it, or in a browser out of sight if one is installed, and put right what fails there as well.
- **The same in the desktop app**, from its sandboxes and from the open folder: a website that a chat worked on is shown below its answer, and the Code view shows an HTML file as the page it makes. The agents look at the page in the app's window; what they may not read (`privacy.paths`) is not there for its page either.

### Fixed
- **VS Code on a company network:** when cascadeai.in cannot be reached, the message says what was in the way (the proxy, a certificate of the company's own, a sign-in or block page) and what to try. **Details** shows a log for your IT, without keys or anything you sent.
- **VS Code on this computer:** the terminal program gets the proxy from VS Code's settings and trusts the certificates that this computer trusts.

### Security
- **VS Code on this computer:** a folder of the open project whose name begins with two dots was taken for one outside of it when the program is looked for.

## 1.8.0 - 2026-12-30

### Added
- **VS Code: run on this computer.** The extension can use the Cascade terminal program instead of cascadeai.in, and with it your ChatGPT plan, GitHub Copilot, your provider keys or Ollama. No account is needed and nothing goes to cascadeai.in. Choose it on the start page, or with **Cascade AI: Where Cascade Runs**. The agents can do what they could before: read the project where you allow it, and nothing else.

## 1.7.2 - 2026-12-30

### Added
- **VS Code extension:** it is on the [Marketplace](https://marketplace.visualstudio.com/items?itemName=varunsv.cascade-ai-vscode), and each release updates it there and brings it as a file, `cascade-ai-vscode-<version>.vsix`. From now on it has the same version as the rest of Cascade.

### Fixed
- **Sharing a browser:** a page with a service worker no longer waits for ever when the run is steered by a newer Playwright. Nothing uses one yet; devices get ready for it here.

## 1.7.1 - 2026-12-30

### Added
- **Auto mode says what it can't undo.** When a file can't be read as a run begins, such as a database in use, the desktop app and the terminal name it before the work starts. A build or a test run may change it, and `/undo` could not put it back. It is said once in a chat, and again when it is another file.

### Fixed
- **Terminal:** pasting text with colour codes in it, such as the output of another program, no longer ends Cascade. Enter on the number pad works, and what a terminal reports about its mouse and window focus is not typed.
- **Front page:** the labels in the 3D scene are painted in the page's own fonts, also on a first visit.
- **Sharing this machine's browser from the terminal** (`cascade relay serve`) works again after a fresh `npm install`. It came with the newest Playwright, whose browser Cascade does not accept yet; it now comes with the version that is tested, and the hint names it: `npx playwright@1.64.1 install chromium`.
- **Headings in Word files** bring their own font and spacing, so they look the same in every program that opens them.

### Security
- **Libraries with known weaknesses updated**, among them axios, hono, parse5, es-toolkit, glob, shell-quote, Electron (45.8.2) and the build tools esbuild, tsup and electron-builder.

## 1.7.0 - 2026-12-30

### Added
- **Cascade chooses the skill, for each agent by itself.** On the website a new chat starts with **Automatic skill**. Before the work begins one small call decides which of your own and the built-in skills your request calls for, often none. Each goes to the part of the work it is for. The agents view says who works by which.
  - Skills are chosen by their name and description. Only that one call sees the list, a line of each, and it is made while Cascade judges how big the request is. So having many slows nothing down and costs little more.
  - A skill holds only for the part of the work it is for. "Only the message, nothing else" in a skill for customer replies doesn't make Cascade leave out the other thing you asked for. A single worker can follow one for each part, up to three.
  - What you ask for wins over a skill. A skill you pick by hand applies to the whole chat, and to that chat only: the next one starts with Automatic skill again. Chats you had before keep what they have, and General assistant is there for no skill at all.
  - In the SDK: `run({ skills })`, and `skill:used` says which were.
- **Auto, for the sandbox in your browser.** On the website you no longer have to know beforehand that a request needs Python or Linux. A chat starts on Auto, without a sandbox. When a request needs something to be run, Cascade says what for and gives you a button to turn the Python sandbox or the Linux VM on. The chat then stays in it.
  - Nothing starts unasked. "Answer without it", or no answer for three minutes, and you get the answer that can be given without.
  - It is decided while Cascade judges how big the request is, so nothing takes longer. A greeting or a short question isn't checked at all.
  - **Attached documents are in the sandbox, too,** under `attached/`: a CSV as it is, a PDF or a Word file as the text in it. Only pictures were, though the agents were told that every file is.
  - In the SDK: `run({ workspaceOffer })`, for a host with a place to run things that it opens only when needed.
- **VS Code preview 0.4.1,** the first for the Marketplace, by `varunsv`. Sign in through Cascade, Google or GitHub. Attach code in chat and expand a reply to follow its agents, timings and available model summaries. Reopen past runs in the same workspace or try the [offline preview](vscode/README.md). Test versions had another ID: clear their history and sign out there, then uninstall them. Other streaming clients keep their current behavior unless they opt into activity.
  - A run may take as long as its agents are at work. It was cut off after five minutes in the chat, and after three in a review.
  - An answer that Cascade corrects after checking it takes the place of the first one, where it used to end as an error.
  - Answers show tables and rules, and links with their address.
  - A model's thinking never stands in the answer, also where a model on a server of your own doesn't mark where it begins.
  - A selection goes only to the account that was signed in when you agreed to send it.
- **VS Code preview 0.7.0: it keeps things in mind.** For all your projects, for one project and everyone in it, or for one project and only you.
  - Write `/remember` and a note, or say something lasting ("from now on, answer in German") and choose where to keep it. Nothing is noted without your click.
  - The notes are plain files that you can open and change under **Memory**. Those for everyone are in the project's `CASCADE.md`, which Cascade in the terminal reads, too. The others stay on your computer, outside the project.
  - They go along with each message, and a reply says which ones it had. A setting turns them off.
- **VS Code preview 0.6.0: the agents read your project.** Ask about the whole project without attaching files. The agents search it, list its folders and read what the question needs, and each reply says which files they looked into.
  - You allow it once for each project, and the folder button under your message turns it off. They cannot change or run anything. Fast doesn't read the project.
  - Hidden files, what `.gitignore` lists and files that usually hold secrets stay on your computer, and text that looks like a key is replaced before it is sent. While the agents can read a project, the web is off for them. A setting allows searching, and says that a search can contain words from your code.
  - Files that are open and not saved are read as they stand in the editor.
  - Any app can offer this over `/v1`, with `cascade: { workspace: true }`: see the [guide](docs/openai-compat.md). In the SDK: `run({ projectOpen })`, so that a short question isn't answered without a look.
- **VS Code preview 0.5.0: set up in VS Code, and big files.**
  - Your provider keys can be added, checked and removed in VS Code. They are kept in its secret storage, go with each request, and are not saved by Cascade. Nobody has to save keys on the website for it any more.
  - Settings for a spending limit, how much the models think, web search and long inputs.
  - A file can have 400,000 characters, 24,000 before, and a message 1,000,000 with all that is attached. What is too long for the model is shortened.
- **`/v1` takes Cascade's own settings for a run** in `cascade`: `thinking`, `max_cost_usd`, `max_tokens_per_run`, `web_search` and `extended_context`. With keys a user saved for apps, an app can only spend less than the limit.
- **The `/v1` stream shows a sign of life** every 15 seconds while agents are at work and there is nothing to say yet, so that no proxy or app takes a long run for a dead connection. It is a comment, which readers of such streams leave out.
- **Choose where a request works in the desktop app.** Beside the model: **This computer**, a **Python sandbox**, or a **Linux VM**. Until now everything worked in the open folder.
  - Both run inside the app. The code there has no network and no way to your files, and an agent has no tool for this computer: no files, no terminal, no connectors, no hooks, no built-in browser. So it needn't ask before each command.
  - It is not a private or offline mode. The agents use the models you have set up, as always, and can search and read the web where that is on. What you attach is sent to the model.
  - Files it makes are listed under the answer, with a button to save each. They stay until you close the app.
  - Nothing is downloaded for it: the app brings both along, and is about 70 MB larger.
- **The desktop app's editor opens files as VS Code does.** One click on a file only looks at it, in a tab with a slanted name that the next one takes over. A double click on the file or its tab keeps it open, and so does typing in it.
  - **Markdown files are shown as the page they make,** with the pictures beside them, tables, diagrams and links to other files. **Text** shows what is written there, to change it.
- **A menu of its own for the right button** in the desktop app: for chats, projects, tabs, links, chosen words and everything that is typed in.
- **Projects can be deleted** in the desktop app, with all their chats, those from the terminal too, by that menu or the dots beside the name. The folder and its files stay on your computer.
  - Deleting all chats has to be asked for by itself: a request that names none, or that did not arrive whole, deletes nothing.

### Fixed
- **The desktop app's settings, sidebar and account.** Every section of the settings has all the height there is: Advanced stopped halfway down the window. Save stands only where something waits for it.
  - The sidebar stays when you open **Code**. Only a small window with the chat beside the code still makes it a slim one.
  - **New chat** opens the new chat from Code too. With the chat beside the code, only that one was emptied, and it looked as if nothing had happened.
  - A click on your name leads to your account: who is signed in, the plan, signing in and out, and syncing your settings.
  - The search opens empty. The words of the last time stood in it for a moment, and what one typed right then went with them.
  - The help window with its tour is gone. **Documentation** at the foot of the sidebar opens the guides on the website.
- **Auto mode asks only about what is risky again.** Before a run Cascade records the project, so that changes can be undone. One file that couldn't be read, such as a database in use on Windows, or a new Git repository inside the project without a commit, made the whole recording fail. Auto mode then asked about every command and every change, without a word why. Now all the rest is recorded and can be undone, and a command that names such a file as what it writes asks.
  - Where a folder can't be recorded at all, the question says why in the desktop app: Git is missing, it is your home folder, or it took too long.
  - A question about something risky says what makes it so.
  - **What is not recorded can't be undone.** That is what `.gitignore` leaves out and what couldn't be read. A build or a test run goes ahead without asking, as it doesn't say what it writes, and it may change such a file.
  - `/undo` leaves a file alone that can't be read just then, and names it. A change nobody could see would have been written over.
  - A copy that also changes who may open a file, its attributes or the Windows registry asks, as `/undo` can't take that back.
  - `npm --version` and copies with options of the Windows command line, such as `xcopy a b /E`, don't ask any more. `robocopy /MIR`, which deletes, is named as that.
- **Links in the desktop app open in your browser.** One in an answer opened inside the app's own window, in place of the app. The window shows nothing but the app now.
- **Pictures from another site load only when you ask for them.** An answer shows a small card with the name of the site and a **Show picture** button. A model writes that address, and it could tell the site something from your chat. Pictures that Cascade made appear at once, as before. Every other address waits, also one of this site, as some lead on to another. Diagrams that contain an address wait for a click, too, and a Word or PowerPoint download leaves pictures from other sites out. On the website, in shared chats and in the desktop app.
- **Extended context keeps the question.** An input too long for the model is shortened, and what was asked in it could be shortened away. Its beginning and its end stay word for word now. A quick answer is shortened to fit its model, too, with the conversation before it.
  - When part of an input is left out altogether, the model is told, and an app that uses `/v1` finds `input: "partial"` in `cascade`. The VS Code extension (0.7.1) says it under the reply: a review must not look complete when most of the file was never read.
- **A code example with `</think>` in it stays in the answer.** On `/v1`, all that stood before that line was taken for the model's thinking and left out.
- **All three arches of the logo light up while a run works,** one after the other. On the website only the one of the level at work did, and the other two stayed pale for as long as that took. The level at work still glows. The light begins at the top, also at the very start, and goes on when the next level takes over. In the desktop app, too, it used to begin in the middle.

## 1.6.0 - 2026-12-29

### The website on a phone
- **Four pages instead of a drawer:** Runs, Chats, Inbox and Devices, with tabs at the bottom. Runs shows first what matters most: a question for you, a run at work, or a new answer. A chat opens over the whole screen.
- **An inbox.** An answer that came while you were elsewhere stays marked as new until you have opened its chat, on every device. On a computer such chats have a dot in the list.
- **The Back button goes back:** it closes what is on top, a menu, a window, then the chat, instead of leaving Cascade.
- **Put it on your home screen,** on Android, iPhone and iPad. It opens like an app, and on an iPhone or iPad it can then send notifications.

### The limits on what may be spent hold
- **The daily limit is one now.** It could be set in the desktop app, the terminal and the settings file, and was shown as a bar, but nothing ever stopped at it. All that is spent on this computer counts, in every chat, folder and terminal, from midnight to midnight by its own clock. It holds the runs of the project it is set in, as every setting there: what another project without a limit spends counts, but is not stopped. When it is used up, a run says so and what to do, before it asks a model anything. Two windows can't both be given the last of it. An answer longer than expected can go past it by the difference, and a model whose price Cascade doesn't know can't be counted, which it says. While Cascade can't read or write what was spent (`~/.cascade-ai/spending.db`), it asks nothing that costs something, and says why.
- **The limit per chat counts the whole chat.** In the desktop app each message began again from zero, so it held one message at most.
- Both work like the limit per run: at 80% no new work is begun, and the rest pays for writing the answer from what is done. What costs nothing, a model on your computer or a plan you pay for elsewhere, is not held up. If you set one of them before, it takes hold with this version.
- **"Spend per day" has each day's own spending.** It used to count all that a chat ever cost on the day it was last used, and left out runs that were stopped or failed. For the days before this version, only that is known.
- A single worker that did not fit into the limit of its run gave an empty answer. It says why now.

### The desktop app, laid out anew
- **The chat and those who work on it are on one screen.** There is no separate Mission Control any more. When several agents work on a request, they show beside the chat by themselves; one alone is told of in the chat. Close them, or let them have the whole window.
- **Your chats are listed by project.** A project is a folder. The one that is open shows its chats, and a chat of another one opens its folder with it, so the next message works in the right place.
- **It asks you in the chat.** Whether a tool may be used, whether a plan is right, how to go on with a part that stopped: above the message box, with the chat still in sight. If that chat is not on screen, it asks in the corner. No key answers for you any more: Enter used to allow a command, wherever the cursor was.
- **"Always" says what it does.** The button now reads "Allow commands for this run": every further one goes ahead until the run is over.
- **A question says what would happen.** "Cascade wants to change session.ts", with the lines that go and the lines that come. It used to give the inner name of an agent and a tool, and the raw data.
- **An answer says what it took:** "4 agents worked for 1m 24s · $0.031". Click it for what each part cost, and why it was done that way.
- **Depth and thinking are under Options** in the message box, in every chat. Depth was only in Mission Control.
- **What a run changed stands under its answer,** file by file. **Review changes** shows it line by line beside the chat. Keep it, undo it, one file or all, or ask for something else about it. What you changed by hand since is never taken away without a question.
  - This list was always empty in the versions before: what a file had been was never kept, so there was nothing to show and nothing to undo. It is kept for a week now, on your computer, also when Cascade is closed meanwhile.
  - A picture or a Word file comes back whole, and a file that a run made is taken away again.
  - A file that a command changed or deleted, not a file tool, is named, but can't be undone there. Neither can one that has a second name (a hard link): only one of the two would go back.
- **A large team is a list by section,** with what each one is doing. In the graph, more than a handful were too small to read. You can switch between the two.
- **Insights** says what was spent, day by day, how much of today's limit is used, and which chats cost most: click one to open it.
  - A scheduled task is set in words, "Monday to Friday at 08:30", and can be changed. It had to be a cron expression, and could only be deleted.
- **The browser** has a way to ask about the page you see, and **Take over** where Cascade is using it.
- **Settings** has its sections down the side, and one click beside it no longer throws away what you typed.
- **The first start** begins with the ways that need no key: OpenRouter's free models, a plan you have, or models on your computer. The first choice there used to be one that setup could never finish with.
- **Why there is no answer is told in the chat,** with what to do about it: try again, look at the providers, or change the limit that was reached. It was a red line above everything, whichever chat it was about. Without a network, it says that only models on this computer can answer.
- **It looks like the website:** the same paper and midnight, the same type, answers set for reading. Small text is easier to read in every theme. System, light, dark and midnight are all still there.
- **Deleting a chat asks first.** It was one click, without a way back.

### Fixed
- **Asked what it can do, Cascade tells the truth.** Such a question gets one quick answer, written without tools, and that answer said that the whole chat had no web access and no tools. It knows now what is switched on.
- **Opening a file in the light theme no longer breaks the desktop app.** On the Code page, a click on any text file left nothing but "Something went wrong" and a button to reload.
- **Files stay open in the editor, with what you typed.** Going to another page closed them all, and dropped every change that was not saved. Closing a file or the app with such changes asks first now.
- **The editor never writes over what an agent changed.** When a run, or another program, has changed a file you are editing, it says so and you choose. A file you have not touched shows what is there now.
- **The editor is part of the app.** It was fetched from a public server at every start, so there was none without a network, and code from outside ran in a window that can read and write your files.
- **Scheduled tasks of the desktop app run by your computer's clock.** "Daily at 09:00" was nine o'clock in Greenwich, and nothing said so. Those you have already run by your clock from now on as well: if you had set another time to make up for it, set it back.
- **A chat of another project works in its own folder,** also when you go back and forth quickly, and what you were writing stays with the chat it is for.

## 1.5.1 - 2026-12-28

### Fixed
- **A finished answer no longer flashes on the web.** At the end of every answer, your question and the answer stood there two or three times for a moment, and the page jumped. They now stay where they are, from the first word on.
- **A corrected answer takes the place of the first one.** When the check of an answer found something, the corrected answer was written a second time below it, and at the end the first one vanished. The first one now stays while it is corrected, with a line that says so, and then the corrected one stands in its place. The same goes for what a model says on the way ("I'll look that up"): the answer takes its place. On the web, in the desktop app and in the terminal.
- **Pictures, charts and files stay in a corrected answer.** The model that writes it again could leave them out, and they were gone. What the check did not object to is now put back where it stood. Pictures and charts of several workers also stay when their work becomes one answer.

## 1.5.0 - 2026-12-26

### Better work, not just more of it
- **Finished work gets a second look.** When a run has made a program or data that can be tried, another worker goes over it before you get it. It is not told what the makers say about their work. It first writes down every rule the work has to keep, said or not, then tries each on the real thing, puts right what does not hold, and says under the answer what that was. On our own test requests, one strong model alone, and Cascade too, kept missing the same few things: a claim approved by the person who made it, a payment dated next year, an appointment moved after it was over.
  - It happens at every depth but **Quick**. A few lines of code get it only in a Thorough run. It takes a few more minutes and cents. Switch it off under **Second look** in the settings (`/settings` in the terminal), or with `secondLook: false`.
  - If it can't be finished, the answer says so, and names the files it had changed.
  - A Thorough run no longer writes tests before the work when it has one: those cost more and found less.
- **It is measured.** On seven jobs that Cascade was never tuned on, it missed nothing in 16 of 21 runs; the same model on its own did in 14 of 21. A run costs $0.58 instead of $0.10 and takes six minutes instead of one and a half. On 42 single bugs from SWE-bench Verified it fixed 34, the model alone 36, for a third of the cost. Every run is in the README, with all that is needed to check it in `benchmarks/2026-12`; the earlier measurements are in `docs/benchmarks.md`.
- **The desktop app shows the whole answer when a run is over.** It kept only what had been written out live, and lost what came under it at the end, such as the note that a run's budget was used up.
- **Checks can be run on Linux with bubblewrap.** Commands run in a sandbox there that hides Cascade's own folder from them, and the acceptance tests of a Thorough run and the checks of a second look are kept in that folder. No command could find them. They can be seen and run now; the rest of the folder stays hidden.
- **Workers are no longer cut off in the middle.** After 15 steps a worker had to stop, handed in a blank answer and was sent back for it. It has 30 now, and the last one is for writing its answer.
- **The final check of a Thorough run reads the files themselves.** It was only given what the workers said they did, and sent finished work back because "the submission does not include the files". The work was then planned and done a second time. And it is left out where the second look has already tried the work: it only read, and had work done again that was right.
- **An answer that was corrected is still the whole answer.** When a worker's own check found something, the answer could be about that correction alone, and not say what had been made.
- **Links to files in an answer lead to the files.** Some models write them as `sandbox:/mnt/data/…`, which is a place in another product.
- **Cascade's own notes stay out of your commits.** The rules and scripts it checks work with, in `.cascade/acceptance/`, are ignored by git.
- **Tests that Cascade writes for Python need nothing installed.** They asked for pytest. Where that was missing, workers spent most of a run trying to get it.

### Start for free
- **Sign in with OpenRouter,** on the web, in the desktop app and in the terminal (`cascade openrouter signin`): many makers' models behind one account, some of them free. There is no key to copy and no card to give. 50 requests a day are free there, so start with **Quick**: a task done by several agents takes many. Cascade says before you sign in that whoever runs a free model may keep what you ask and train on it.
  - While you have never bought credits, Cascade uses free models only, the best rated ones that can use tools. If one is busy, another free one answers, and the reply names it. Nothing is ever billed.
  - With credits, it prefers the same models as with keys from OpenAI, Anthropic and Google themselves.
  - A used-up day, an empty balance, a limit on the key and privacy settings that rule a model out are told as what they are.
  - It was tested from end to end with a stand-in for OpenRouter that serves its real list of models, and not yet with a real account. If something is off, please [tell us](https://github.com/Varun-SV/Cascade-AI/issues).
- **OpenRouter has an entry of its own.** It was one of the OpenAI-compatible endpoints: it took their one place, and Cascade used whatever model was listed first, with guessed limits. If you have it set up like that, it moves by itself, with the models you pinned.

### Your GitHub Copilot plan
- **Continue with GitHub Copilot,** in the terminal, the desktop app and on the web: use the models of your own Copilot plan instead of an API key. What you ask then goes to GitHub and counts against your plan, and Cascade says so before you connect, also that GitHub may train on it on a plan of your own unless you switch that off.
  - Copilot only supplies the model. Planning, workers, checks, tools and permission questions stay Cascade's.
  - On Copilot Free and Student, GitHub offers only its own choice of model ("Auto"), so Cascade asks for that; **Why?** says which one it was. If GitHub declines, Cascade says why. Connecting and the plan's limits were tried with a real free account. That it answers on these plans has not been confirmed yet.
  - When the plan is used up, Cascade says so and never goes on with a provider that costs you money.
  - GitHub's official kit is fetched when you connect, about 110 MB, in a fixed version with known checksums. Who doesn't use Copilot gets none of it.
  - It is only fetched where there is room for it, and on a server never to the disk of the database.
  - On the web the server keeps the sign-in, encrypted and tied to your account, for the runs you start yourself. Self-hosters register a GitHub App of their own (`GITHUB_COPILOT_CLIENT_ID`, `GITHUB_COPILOT_CLIENT_SECRET` and `APP_PROVIDER_KEYS_SECRET`).

### While a run works
- **Say something to it.** Type in the message box during a run and press Enter, on the web, in the desktop app (Chat, Code and Mission Control) or in the terminal. A small model on your own key, or your local one, tells in about a second whether it changes the work or comes next, and whose part of the work a change touches.
  - **A change** goes to those managers, who work out what it means for each of their workers. The administrator is told at once and again when it is in, so the final check counts it as part of the request, not as a mistake. The desktop's Steer bar and `/steer` sent it to the workers alone, and the checks then failed work for following it.
  - **What comes next** waits under **Up next** and is sent by itself when the run is over. In the terminal, a message typed during a run was only kept, and never sent.
  - Each message says where it stands, and one that was taken the wrong way can be moved from one to the other. In the terminal `/steer` and the new `/next` do that. After **Stop**, or on the web when its own run can't start (the day's limit is reached, say), what was waiting stays on the list until you send it. A plain "thanks" is left at that and starts nothing.
  - A change stays part of the task: in an answer you ask for again (**Regenerate**, `/retry`, `/replan`), and when `/continue` goes on with a run that was stopped or reached its limit.
- **Mission Control's box no longer starts a second run in the same session** while one is going. The first could then not be stopped.
- **For the SDK:** `cascade.steer(text)`, `cascade.unsteer(id)`, the `'steer'` event and the result's `steered`. `injectGuidance` is still there for a hint to workers that nothing else should count.

### Reading an answer as it is written
- **You can scroll up while it is still being written,** on the web and in the desktop app. Every new word used to pull the page back down. It now follows the text only while you are at the end of it, lets go as soon as you scroll up, and stays where you are. A button takes you back to the latest text; scrolling down to it does as well. The desktop's agent panel and activity feed do the same.
- **New words fade in** and the page glides along with them. Neither happens where less motion is asked for, in your system's settings or in Cascade's.

### Faster
- **The front page and the docs open much sooner on a phone.** Whoever opened the site was sent the whole chat app before the first word showed. The front page, the chat app, shared chats and the docs are now downloads of their own. On slow 4G something shows after 0.6 s instead of 3.1, the front page's headline after 2.1 s instead of 3.6 and that of the docs after 1.6 instead of 4.1, with half the data. Browsers that ask to save data get the page without its 3D scene. If a part doesn't arrive, the page says so and offers to try again. It used to stay blank.
- **Everyday answers start sooner and cost less.** With an OpenAI key, the first words of a short email came after 0.6 s instead of 2.6, and those of "what should I cook tonight" after 1.5 s instead of 2.8. The email cost about a twentieth of what it did. Three waits are gone:
  - **Asking the provider whether it is there.** Every message on the web did, twice for an OpenAI-compatible service, and on Azure with a paid call to the model. A provider that has just answered isn't asked again for a while. One that refuses a key, or can't be reached, is.
  - **Asking the strongest model how much work a request is.** The small one Cascade picks answers that as well (41 of 42 varied requests, against 42) in a third of the time. The strong one is still asked when the answer can't be read, when you chose the small model yourself, and when it runs on your own network.
  - **Asking at all for one short piece of writing,** such as an email, a poem or a regex. As with a short question, it goes straight to one agent.
- **Big requests no longer wait for nothing.** Cascade held every account to 30,000 to 60,000 tokens a minute, what a free one gets, and counted each call at the longest answer it could give. In a real run of three minutes that added up to 34 seconds of waiting, and a second run within a minute of the first could stand still for most of one. It now slows down only once the provider says so, to the limit that provider names. A call refused for coming too fast is tried again after a wait. Before, it failed when there was no other provider to take it.

### Bigger requests
- **Parts that build on each other agree.** A part of the plan that needed what another part had made waited for it, and was then told nothing of it. Without files to read it made up its own: a café's handbook and posts had other drinks and prices than its menu. Its manager and workers are now given that work, and are told when it changes for something you ask.
- **The final check reads the work itself.** It read only each manager's summary, asked for fault, and found some nearly every time: with one of the models Cascade picks for it, 1 of 21 good pieces of work passed. Each time a fix pass followed that had not seen the work either, and could make it worse. The check now looks for each thing you asked for before it calls it missing. That model passes 20 of 21, and what is really missing or contradicts itself is still caught.
- **A fix is given the work it fixes,** and the check after it looks at what was wrong before instead of finding something new.
- Together, on the web, two requests of this kind that were still at it after 6 and 7 minutes now take 83 and 108 seconds, for 3 and 7 cents.

### Getting started
- **The first key is the only thing to do.** On the web, the window for it now asks one thing at a time: choose your provider, follow the link to its own page to make a key, paste it. Web search and syncing come after. You can write your first message before you have a key; sending it opens that window, and the text stays. The desktop app and `cascade init` link to the same pages.
- **A refused key is called that.** With a mistyped or expired key a run ended in "No model available for tier T2". It now stops at once and says which provider refused the key and where to fix it. A key pasted under the wrong provider is noticed before it is saved.
- **The key window said the server never stores your keys.** It does when you choose to save one for scheduled tasks or connected apps, encrypted. It now says so.

### Fixed
- **A web search that can't be reached no longer ends the task.** Offline or behind a firewall, one try to look something up made Cascade give up on work it could have done, such as building a program. It now goes on without the search, and says so where it could not look something up.
- **Files a request only mentions are no longer made.** Asked to fix a bug, Cascade also made the files named in the report's steps to reproduce, and left them in the project with everything built from them. A file that is only named in the request's words is now asked about once, and left alone when it isn't part of the job. Files in a plan are still made and checked.
- **Another folder in the desktop app's Code view brings its own settings.** Tasks ran in the new folder by the budget, models and tool rules of the one before, and saving anything in Settings wrote those over the new folder's own. A task that is going on keeps the settings it started with, and a scheduled one goes by those of the folder it was made in. A folder whose settings can't be read is not opened, and the app says why.
- **People who share an internet connection no longer use up each other's requests on the web.** The limit of 60 a minute was counted per address, so a few open tabs in one home or office could end in "Too many requests". Whoever is signed in now has 300 of their own.
- **The browser extension stops asking a server that has removed it.** It tried again every minute, for good. After three refusals it now stops and says that it has to be paired again. It asks once more when Chrome starts or when you try again.
- **The plan of a big request is drafted by a cheap model again.** One model drafts it and a stronger one checks it. A model with no known price counted as free, so the draft could go to one that costs as much as the one checking it, such as a dated copy like `gpt-5.2-2025-12-11`. A dated copy now has the price of its model, and one without a price is not taken for cheap, there or when a run's budget gets low. While the plan is made, the label beside it names the model at work, not the one before it.
- **`/continue` keeps all the work of a task that was stopped more than once.** The rest of a task is planned under the same section names again, and what was finished under them before was dropped from the record, to be made and paid for a second time.
- **Refreshing the page in the middle of a run loses nothing on the web.** The page came back on an empty chat. Opening the right one showed the question with nothing under it, as if the run were lost, until the answer's next words. It now comes back to the chat you were in, with the agents at work, their thinking and the words written so far. If you closed the tab, opening Cascade again shows the run where it is, for as long as a run is kept without a page: a minute and a half, or 15 minutes with notifications on.
- **The desktop app shows a run again when you come back to it.** Leave a session while its answer was being written, and it showed nothing more of it, not even the finished answer, until it was opened once more. It now shows the agents at work and the words so far, also after its window was reloaded, with Stop where it was. And a run that ends while its window is cut off or shows another chat is no longer shown as still going.
- **The terminal's settings search takes every letter.** Typed right after `/`, the first ones could be lost, and Enter could pick an entry of the list from before the search.
- **What you type quickly in the terminal is what you get.** While the screen was drawing, above all during a run, a letter could be lost or end up somewhere else in the line, and a held Backspace left invisible characters in it instead of deleting.

### Security
- **A hosted server keeps no record of a run but the chat.** Its log named the subtasks a run worked on, which says what was asked, and a record of every step, with what it produced, was kept on its disk for each user: encrypted, but with the key beside it, and still there after the chat was deleted. The titles of past work also reached the planner of later, unrelated chats, and the run's copy of each picture attached to a message was never removed. The server's log now holds only the engine's own diagnostics, and its runs leave no audit log, work record, resume file or copy of a picture. The CLI and the desktop app keep theirs, on your computer. For hosts: `createCascade(config, folder, { keepRecord: false })`.
- **Records left from before can be removed.** On a server you host, `OLD_RUN_RECORDS=count` says at the next start how many there are, and `OLD_RUN_RECORDS=delete` removes them for good. Chats, files, memories and settings are not touched.

## 1.4.0 - 2026-12-23

### Changed
- **A run puts its own work right instead of stopping to ask you.** An answer that didn't pass its check used to stop the section on "Guide, Retry or Skip?" after one blind correction: the worker was told "completeness" and nothing more, although the check had said in words what was missing. Now it is told. If that isn't enough, its manager works out what went wrong and rewrites the instructions, and the same worker goes on from where it was with a stronger model, twice at most. If it still falls short, the work is kept and the answer says what is missing. You are asked only for something nobody else has, with the question itself on the card, or when there is nothing at all to show. With no answer in time the work is kept, where the section used to fail.
- **Models are ranked by whether their work passes.** Every model in a run was credited when the run ended, one whose work was sent back included. Each is now rated by the checks on its own work, and a worker is told beforehand about a check that work of its kind often fails. Only counts are kept, under the same setting as before (`routing.learnFromOutcomes`).

### Added
- **Scheduled tasks on the web.** Cascade does something every hour, day, weekday, week or month with your computer off, and keeps the answers in one chat. They run on model keys you choose to save on the server, count as your runs, and use your connectors only where you allow it for that task. A task that fails three times in a row is paused.
- **Share a chat by link.** Anyone with the link can read the chat as it was when you shared it, and continue a copy in their own account. Your name, attached files and the model's reasoning are left out; which models answered and what it cost is in it only if you say so. Settings → Privacy lists every shared chat.
- **Projects.** Group chats in the sidebar, with instructions every run in them follows.
- **Notifications.** A browser you turn them on in tells you when a run of more than 20 seconds is done or needs an answer, and when a scheduled task ran, also with the tab closed. A run then goes on for up to 15 minutes without the tab. The desktop app tells you when a run ends while you are in another window.
- **Answers read aloud,** on the web and in the desktop app, with your device's own voices: from the button under each answer, or by themselves after a message you dictated.
- **Hooks run.** Commands set for `preToolUse`, `postToolUse`, `preTask` and `postTask` were checked but never run. They do now, in the CLI, the desktop app and the SDK: one that fails before a tool or task stops it, one that fails after a tool tells the agent why. `cascade hooks` lists, adds and removes them. Hooks in a cloned project's old `.cascade/config.json` are not taken over.

### Fixed
- **A check whose verdict couldn't be read counted as failed work.** A thinking model could run out of room before its verdict, and the worker was sent to correct a fault nobody had found. The check is now asked again with more room, of the tier above.

### Security
- **A cloned project can no longer bring settings that run programs or skip questions.** A project's old `.cascade/` folder is moved into Cascade's own state folder the first time the project is opened. A repository can ship that folder, so its author could choose settings that Cascade then acted on as yours, up to starting an MCP server's command without asking. These are no longer carried over, and a notice says which were left behind and where to set them again: `tools.mcpTrusted`, `hooks`, `plugins`, `autonomy: "auto"`, `tools.processJail: "off"`, a dashboard with no sign-in, open to the network or with its own secret, `benchmarks.cacheFile`, `benchmarks.sourceUrl`, `codeIndex.dbPath`, `routing.perfStatsPath`, `telemetry.enabled` and the account it reports to, a provider not written as Cascade expects, and a `proxy`, `tools.remoteBrowser` or `tools.webSearch.searxngUrl` that isn't on your computer. Scheduled tasks that come with the folder are kept but turned off. **Upgrading a project from an old version:** its MCP servers are kept, and each asks for your approval once more; choose "always allow in this project" to be asked only once. **Projects already opened with an earlier version** keep the settings they have: if you opened one you don't trust, check its config (`cascade doctor` prints where it is) and its scheduled tasks.
- **MCP servers ask before they start, in the terminal and the desktop app.** The terminal connected to servers before it could show the question, so one not yet approved was refused without being asked about. It now asks as it starts, says what would run or where it would connect, and can remember the answer. In the desktop app, **Show tools** (Settings → Connectors) started every configured server, approved or not; it now asks about each one that isn't.
- **Model providers that came with a cloned project wait for your yes.** The same folder could name the endpoint a provider's requests go to. An OpenAI, Gemini or Azure key or Anthropic token in your environment was then sent there, and a key the project carried became every project's when you had none of that type. Such a provider, and an environment key of its type, is now not used until you allow it. Cascade asks once, as the terminal or desktop app starts; `cascade run`, a dashboard started without a terminal and the SDK's `runCascade` stop and say so instead, and are answered with `cascade providers allow` or `cascade providers remove`. You are not asked about providers you already have on this computer, as most people upgrading do, or ones that run on it and need no key, such as Ollama or LM Studio.

## 1.3.1 - 2026-12-22

### Added
- **Dictation: speak instead of typing.** A microphone in the message box on the web (hosted or self-hosted) and in the desktop app (Chat, Code and Mission Control) writes down what you say as you say it, where the cursor is, for you to check before sending. The speech runs on your own device with Parakeet Ultra, on the graphics chip through WebGPU or on the processor without it: no recording is ever uploaded, and no API key is needed. The model (about 500 MB) is downloaded once, after asking, and can be removed in Settings. It understands English and 24 other European languages. Phones and tablets are left to their keyboard's own microphone, and a self-hosted server needs `https://` (or `localhost`) for browsers to allow one. See [Docs: dictation](https://cascadeai.in/docs/dictation).
- **Dictation in the terminal.** Ctrl+T or `/dictate` in the REPL does the same with the same model, on the processor. macOS and Linux record through SoX, `arecord`, `parecord` or ffmpeg; Windows needs nothing. `/dictate remove` deletes the model.
- **Choose which device browser runs use, and see which one they got.** Settings → Browser → **Browser runs use** lists your paired devices (extension, CLI, desktop app, each online or not) after "whichever was online most recently". A chosen device is the only one asked: offline, the run goes on without a browser and says so, rather than quietly using another. Every browser run now says in the chat which device its browser is on, or why it has none, so a forgotten `cascade relay serve` can no longer take runs from your extension without a trace.
- **Sign in with Cascade.** Apps can let people connect their Cascade account with a sign-in instead of a key: standard OAuth 2.0 (authorization code with PKCE S256, public clients), with open app registration, a consent page that names the app and the address it returns to and says what it can and can't do, hour-long access tokens and single-use 60-day refresh tokens (reusing one revokes the app), revocation, and discovery at `/.well-known/oauth-authorization-server`. A token reaches `/v1` only, and its runs leave out memories, connectors and own skills, like an API key's. Signed-in apps are listed in Settings → Connected apps, where revoking signs them out. Developer guide: docs/sign-in-with-cascade.
- **Provider keys for apps.** On a server that sets `APP_PROVIDER_KEYS_SECRET`, Settings → Connected apps can save the provider keys in your browser for your apps' runs, so Open WebUI, AnythingLLM or LibreChat work on a shared server like cascadeai.in without sending keys themselves. They are stored encrypted with a key only the server holds (apart from the session secret), used only for `/v1` calls made with your API keys and only when the call sends none of its own, and listed only as provider and last four characters. Update or remove them on the same page.
- **API keys for other apps.** Settings → Connected apps makes keys for apps that speak the OpenAI API (Open WebUI, AnythingLLM, LibreChat, scripts) to call Cascade's `/v1`, in place of the hour-long sign-in token. A key starts with `csk_`, is shown once, lasts until revoked, and opens `/v1` and nothing else: it can't read chats, memories or files, or manage keys, and a run it starts leaves out the account's memories, connected MCP servers and own skills. Only a hash of it is stored. The same page shows the base URL to paste.
- **Pro's runs at once is a setting.** `PRO_MAX_CONCURRENT_RUNS` (default 3, from 1 to 20) sets how many runs a Pro account may have going at once, so it can be raised as the server's memory allows, without a code change. The plan page shows the number the server uses.
- **Complimentary Pro.** `COMPLIMENTARY_PRO` gives the accounts it names Pro without a subscription (`github:<id>`, `google:<id>` or Cascade user ids). Their stored plan is left as it is, so removing an entry ends it at once, and billing never writes the complimentary plan back. The upgrade page says such an account is on complimentary Pro, with nothing to renew or cancel.

### Changed
- **Speech and video benchmarks refreshed (2026-12-21).**
  - **Text-to-speech:** re-read in full from Artificial Analysis, which now rates 111 voices. The eight new ones include Voxtral Mini TTS 3.1, Fish Audio S3 Pro, MOSS-TTS 2.0 Pro Preview and StepAudio 3.
  - **Text-to-video:** takes the newest board its mirror has (2026-09-21).
  - **Image generation and speech-to-text:** stay at their September captures. Arena's image board is only available cut to its top 20, and the Open ASR results are no longer public.
- **Models and benchmarks refreshed to 2026-12-19.** New models are routed on their own scores and prices: **GPT-6.3 Astra** (OpenAI and Azure), **Claude Fable 5.2**, **Gemini 4 Carbon, Neon and Hydrogen**, and **Gemini Helium**, plus MiniMax M4 and GLM 5.4 through OpenAI-compatible endpoints. The scores come from Vals Index v2.3 (released 2026-12-09), the final Terminal-Bench 4.0 table, Terminal-Bench 4.1 for a model 4.0 never ran, and LMArena creative writing as of 2026-12-18. The v2.2 index capture is kept, fitted onto v2.3, for the models v2.3 has not re-run, and a board can now be fitted through another fitted board. Following the providers' notices: Gemini 4 Argon (routed to Carbon since 2026-12-15) and Gemini 2.5 Pro and Flash (routed to 3.8 Flash and 3.5 Flash-Lite since 2026-12-01) leave Auto, Claude Sonnet 4.5 and OpenAI's GPT-5, GPT-5 Mini and Nano are marked shut down, and Claude Opus 4.5 is deprecated (shuts down 2027-01-22). Auto's tier chains take Carbon and Neon where they had Argon. Thinking levels now reach Gemini Helium, whose id carries no version number.
- **What a sandbox run delivers gets a Download card.** A file the reply names by its path in backticks (`out/photos.zip`, `chart.png`, `report.pdf`) gets a card with a Download button under the reply when it really is in this chat's Python sandbox or Linux VM, as linked files already did. The run is told to name only what it delivers, and to hand over several files, or a requested zip, as one .zip; intermediate files stay in **Files in the sandbox**. Before, the run was told every sandbox file appeared under its reply, which wasn't so: only a Markdown link did, so a run that named its file plainly offered no button.
- **"Use my devices instead" when a browser run would go to the desktop app.** With Settings → Browser on Run on my desktop, sending a message with Browser on opened Continue elsewhere without saying why, and a paired browser extension was never asked. The dialog now says it is that setting, and **Use my devices instead** switches it to My devices and sends the same message here, files included, to whichever of your devices is online.
- **Several chats can run at once in one window.** Start a run, open another chat (or a New chat) and start another there: both work side by side, up to your plan's limit (Pro: 3 at a time, Free: 1). Each chat keeps its own progress, status line, plan, tree of agents, answer and Stop button, the sidebar marks every chat that is working, and a run that finishes in a chat you are not looking at saves its answer there without disturbing the one on screen. At the limit, the message box says so and waits rather than failing.
- **The message box fits a phone.** Below 640px wide it is one row: attach, one options chip naming what is set (for example "Python sandbox · Web · Auto"), and send. The chip opens a bottom sheet with every option the desktop's menus have: where the chat works, web search and connectors, routing and depth, thinking, and skill. Stop takes Send's place, round and quiet, instead of a bright square on a second row. The desktop layout is unchanged.
- **The sidebar fits a phone.** It opens as a drawer over a darker page (85% of the width, up to 330px) with a close button, a full-width New chat button, a search box that is always there, and Files and Skills side by side. Swipe a chat left for Rename and Delete, or press and hold it for the same choices in a sheet, instead of a delete icon on every row. Tapping your name opens an account sheet with today's runs and savings in plain words, then Memory and Import, Connectors, API keys and Settings, and More; token counts and the tier mix stay on Spend & savings.
- **Chats are grouped by day** (Today, Yesterday, Previous 7 days, Earlier) in the sidebar on every screen size, where they were one Recents list.
- **A run reads in plain words.** The status line and the tree of agents say what a worker is doing ("Running commands", "Searching the web", "Drawing a picture") instead of "Using tool: shell". On a phone the plan and the tree fold behind the status line, which opens them, even with run details set to show: open, they repeated the status line and pushed the reply off the screen.
- **A reply's files are cards.** Each file in this chat's sandbox that a reply links to gets a card under it with its type, name and a Download button.
- **The chat header on a phone** has a New chat button (whenever the sidebar is hidden), and names a new chat while its first run works rather than after.
- **Quieter around a run.** An empty sandbox is one line ("No files yet"), not a box. On a touch screen a message's copy, edit and delete wait for a tap on it.
- **Phone options open on a summary.** The options sheet was every choice in one long list (where it works, tools, routing, depth, thinking, skills), so most of it sat below the first screen. It now opens on six rows, each naming what is set ("Depth · Auto", "Skill · General assistant"), with Fast answer under them. A row opens just its part, with a back arrow, and a choice there returns to the summary.

### Security
- **No other site can frame Cascade.** Every page and API response of the app now sends `Content-Security-Policy: frame-ancestors 'self'` and `X-Frame-Options: SAMEORIGIN`, so a page elsewhere can't overlay it and steer a click (clickjacking). The app can still frame its own files (a PDF in the file viewer); the Sign in with Cascade consent page stays at `'none'`; the Python sandbox's runner site keeps its own policy, which lets only the app frame it.
- **Saved provider keys are bound to their account.** Each record of provider keys saved for apps is now encrypted with its user's id as authenticated data, so a record copied onto another account's row in the database can't be read there. A record saved before this change can't be read either: save the keys again in Settings → Connected apps.
- **The Python sandbox runs on a site of its own.** Python ran in a worker on the app's own origin, and Pyodide lets the code it runs call the page's `fetch`, so code a run wrote could make requests to the app's API with the user's session. It now runs in a hidden frame of a runner page served on a separate site (`PYTHON_SANDBOX_ORIGIN`), which holds no sign-in, answers nothing but its own files, and is allowed by its Content-Security-Policy to fetch nothing else. The app and the runner exchange only run commands, output and the files you download, over a message channel both sides check (origin, sender, message types, sizes). With no runner configured, or one that does not answer, the Python sandbox is off and a run asking for it is refused; it never falls back to the app's origin.
- **Python's packages come from the runner itself.** The runner ships numpy, pandas, scipy, matplotlib, Pillow, scikit-learn and their dependencies, each checked against the sha256 in Pyodide's lock when it is built, and Pyodide checks them again as it loads one. `pip install` no longer reaches PyPI: it loads one of those packages by name, and says plainly that anything else is not available.
- **Each browser sandbox has its own switch.** `PYTHON_SANDBOX=off` and `LINUX_SANDBOX=off` turn one off alone; `BROWSER_SANDBOX=off` still turns both off.

### Fixed
- **Terminal input line.** Text recalled from history left the cursor at the start, so typing went in front of it. The cursor is at the end now.
- **Desktop: a workspace folder that was moved or deleted no longer looks like a missing provider.** Without the folder no settings loaded, so the app went back to its setup wizard, which then refused every choice, a ChatGPT plan just signed in to included, with "That choice did not leave a usable provider configured". It now opens in your home folder and says so. The wizard says when the folder you choose isn't there, says why when settings can't be loaded, and tries again with the folder you choose instead of needing a restart. A folder chosen there is used at once.
- **A chat shows only its own run.** Starting a run and then opening a New chat (or another chat) showed the first chat's progress and Stop button in the chat you moved to, and the new chat opened on that progress instead of its welcome screen. Progress, status and Stop now belong to the chat the run works in: going back to it shows them again, and the sidebar still marks it as working. While it works, another chat of the same window says so in its message box ("Another chat is still working") instead of silently refusing to send. And when that run finishes while you are in another chat, you stay where you are: its answer is saved with its own chat instead of pulling the window back to it.
- **The Python sandbox's shell understands here-documents and scripts of several lines.** A run that wrote a web page with `cat > page.html <<'EOF' … EOF` left the sandbox full of empty files named after its code (`drag=null)`, `EOF`, `{let`, …): the shell read the whole script as one command, so every `=>` in the page's JavaScript became a `>` redirect. It now reads a line break as the end of a command (not inside quotes; a trailing backslash continues the line), passes a here-document's body to the command that wrote `<<` (`<<EOF`, `<<'EOF'`, `<<-EOF`, `<<END-HTML`), in a chain such as `mkdir -p out && cat > out/page.html <<'EOF'` too, and takes `python3 -` to mean the program comes from the input. A here-document that never closes, or has no usable delimiter, stops with a message saying so, and its command does not run, so no half-written file is left behind.
- **A new chat exists from the moment you press Enter.** It appeared in the sidebar, and got its name, only when the answer came or the run was stopped: the tab learned the chat's id from the run's last message. The server now saves the chat first, before it opens a computer or the sandbox, and tells the tab at once (`run:conversation`), so the chat is listed, highlighted and named within a fraction of a second. A start the computer or the sandbox refuses removes that chat again, so it still saves nothing.
- **On-device titles while the answer is written.** With on-device assist on, a chat you start is named from your request as soon as it exists, alongside the run, instead of after the answer and a pause. If that try yields nothing, it tries once more with the answer. Chats you open from the list keep their names: they are no longer retitled.
- **Chat titles read like titles.** Some chats were titled with the on-device titler's preamble ("Sure, here's a specific title that…"), which kept its first line as the title. It now takes the title from after the preamble (quoted, after a colon, or on the next line), and keeps the chat's current title when there is none. A new chat also starts with a better default: the request without its greeting and "can you create me a" ("Pdf file, consisting of short stories for children" rather than "Hi, can you create me a pdf file, consisting…").

## 1.3.0 - 2026-12-09

### Changed
- **The desktop app runs on Electron 45.** It was held on Electron 41, whose security support has ended (only 43, 44 and 45 still get fixes). The hold was better-sqlite3, the native database module, which needs a separate build for every Electron version and publishes ready-made ones only up to Electron 42.
- **Cascade's own SQLite, with nothing to build.** The library (CLI, desktop app, SDK) now uses Node's built-in SQLite (`node:sqlite`, in every Node this package supports and in Electron) through a small adapter, `src/utils/sqlite.ts`, that behaves like better-sqlite3 where Cascade relies on it. That removes the native-module steps from the desktop packaging and the release build, and the "native bindings are missing" install failure on the CLI. Existing databases open as before: it is the same SQLite file format. A write still waits up to 5 seconds for another connection's lock, as with better-sqlite3 (Node's own default is not to wait). The hosted server still uses better-sqlite3, on plain Node, where it never caused this problem.

## 1.2.1 - 2026-12-09

### Changed
- **One-off requests are no longer background for every run.** Memories built from your chats kept things like "asked for a picture book about Pip the fox" as projects, so every later run saw them, and one made that book again when asked for photos of a phone. Such requests now go into a new **Earlier requests** category. A run sees them only when your message refers back to earlier work ("like last time", "the picture book you made", "remember…"), and then only the few closest to what you said, marked as something to read your request by, never to redo. Lasting memories (about you, preferences, projects, goals, instructions, facts) are given to runs as before. Memories saved before this keep their category; you can move one into **Earlier requests** in the Memory panel.

## 1.2.0 - 2026-12-08

### Added
- **Runs look at what they made before they deliver it.** `view_image` can now show a file in the browser sandbox, including any page of a PDF (`page`), rendered in your tab with pdf.js. A run asked for a picture book used to deliver one nobody had looked at, with a star over the hero's face on the cover; now it checks its pages and fixes what is wrong first. The server asks the tab for a picture of the file through a new internal call (`_snapshot`), which no workspace offers to a run as a tool. pdf.js loads only the first time a PDF is shown. A path names exactly one listed file, for previews and for downloads from a reply's links alike: `images/chart.png` is never served by a top-level `chart.png`.
- **Pictures a sandbox run generates or finds are copied into the sandbox** (`images/<name>`), so code there can put them in a PDF. Before, `generate_image` saved them on the server where the sandbox could not reach them, so a picture book was drawn in code shapes instead. A picture too large to send in one call is copied as a JPEG.
- **Notes on making stories and illustrated documents.** A request for a story, a picture book, a PDF, a poster or slides now gives every tier a few notes. Stories: fresh names and premises (not "Pip" and a magic seed every time), show the lesson instead of stating it, write for the reader. Illustrated documents: look at every page before delivering, each picture shows its own page's text, make pictures with the image model rather than code shapes, and save the file once under one name. They come from your own message only, and only when it asks for something to be made.
- **A Linux VM in your browser, for runs that need a real shell.** Next to the Python sandbox, **Environment** now offers **Linux VM (this browser)**: a small Alpine Linux running in a virtual machine (v86, in WebAssembly) inside your tab, with bash, coreutils, grep, sed, awk, find, tar, jq, bc and Python 3. The run's shell, code and file tools run there for real, on files kept in the tab, with no network and nothing of yours reachable. It needs more memory (about 600 MB), so a device that reports under 4 GB sees it but cannot choose it, and the first start downloads about 24 MB and takes around half a minute.
  - Files you attach, the **Files in the sandbox** downloads and the per-chat sandboxes work as they do for the Python sandbox. A tab keeps at most one idle VM.
  - The VM image (`vm/`: a 32-bit Alpine kernel and initramfs, and v86's BIOS) is built in CI and published as a prerelease tagged by a hash of its inputs. The web build downloads it, checks each file against `cloud/web/vm-image.json`, and serves it like Pyodide. A build that cannot download it leaves the option out rather than failing.

### Fixed
- **A run no longer makes files or pictures nobody asked for.** Asked in a new chat to fetch photos of a phone and mark them up, a Linux VM run delivered a `stories.pdf` about "Pip the fox" and an `agents.md` instead. The chats' sandboxes were separate (a new chat starts with an empty VM, checked). The cause was two checks on a worker's answer, "a file was asked for, is there one?" and "a picture was asked for, is there one?", which read the whole run prompt. In a sandbox run that includes the guidance Cascade puts around your message, which named an example file (`stories.pdf`) and mentions pictures. So the run was told a file was missing and made one, filling it from memories of earlier chats. A plain "make leak-check.txt" request also got an AI illustration of its own text. Both checks now read only your own message when the host keeps it apart.
- **Sandbox runs save each file once.** One run saved the same PDF as `stories.pdf` and `childrens_short_stories.pdf`. Sandbox runs are now told to save each file once, under a name that fits it. The guidance no longer gives an example file name, which a run copied as its own.
- **A run no longer acts on your memories by itself.** Asked to find an animal in a photo, a sandbox run also wrote an `agents.md` full of an OpenSpec workflow nobody asked for. Memories went into the request under "What you know about this user", with nothing saying they were background, so a model with files at hand could take one as a task. They are now introduced as background for tailoring the answer: the run is told never to create or change files, run tools or follow instructions because a memory mentions them, and to do only what the request asks.
- **Each chat has its own Python sandbox.** One sandbox served every chat in a browser tab, so a file one chat left (that `agents.md`) was there for the next chat's run, which then edited it. Now each chat gets its own sandbox. A new chat's first run keeps its sandbox under the run itself (never under whichever chat is on screen, which may have changed by then), and hands it to the chat once the chat has an id, so its follow-up messages still find their files. A tab keeps the three most recently used, and never closes one a run is still using: the idle ones go first, and while every sandbox is in use it keeps more until a run ends.
- **Links to sandbox files in a reply download the file.** Asked for a PDF of children's stories, a sandbox run replied with "Download the stories PDF" and "View agents.md" links that opened the website's home page: they named files in the browser sandbox, which a link resolved against the site. Such a link (`stories.pdf`, `./out/report.csv`, `sandbox:…`, `/home/sandbox/…`) is now a download button that saves the file from the chat's sandbox, or says the file is gone when the tab was reloaded since. Where there is no sandbox to ask, it is plain text, never a link to the site. Web links and the site's own file links are unchanged.
  - Sandbox and Linux VM runs are told how files reach you: every file there is listed under the reply with a download button, so a run names the file instead of linking it. For a PDF, Word, Excel or PowerPoint document you asked for, it can also write a `file:` block, which Cascade renders into the real document.
- **Runs change only the files the request calls for.** Runs in the sandbox are told that files already there come from earlier messages in the chat, and to change one only when the request asks. Runs in a folder on your computer are told to change or create only the files the request calls for.

## 1.1.0 - 2026-12-08

### Added
- **A Python sandbox in your browser, for web runs.** Choose **Python sandbox (this browser)** under **Environment** in the message box, and the run gets a terminal of its own: real Python 3 and a small shell (`ls`, `cat`, `grep`, pipes, redirects, `pip install`), running in WebAssembly inside your browser tab. The AI can compute, transform files and check its answers instead of guessing; numpy, pandas, Pillow, matplotlib and scipy load when a script imports them. Nothing runs on the server, and the sandbox reaches nothing of yours: its files live in the tab and go when you close it.
  - Images you attach are put in the sandbox too, so Python can open them.
  - **Files in the sandbox** under the reply lists every file, with a download button, so what the run made (a chart, a cleaned CSV) is yours to keep.
  - Commands run without asking first, since there is nothing of yours they can touch. A command that runs past five minutes is stopped, and the sandbox restarts empty.
  - If a package cannot be downloaded (a network that blocks the package server), the run is told so and uses the standard library instead of retrying.
  - The first use downloads Python into the tab (about 13 MB, then cached). Self-hosters: on by default, `BROWSER_SANDBOX=off` turns it off.

## 1.0.1 - 2026-12-08

### Fixed
- **The macOS app is back in the release.** 1.0.0 shipped for Windows and Linux only: the macOS build stopped at the step that adds the other Mac architecture's image library, because sharp 0.35 no longer lets `require()` read its `package.json`. The step now reads the file from disk, and fails with a clear message if sharp stops listing that package.
- **No five-minute wait on an error that will not clear.** When the provider ran out of credit partway through a run, the section escalated and the run asked whether to retry, skip or stop, then sat "working" for five minutes until the question timed out, and failed with the same error. A retry cannot fix no credit left or a refused key, so when every worker waiting on a decision stopped on one of those, the run no longer asks: it keeps the work done so far, says the error will not clear on its own, and ends at once. A worker that escalated for any other reason is still asked about, even when another worker in the section ran out of credit. Rate limits and missing models are still asked about, since a retry can get past those.

## 1.0.0 - 2026-12-08

Cascade 1.0. Thorough runs now check their own work: they write down the rules a request leaves unstated, plan with a cheap draft and a strong review, give every worker the whole request, and run acceptance tests written before the work. On a vague business brief, these were the only runs, Cascade's or the model's alone, to meet every unstated rule. No high or critical advisories remain in production dependencies. Measured results are in the README, under "How Cascade compares with a model on its own".

### Added
- **Check by running.** A Thorough run that builds files now has its planner write acceptance tests before any worker starts, from your request, its unstated requirements and the plan, into `.cascade/acceptance/` in your workspace. Every worker is told where they are, to make its part pass them, and never to edit them. A last step runs them and fixes the code (never the tests) until they pass, or says which still fail and why; a fix pass runs them again. The final review reads that step's result, the test output itself, instead of judging from summaries alone. On a business-style brief, every earlier run had accepted expenses dated in 2099 while its review approved the work. Skipped for work no test can run (questions, writing, research), for a workspace on another machine, when the planner's call would take more than a tenth of a capped run's work budget, and with `acceptanceChecks: false`.
- **Unstated requirements, before planning.** A Thorough (T1) run now asks once, before it plans, for the rules a careful engineer would follow though the request doesn't state them: input to refuse, who may do what, exact money, data that must not be lost, dates and limits. Up to 10, each one checkable, never adding features or changing what the request names. They go with the request: the plan is made from them, every manager and worker sees them, and the final review checks the work against them. On a business-style brief ("an expense tool... it should behave like proper finance software"), every earlier run, Cascade and the model on its own alike, accepted expenses dated in 2099. One extra planner call per run; skipped when it would take more than a tenth of a capped run's work budget, and off with `impliedRequirements: false`.
- **Built-in checklists for common kinds of work.** Money, approvals and permissions, accounts and sign-in, input people type, dates, stored data and web APIs each have a short list of rules careful engineers apply. The ones whose kind of work the request mentions are shown to the planner as a starting point for its unstated requirements, at no extra cost. When that call is skipped for the budget or fails, they go to the workers as the planner's notes instead.
- **Look closer at an image: `view_image`.** A worker can look at an image the person gave, a picture from find_image, a screenshot, a workspace image file or an image address, or at any part of it enlarged, as many times as it takes. It is shown with the worker's next message. `grid: true` labels quarter lines in fractions of the whole image, so the next region is easy to name, and `enhance: true` smooths noise and stretches contrast to bring out faint or camouflaged detail. Regions are cut no smaller than 128 pixels and sent lossless, because enlarging less than that shows noise, not detail. Each result lists the looks so far, with at most 12 per image, so a worker searches instead of circling. One look at a whole photo can miss what a closer look at the right quarter finds. Workers on an image task are told to look closer, region by region, before concluding, to say where the thing is and how sure they are, and to mark it with annotate_image when that helps.

### Fixed
- **Attached images are saved to the workspace only through the guarded writer.** The copy written to `.cascade/inputs/` used to go straight to disk. It now goes through the same checks a file tool's write does, all made before anything touches the disk: confined to the workspace with symlinks followed, never to a protected path, never over an existing file, and not at all when the workspace's files are on another machine. When a write is refused, the image stays available in memory to `view_image` and `annotate_image`, and the request no longer says code can read the file. Acceptance tests are written through the same helper.
- **Desktop onboarding, from a smoke test of the app.**
  - "Use home directory" did nothing: it read Node's `process` in a page that has no Node, and threw on click in every build. The main process now supplies the home folder, and a test fails if renderer code reads `process` again.
  - When Cascade's settings could not load (a native module that would not load, say), entering a key ended in "That choice did not leave a usable provider configured", blaming the provider. It now says the settings could not be loaded, why, and that the key was not saved.
  - The key screen said keys are "stored securely in the system keychain". They are kept on this computer, readable only by you (`~/.cascade-ai/credentials.json`, shared with the CLI), as Settings already said. The screen now says so.
  - The provider list named models from 2024 and 2025 (GPT-4o, Claude Sonnet 4, Gemini 2.0); it now describes each provider without model names that go out of date.
- **Images you paste or link now reach the work.** Asked to find a camouflaged animal in a pasted photo, a hosted run said it could not find an image:
  - A Simple run's worker and a Moderate run's manager and workers were never given it. A Complex run's planner described it in words once, and only when the planner's own model could see images. Short questions with an image got a one-call answer: one look, no tools.
  - Now each image is kept for the run at `.cascade/inputs/<run>/image-<n>.<ext>` (written to the workspace where possible, so code can read it too), and the request names each one with its size.
  - A Simple run's worker gets the images in its first message, as the model on its own would. A message with an image goes to a worker, not the one-call answer.
  - A worker whose subtask is about an attached image runs on a model that can see it, even when the run's chosen model can't.
  - The planner's first look uses a model that can see even when the planner's own model can't.
  - An image address in your message (`https://…/photo.webp`) is fetched and treated like a pasted image, where the run may use the web.
- **`image_analyze` shows the image to the model.** It returned the whole file as base64 text, which no model sees as a picture and which filled the context.
- **No "asks for a visual" correction on a question about your image.** "Find the animal in this picture" was read as a request to make a picture, and a good answer was sent back for a correction round.

### Security
- **Dependencies with known advisories upgraded.** simple-git 3 → 4 (a critical argument-injection advisory; the git tool now names the environment variables and settings it passes on, which simple-git 4 requires, so git behaves as before), sharp 0.34 → 0.35 (libvips, libheif and librsvg advisories), DOMPurify 3.4 → 3.5 everywhere (a sanitizer bypass, through Mermaid, Monaco and jsPDF), and image-size 1 → 2 under pptxgenjs (denial-of-service parsers; pptxgenjs does not call it in Node). Production advisories went from 21 (2 critical, 7 high) to 14 (0 critical, 3 high: zod, openai and xlsx, which follow).
- **zod 3 → 4 and the OpenAI SDK 4 → 6.** Clears a zod advisory (memory exhaustion validating oversized constrained collections), and the OpenAI SDK's, which came only from its zod range. Config defaults behave as before: nested settings are still filled in when a section is left out (`prefault` in zod 4). Checked live against gpt-6-luna: streamed answers, tool calls, a file written by a worker, and embeddings.
- **Spreadsheets are written by Cascade itself; SheetJS (`xlsx`) is gone.** npm has no fixed release of `xlsx` 0.18.5, so `npm audit` reported it as high on every install. Its advisories are in its reader, which Cascade never ran on untrusted files. The only npm alternative, exceljs, brought two high advisories of its own. Cascade only writes plain sheets of text and numbers, so a small writer (`src/core/documents/xlsx.ts`, built on jszip, already a dependency) now does it. Output is unchanged: CSV is written verbatim as text, chart data goes on its own sheet as numbers, and Excel's sheet-name rules are kept. Checked with openpyxl and LibreOffice. Production advisories now: none high or critical.

### Changed
- **Workers send fewer tokens on every turn.** Input was 97% of a run's tokens, resent on each of a worker's turns. Three changes cut it:
  - **Each worker gets only the tools its subtask needs.** Every tool definition goes with every call; on a business-style build they came to about 4,300 tokens a call (22 tools). A worker now gets the file, search, shell, code and git tools, plus the image, video, document, audio, web or GitHub tools only when its subtask, its files or your request mention them. Connector (MCP) and runtime-made tools are always offered, and a worker that calls a tool it wasn't given gets it. Off with `tools.fitToSubtask: false`.
  - **The subtask is no longer sent twice.** It was in a worker's instructions and again in its first message, on every turn. It is now in the first message only, which also makes every worker's instructions the same, so they can be served from a provider's prompt cache.
  - **OpenAI's prompt cache gets a key per worker.** Calls to OpenAI's own API carry a `prompt_cache_key`, so one worker's turns, which share everything up to the newest message, land where that part is already cached and are billed at the cached rate. Azure, OpenAI-compatible gateways and the ChatGPT plan route don't get the field.
- **A Thorough run's plan is drafted by a cheaper model and checked by the strongest.** With Cascade Auto choosing models, the best-ranked planner reviews and the best-ranked one at least four times cheaper a call drafts. The reviewer reads the task and the draft and replies `APPROVED` when it stands (a one-word answer from the expensive model) or with the corrected plan. A draft that fell back to one section is replaced by the strong model's own plan, and a review that answers neither keeps the draft. On a benchmark run, Auto had planned with a small model and the run missed checks; that plan now gets a strong model's review. Skipped when T1 is pinned, when no candidate is cheap enough, or when the two calls would take more than a tenth of a capped run's work budget; off with `planDraftReview: false`.
- **Cascade Auto stays on a model already in use when it is nearly as good.** A provider serves a repeated prompt prefix from its cache only on the same model, at a fraction of the price. When the best candidate for a subtask is new to the run but a model the run already chose for that tier scores within 3% of it, Auto keeps the one in use and says so in `/why` ("kept X, already in use this run and within 3% of Y, so its prompt cache is reused"). The margin is `routing.cacheAffinity` (default `0.03`; `0` turns it off).
- **Depth: Auto, Quick, Standard, Thorough.** The control that pinned a run's root tier (Auto / T1 / T2 / T3) is now named for what each choice does: Quick is one agent working alone (fastest and cheapest), Standard is a manager splitting the work across workers, Thorough is a planner, managers and workers with review and a fix pass, and Auto lets Cascade decide for each request. The same names are used in the web app's composer, the desktop app (Cockpit and Settings), and the CLI: `/depth`, `/settings depth`, and `--depth` on `cascade run` and `cascade -p` (for that run only). Underneath it is still `routing.forceTier`, so saved settings carry over. The routing choice that picks cheaper models is now called Economy, not Fast, so it isn't mixed up with Quick.
- **Every manager and worker sees your request.** A worker used to get only its slice of the plan and a one-to-three-sentence brief from the planner, so a detail the brief left out (a status code, a field's exact name) never reached the worker writing that code, and parts built separately could each pass their own checks and still not match what you asked for. The request now goes with every section and every worker assignment, marked as context: do only your part, but follow the request on names, formats and behaviour. It is cut to 8,000 characters (start and end kept), and left out where a worker's description already is the request.

## 0.99.15 - 2026-12-07

### Fixed
- **Linux installers and updates are published again.** Since GitHub's `ubuntu-latest` runner moved to Ubuntu 26.04 (rpm 6), the `.rpm` build that electron-builder's bundled fpm drives failed, which stopped the Linux job before `latest-linux.yml` was published: Linux users got no updates from 0.99.10 to 0.99.14. The Linux build now runs on Ubuntu 24.04, where the AppImage, `.deb`, `.rpm` and Arch packages all build.
- **GPT-6 Luna and Sol think while they use tools.** Through Chat Completions these models call tools only with `reasoning_effort: none`, and that is where Cascade sent them, so every Luna worker using tools reasoned not at all. On a SymPy bug (SWE-bench) Luna in Cascade failed 4 runs out of 4 while the same model on its own fixed it every time. First-party OpenAI tool calls for these models now go through the Responses API, at the run's thinking level: the same task passed 3 runs out of 3. Azure and OpenAI-compatible gateways keep their routes.
- **A tool call cut off mid-arguments is said as that.** When a model's reply ended inside a tool call's JSON (an edit too long for one reply), the worker was told "missing required parameter(s): path, old_string, new_string", and GPT-6 Luna sent the same oversized call again. It is now told the arguments were cut off after N characters and to make the call smaller.
- **Cascade no longer does worse than the model on its own.** Run side by side on 13 benchmark tasks (12 Polyglot exercises and a SWE-bench issue), the bare model passed 26/26 and Cascade 23/26, at about twice the cost and 6-8x the time. Three causes, fixed:
  - **One agent's work stays with one agent.** The routing prompt counted implementing, verifying or producing a file as "Complex", so a single module or bug fix went through a planner, managers and several workers. Anything one capable agent can finish in one sitting, tests included, is now "Simple": one worker, the same shape as a model working alone.
  - **A long answer is no longer cut off.** A cloud call was stopped after two minutes in total, then asked again without streaming under the same limit, which lost tasks to GPT-6.2 Sol while it was still writing. The limit is now on silence: a stream that sends nothing for 5 minutes (the new `cloudStallTimeoutMs`) is stopped, a streamed call is capped at 3x that; a stalled stream gets one plain retry, and a stream still answering at the cap is not asked again. Calls made without streaming keep `cloudInferenceTimeoutMs` (2 minutes); a `cloudInferenceTimeoutMs` you changed still caps streamed calls until you set `cloudStallTimeoutMs`.
  - **"Thinking off" uses an effort the model accepts.** GPT-6.2 refuses `reasoning_effort: none`, which failed every small structured call on Sol, the task classifier included. It now gets `low`, and a model seen to refuse `none` is remembered.
- **Costs are no longer half the real price.** OpenRouter lists `openai/gpt-6-luna` and the half-price `openai/gpt-6-luna:batch`, and the batch entry, listed later, overwrote the real price, so `cascade models` showed gpt-6-luna at $0.00005/$0.00025 per 1K (0.5x) and every cost figure was halved. A variant (`:batch`, `:flex`, `:free`, `:online`, `:nitro`, `:beta`, `:extended` or any other `:suffix`) never sets a model's price now, in whichever order the catalog lists them, and prices cached before this fix are dropped and fetched again.
- **An answer is said once, in words for the user.** Every task that went through a manager printed the answer twice: a summary about the workers, then the worker's own answer. "When did the Berlin Wall fall?" answered `The worker returned "1989" for the Direct Task. No supporting context or explanation was provided.` and then `1989`. Now one worker's answer is returned as it is, with no extra model call; several workers' answers are combined into one answer written for the user, with nothing about workers or subtasks. Internal labels ("Direct Task", "Direct Request") are no longer shown to any model, so an empty prompt no longer gets "There is no specific question beyond "Direct Request"".
- **`/undo` no longer deletes files another program wrote.** A checkpoint took back everything that changed in the folder during the run, so with a separate `cascade run` working in the same folder, `/undo` removed that run's files too (c.txt and d.txt both went). A checkpoint now takes back only the files this run wrote, made or removed, as its workers recorded them, still putting a file it changed back as it was. Anything else that changed meanwhile is left as it is, even with `--force`, and listed in the undo result (`foreign`) so the summary can say "left N files another program changed".
- **A short question costs one model call.** "When did the Berlin Wall fall?" took 4 model calls (the complexity classifier, the worker's answer, the worker's self-test, and the manager's summary), 8.5 s and $0.0009, against 1 call, 1.8 s and $0.00001 for the model alone. A single short question with no file, path, project word, action verb or live data in it ("Why is the sky blue?", "Who wrote Middlemarch?") is now answered directly, in one call, like a greeting. Model profiling at start-up no longer asks the worker model once for every model it hasn't profiled (each time in a new folder, and for every model when offline); it asks only about the worker model itself, which is the only one the answer describes.
- **A pinned model that can't be used is said.** With `models set t3 openai:gpt-9-imaginary`, the model returned 404 and the run quietly went on with gpt-6-luna; a pin like `nosuchprov:foo` did the same. Cascade now says so once per run, in `/why` and as a run notice (`run:notice`, or a warning where nothing listens for one): "T3 is pinned to openai:gpt-9-imaginary, which this account can't use (404: model not found); using openai:gpt-6-luna instead."
- **No warning about an Ollama you never set up.** `[router] provider "ollama" is not available…` printed on every run for the Ollama entry Cascade adds by itself. It is now shown only for an Ollama you configured (with an address or a label), or when it is the only provider there is.
- **GPT-6 Luna no longer sends tool calls with no arguments.** It sometimes called a tool with nothing in it (`shell {}`, "missing required parameter(s)"), on 3 of 12 tasks in a benchmark run. Tools sent to OpenAI (Chat Completions and Responses) now use OpenAI's strict mode whenever the tool's schema can be made strict: optional fields become nullable and are listed as required, every object is closed, unsupported keywords are dropped; a schema that can't be converted is sent as before. Every built-in tool converts. A `null` for an optional field is treated as the field being absent before the call is checked or run, so `cwd: null` behaves exactly like no `cwd`. Azure and OpenAI-compatible endpoints are sent the schemas as before.
- **`cascade run` and `-p` report how a run went.** A run that fails (a rejected key, "The task could not be completed…", no answer at all) exits 1 instead of 0. Ctrl+C stops the run, prints "Cancelled." and exits 130. An empty prompt (`run ""`, `run "   "`, `-p ""`) is refused with "Give a prompt." and exit 2 before anything is started; `-p ""` used to open the TUI. Each run ends with its cost on stderr, e.g. `cost $0.0012 · 3 calls`, and waits for Auto-routing's stats to be saved before exiting.
- **`-w` is honoured everywhere.** `cascade -w <dir> run "…"` ran in the current folder. `-w` (before or after the command) now sets the folder for `run`, `models`, `doctor`, `init`, `index`, `link`, `dashboard`, `export`, `mcp`, `telemetry` and `sync`. A folder that isn't there, or a file, is said in those words ("Workspace folder /x does not exist"), not as a project-identity error, a suggestion to run `cascade init`, or a message about an earlier version's sessions.
- **No terminal, no crash.** Without a TTY, `cascade` and `cascade init` crashed with Ink's "Raw mode is not supported" and a React stack trace. They now say in one line what is needed and the alternative: `cascade run "<prompt>"`, or the new `cascade init --yes` (project files and default settings, keys from `ANTHROPIC_API_KEY`, `OPENAI_API_KEY` or `GOOGLE_API_KEY`).
- **A rejected key and an unreachable provider are told apart.** Where a pinned model's provider was "not available or unreachable", the CLI now asks the provider for its model list and says which: "the API key was rejected (401)…" or "could not reach api.openai.com (ECONNREFUSED through proxy http://127.0.0.1:9)". `login`, `/login` and the other Cascade Cloud commands say "Could not reach cascadeai.in: ENOTFOUND (check your network or proxy setting)" instead of "fetch failed". Key errors point to `/settings → Models & keys`, the section's real name, not "Settings > Providers".
- **A read-only workspace is said up front.** A run in a folder Cascade can't write to took minutes and dozens of calls, then answered nothing with exit 0. Before a run (and when the TUI starts) Cascade now checks the folder by making and removing a temporary file; if it can't, it says "The workspace /x is read-only; Cascade can answer questions but can't write files there", tells the workers not to try, and goes on: questions are answered, and a request to write a file is turned down in words (and, headless, exits 1 if nothing was answered).
- **Slash commands in the TUI.** Commands and their output are no longer stored as conversation turns: they are not sent to the model, not saved with the session, and not what `/copy` copies (the model's last answer) or `/replan` re-plans (the last prompt). An unknown command says "Unknown command /foo. Type /help for the list.", with "Did you mean …?" when one is close; it used to be ignored. `/rollback` never did anything (it looked for file snapshots under the session id, which are filed under each run's task id); it now takes back every run of this session from the same checkpoints `/undo` uses, and says so in `/help`. `/export xml` and `cascade export -f xml` wrote Markdown and reported `Format: xml`; unknown formats are now refused with the valid ones.
- **TUI details.** The status bar shows small amounts with the same places as the run's receipt (`$0.0004`, not `$0.000 · saved $0.00`). A stopped run says "⊘ Stopped after …", not "✔ Done", and keeps its partial text without the raw `_(incomplete: Execution error: Run cancelled)_`. The top tier is labelled Administrator, Manager or Worker instead of "Initializing" for the whole run. The `/cost` panel closes with the next command or prompt. `/clear` clears the terminal too, so the old transcript is gone. A launch that sends no prompt no longer saves an empty "Cascade Session".
- **`pdf_create` renders the markdown it is given.** `#`, `##` and `###` headings are bold and larger, `-`/`*` and numbered lists are real bullets with a hanging indent, `**bold**`, `*italic*`, code spans and fences (monospace) and blank-line paragraphs are formatted, where the raw text was printed before (with its `#` and `- `). A first heading that repeats the title is not printed twice. `maxPages` measures the same layout it writes.

### Changed
- **`models set` checks what it is given.** An unknown provider (`models set t2 nosuchprov:foo`) is refused with the list of supported ones. A model id Cascade's catalogue doesn't list is accepted with a warning that it will be checked when a run starts, and a provider with no key configured is pointed out.
- **`cascade update` asks first and never downgrades.** It compares versions as numbers (0.99.14 is older than 0.100.0), so a newer dev build is no longer "updated" down to the npm release; it asks before running `npm install -g` (`--yes` skips the question, and without a terminal it doesn't install unasked); and `--check` only says whether a newer version exists.
- **Themes.** `/theme` lists the former names, so "cascade", the default in older configs, shows up as the same theme as midnight, and `/settings` shows the current theme as midnight rather than a name that isn't in its list.

## 0.99.14 - 2026-12-01

### Added
- **Image generation on the Cascade Cloud leaderboard.** The landing page's leaderboard has an "Image generation" tab beside the LLM tabs: image models ranked best first by their percentile within the Arena text-to-image leaderboard (captured 2026-09-21), with each model's Arena Elo and the source, and a note that these scores rank image models against each other only and can't be compared with the LLM scores. `/api/leaderboard` serves it as a new `imageGeneration` field from the committed benchmark snapshot; the rest of the response is unchanged.
- **A Commands setting, and `shell` and `run_code` run where there is no jail.** With the default `tools.processJail: "auto"`, Cascade refused every `shell` and `run_code` call on Windows, macOS and Linux without working bubblewrap, so a task could write its code and not run its tests. Now Settings → Commands (`tools.commands`; the desktop app's Advanced tab and the CLI's `/settings`) chooses **Sandboxed when available** (default), **Always ask first** or **Never run commands**. Sandboxed: bubblewrap on Linux where it works, unchanged; elsewhere the command runs without a sandbox, with every provider key and configured secret removed from its environment (and the obvious ways to read Cascade's own environment refused), a command the risk check flags as risky still asks first even in auto mode, and one that names a protected or local-only path or `~/.cascade-ai` is refused. That check reads the command's text only, so it is best effort, and a folder with local-only files (`privacy.paths`) still refuses commands where there is no jail. The first time a command runs unsandboxed Cascade says so once (a flag in `~/.cascade-ai`, or the desktop app's settings). Older configs need no change: `auto` is the new default behaviour, `off` still means no jail and no scrubbing, `bwrap` still requires bubblewrap; `commands: "never"` is the old refusal.
- **A Proxy setting, for people behind a company proxy.** An HTTP(S) proxy address, an optional user name and password, and a no-proxy list, in the CLI's `/settings` (Tools & browser), in the desktop app's Settings and as `proxy` in the config. Left empty, Cascade uses `HTTPS_PROXY`, `HTTP_PROXY` and `NO_PROXY` from the environment, so it works whether set in Cascade or outside it. It applies to everything Cascade sends: OpenAI and Azure (the OpenAI client ignored `HTTPS_PROXY`, so OpenAI was reported "not available"), Anthropic, Gemini, OpenAI-compatible endpoints, the embedding and rerank calls, `web_search`, `web_fetch` and plain requests. `localhost` and other loopback addresses (Ollama, LM Studio) never use it. The desktop's main window and built-in browser use it too, answering the proxy's login for that proxy only. A browser window opened for a Cascade Cloud run still goes through Cascade's own checking proxy, which now connects through yours.
- **`web_fetch` reads PDFs.** A paper or report at an address that serves `application/pdf` (or a `.pdf` address whose content is a PDF) now comes back as text, with a `--- page N ---` marker before each page. It works in the SDK, the CLI and Cascade Cloud, goes through the same SSRF guard, size limit and timeout as any page, and the text is capped like a page's. A scanned PDF with no text layer, or a damaged one, is reported as unreadable rather than returned empty. Text is extracted with `unpdf` (MIT licence).

### Changed
- **`pdf_create` can fit a page limit.** A new `maxPages` option (for "a one-page PDF") sets the text smaller, down to 8pt, until the document fits, and the result says the size used, or that even 8pt is over the limit and the content needs shortening. A worker asked for a one-page plan used to rewrite its text several times and then fall back to hand-written reportlab code, which crashed.
- **Cached input is billed at the cached rate.** Agent loops resend the same context every turn and providers serve most of it from their prompt cache at a fraction of the input price (5% for GPT-6.2 Sol and GPT-6.1 Sol, 10% for GPT-6 Astra), but Cascade billed every input token at the full rate, so a run could show $10 against $7 on the OpenAI bill. Providers now report the cached count (OpenAI and Azure `cached_tokens`, Anthropic cache reads, Gemini `cachedContentTokenCount`), cost is `(input - cached) x input rate + cached x cached rate + output x output rate`, and the count flows through the router into `/cost`, the desktop app, the web app and `/v1`. A model with no known cached rate still bills cached tokens at the full input rate. Long-context pricing (over 272K input tokens) applies to the cached rate too. Anthropic input now includes cache reads and writes, which were left out before.
- **Azure and OpenAI are priced separately.** GPT-6, GPT-6.1 and GPT-6.2 deployments on Azure use Azure's own prices (Retail Prices API, read 2026-12-01: Global deployment by default; `region: 'us'` or `'eu'` selects Data Zone, about 10% higher), including cached rates and the long-context band. An Azure model with no Azure price is no longer billed at OpenAI's price: its cost shows as not tracked.
- **`browser_control` explains a PDF.** Opening a PDF now says it is a PDF that the browser shows to the user, whose text can't be read through the page, and to use `web_fetch` on the same address. A `.pdf` address that ended in "Frame has been detached" or a download error gets the same answer instead of the raw error.

### Fixed
- **Sign in with ChatGPT follows OpenAI's Sign in with ChatGPT Terms (effective 4 November 2026).** Cascade now shows a privacy notice before the browser opens (what the sign-in gives Cascade, that it stays on this computer, and a link to the new `PRIVACY.md`), in the CLI and the desktop app. `cascade chatgpt export` and `import` are removed, because the terms forbid transferring sign-in tokens: on a machine with no browser, sign in there through an SSH tunnel (`ssh -L 1455:127.0.0.1:1455 <host>`), as the sign-in now explains; the old commands say so. Cascade Auto's start-up model profiling no longer sends a background request when the worker tier is the ChatGPT plan, since background use needs the user's express consent. `SECURITY.md` notes that problems affecting ChatGPT sign-ins are reported to OpenAI, and the docs no longer call the integration "official".
- **Cascade Auto picks general-purpose models.** With no models pinned, it routed a coding section to `gpt-6.1-sol-healthcare`: newly discovered models joined the automatic candidates whatever they were tuned for. Domain variants (`-healthcare`, `-medical`, `-legal`, `-finance`, `-search-api`) and dated snapshots of a model whose alias is also available no longer compete automatically; a model you pin is still used as pinned.
- **OpenAI image generation works again, and Cascade chooses the image model and quality.** OpenAI retired `dall-e-3` (the only OpenAI image model Cascade knew) and GPT Image refuses the `response_format` parameter and DALL·E's sizes, so every OpenAI `generate_image` call failed. Cascade now calls GPT Image 2.6 and 2.5 (Sunburst and Flare): the model is ranked by its Arena text-to-image score (the 2.6 versions by their 2.5 predecessors' until the board lists them), a low-quality draft goes to the faster Flare, and an image model whose provider has no config is skipped for the next. `generate_image` takes `quality` (low, medium, high, xhigh, max, or auto, the default), sizes are fitted to what GPT Image accepts, and the result says the quality used and what the image cost, worked out from the tokens the call reported.
- **`shell` runs where the workspace is.** A relative `cwd` (such as `"."`) was resolved against the folder the Cascade process ran from, so a worker's tests ran outside the project and could not import it. It now resolves inside the workspace, and a folder that does not exist is reported by name with the workspace's path, instead of "spawn /bin/sh ENOENT".
- **The desktop's own windows follow `HTTP_PROXY` and `HTTPS_PROXY` separately, and `/settings` hides a login saved in the address.** With two different proxies in the environment, the built-in browser sent http through the https proxy; it now uses each for its own scheme (with each one's login), and http goes direct when only `HTTPS_PROXY` is set. If the config file holds `proxy.url` as `http://user:password@host`, `/settings proxy` showed the password; it now shows the bare address and `set ••••` for the password.
- **A run window's plain http pages use `HTTP_PROXY`.** With different `HTTP_PROXY` and `HTTPS_PROXY`, the browser window a Cascade Cloud run opens sent plain http requests through the https proxy; it now picks the proxy by the address's own scheme.
- **The desktop's link to Cascade Cloud goes through your proxy.** When Cascade Cloud can only be reached through the configured proxy, the desktop app stayed disconnected and Cloud runs could not use its browser or workspace, because the connection itself went direct. It now uses the proxy (not for localhost or hosts on your no-proxy list).
- **Proxy changes take effect at once, and stay where they belong.** In the CLI, adding, replacing or clearing the proxy in `/settings` now applies to the running session (it kept the startup proxy until a restart). In the desktop app, a Cloud run in another folder no longer replaces your proxy with that folder's (or clears it). Moving the desktop's proxy to a different host no longer sends the old proxy's password to the new one; the password has to be entered again.
- **Changing the proxy in `/settings` uses the new login.** `/settings proxy http://new-user:new-password@new-proxy` kept the old user name and password (and a new address without a login inherited the old proxy's). The first bytes a site sends through a proxy that answers the tunnel request and sends data in the same packet are no longer lost.
- **More proxy fixes.** `/settings proxy http://user:password@host` no longer leaves the password in the chat (which later requests send to the model, and `/export` saves); it shows as `••••`. A name in your no-proxy list (and a name with a port) is now honoured by the browser window a Cascade Cloud run opens, not just a numeric address. A proxy password that begins or ends with a space is kept as typed.
- **Proxy fixes.** The proxy password is no longer shown by the local dashboard's config view (the password, and one written into the address by hand, show as `***`). A login pasted into the desktop's proxy address keeps its user name when the user name box is left empty. A run window whose lease ends while the connection through your proxy is still being set up no longer sends anything or leaves the connection open. A `*` no-proxy list now means direct in the desktop app's windows, instead of bringing back the operating system's proxy. `runCascade(prompt, { config: { proxy } })` now uses that proxy. A redirect from a proxied address to a host on your no-proxy list, or to localhost, now connects directly instead of through the proxy.
- **The default command blocklist no longer refuses scripts that mention "format".** The `format` entry (the disk command) was matched anywhere in a command, so it refused a Python check script using `str.format`, and any command mentioning a table's "format". It now matches where a command starts, including inside `sh -c '…'`, after `if`/`then`/`do`, after `sudo`, and after a leading redirection. The other built-in entries (`rm -rf`, `sudo rm`, `mkfs`) still match anywhere, so every form of them is blocked, and so does an entry you add.
- **A worker is asked only for the files its plan names.** The file check added every file name the task's wording mentioned to the files the plan declared. "Stores items in todo.json" (a file the app makes when it runs) stalled a finished coding subtask, and a request for the latest Node.js release demanded a file called "Node.js": the worker rewrote its note four times, used 479k tokens and failed the run. File names in the wording now count only when the plan declares none, and product names like Node.js or Vue.js never do.
- **Workers are told when a folder is not a git repository yet**, so they stop running `git status` there and failing; a task that needs one is told to run `git init` first.
- **`web_search` no longer says "search is working" when the web engines refused.** When DuckDuckGo and Marginalia refused or rate-limited the search and only a narrow source (Wikipedia, Stack Overflow) answered with nothing, the tool told the model search was working and to try other words, so it kept searching and every call failed. It now says the general engines did not answer and to read the pages it needs with `web_fetch`.
- **The no-repository hint is firmer.** Workers still ran `git status` in a folder with no repository, and a check chained after it with `&&` never ran. The hint now says not to, why, and to check files with `file_list`/`file_read` (or `ls`/`cat` when only `shell` is available).
- **A run's usage is that run's alone.** When one Cascade served several runs (the CLI keeps one per session), each run's reported tokens and cost included every earlier run's. It now reports the run's own counters.
- **The final answer names only files this run wrote.** A recent modified time was taken as proof, so a file saved just before the run, or changed by another program during it, could be claimed. It now uses what the planned files were before the run and which files the run's workers wrote.
- **GPT-6.2 Sol and Astra really run as workers.** Their tool calls went to Chat Completions, which refuses them ("use /v1/responses"), and Cascade read that refusal as "model not found" and quietly ran the worker on GPT-6 Luna instead, once per call. They now go through the Responses API. A future model the API refuses the same way is routed there on its first refusal, and remembered.
- **A run stopped by its budget no longer says finished work wasn't done.** A worker stopped before writing its summary handed on nothing, so the answer, written from the request alone, said a file the worker had written and checked was never created. The worker now hands on what its tool record shows, and the answer is written from that and from the files the run wrote.
- **The per-task token budget counts cached input at its price.** A worker's tool loop resends its conversation each call, and the provider serves most of it from the prompt cache at a tenth of the price. Counted in full, a cheap loop ran the 200k budget down in a dozen calls. Cached input now counts at the model's cached-to-input price ratio.
- **Small yes/no calls work on reasoning models.** The complexity classifier (40 tokens), the T1/T2 permission evaluators (10 tokens) and the tool-support probe ran out of room while the model was still thinking, so every run fell back to a guess, every request went to the person, and a capable model could be recorded as unable to call tools. They now ask for no thinking and have room to answer.
- **A worker stops rewriting the same file.** From the third write of one file in a subtask the result says to stop and finish; after the fifth, further writes of it are refused. `pdf_create` now reports how many pages it wrote, so a "one page" request needs no extra check.
- **`file_list` no longer needs a path** (it lists the project root), and a `site:` search with a path is cut to its host, which the free search engines understand.
- **GPT-6.2 Sol and GPT-6.2 Astra have prices.** They were missing, so their cost was not tracked. Added with their context window (1.05M), output limit (128K), cached rates and Azure prices, and added to Auto's candidate chains.
- **An Azure deployment Cascade cannot identify no longer gets an invented price.** It was billed at a placeholder $2.50 in / $10 out per 1M tokens; its cost now shows as not tracked.
- **`web_search` and `web_fetch` work behind a proxy.** They connected straight to the address they had looked up, past any proxy, and failed with "fetch failed". With a proxy set, the request now goes through it. The private-address refusal still applies: the name is looked up and refused if any answer is private, loopback or link-local, first on the request and again on each redirect, before anything is sent to the proxy. What the proxy then connects to is up to the proxy, which is trusted to connect where the name points; see the Proxy section of the configuration docs.
- **PDFs display in the desktop run window.** Electron's built-in PDF viewer does not render in an in-memory session, so a PDF opened by a run showed a dark, empty viewer. The run window now uses a persistent session of its own, new for each run. Closing the run clears its storage and cache and deletes its folder on disk once the window is gone, and the app deletes any folder left by a run that crashed when it starts. Everything else is as before: a fresh session per run, the checking proxy, request policing, no preload, sandbox.
- **A PDF opens in the desktop run window.** When a Cascade Cloud run drives the browser on your desktop app and opens a PDF, the window stayed a blank grey page and the run got "Frame has been detached". The run window's request rules refused Electron's own built-in PDF viewer; its address (and only that one) is now allowed. It is local to Electron and sends nothing over the network; every other extension address is still refused.
- **Auto mode stops asking about every change in the desktop app and the local dashboard.** These runs never took a checkpoint, so auto mode couldn't tell an undoable change from a risky one and asked about every file write and command. In auto mode they now record the project before each run, as the CLI does: what the checkpoint can put back goes ahead, and deletes, installs and the other risky kinds still ask.
- **A new file that `.gitignore` leaves out no longer asks in auto mode.** Writing `dist/bundle.js` or a log file asked because the checkpoint doesn't record it. A file that isn't there yet has nothing to lose, so now only overwriting an existing unrecorded file asks.
- **Workers stop deleting each other's files.** The worker prompt said "Always cleanup after code execution", and workers read it as "delete files". One worker removed a file another had just written, that worker wrote it again, and every delete asked the person, which wasted tokens and failed runs. That line is gone (`run_code` already removes its own script). A delete of a file another worker wrote in the same run is now refused without asking, with a note to use `peer_message`. A worker removing a scratch file it made itself in that run no longer asks in auto mode.
- **The workspace and browser-relay consent dialogs are opaque.** They were see-through because the desktop theme lacked the variables they used; the theme now defines them.
- **A worker can no longer remove other files in auto mode by adding them after its own scratch file.** `rm scratch.txt; rm important.txt` went ahead without asking because only the first file was checked. Removing a scratch file without asking now applies only to a single plain delete command, or `file_delete`.
- **Deleting a folder another worker wrote into is refused, and deleting any folder asks in auto mode.** `rm -r scratch` went ahead when the worker had made `scratch`, even if another worker had since written a file inside it.
- **A new desktop or dashboard run no longer marks the previous run's checkpoint as unfinished.** When a second auto-mode run started while the first was still saving its checkpoint, the first lost its "after" state and `/undo` treated it as incomplete. The next run now waits for that save.
- **Auto mode asks before writing a new file through a symlink.** `echo x > linked-dir/new.txt`, where `linked-dir` points outside the project, went ahead without asking, and `/undo` couldn't remove the file.
- **Cached input costs less than uncached input after a live price update.** Live pricing replaced a model's input rate but kept the old cached rate, so a cheaper live price could leave cached input costing more. The cached rate now changes in proportion to the input rate.
- **Without a sandbox, a command can't read the credential file the environment points to.** `cat /tmp/service-account.json` ran when `GOOGLE_APPLICATION_CREDENTIALS` named that file (and likewise the other credential-file variables). The sandbox already hid these files.
- **Without a sandbox, protected paths are found under a home folder with a space in its name.** With a home such as `/Users/Jane Doe`, `cat ~/.aws/credentials` was not refused. A quoted path with a space in it is now checked whole too.
- **The one-time "commands run without a sandbox" notice is shown in the CLI.** It was only added to the tool result the worker sees, and then marked as shown. The CLI's activity view now shows a command's note, and a command stopped before it gave a result no longer uses up the notice.

## 0.99.13 - 2026-11-25

### Added
- **Use your ChatGPT plan in the CLI and the desktop app, through OpenAI's official "Sign in with ChatGPT".** With a paid ChatGPT plan, eligible requests can run on it instead of an API key. Run `cascade chatgpt signin` (or **Continue with ChatGPT** in `/settings`, the setup wizard, or the desktop app's Settings, then Providers): your browser opens, you approve plan usage, and Cascade saves the sign-in. Cascade registers its own client with OpenAI and never reads another tool's login (not Codex's). The sign-in is checked as the flow requires: PKCE, state and nonce, the ID token's signature against OpenAI's published keys, its issuer, audience and expiry, and the granted scopes. It listens on `127.0.0.1` only (port 1455 when free). The models are the ones your account lists, named `chatgpt:<model>`; Auto can use them, and plan calls are shown as $0 while their tokens are still counted.
- **`cascade chatgpt status | accounts | signout | export | import`.** `status` shows the active account, whether plan usage is on and when the token expires; `accounts` lists and switches between several accounts (two registrations never share tokens, even with the same email); `signout` revokes the session with OpenAI and clears the tokens here (and says so when it could not confirm the revocation). For a machine with no browser, sign in elsewhere, then `cascade chatgpt export --stdout | ssh host 'cascade chatgpt import -'`: the file holds credentials, so use a secure channel; the importing machine keeps its own host ID and renews the sign-in from then on.
- **"Using ChatGPT plan" in the CLI status bar and the desktop composer, with Manage usage.** The first sign-in shows "You're using your ChatGPT plan" once. When you reach a usage limit, Cascade says so and points to chatgpt.com/settings/usage (the desktop app has **Manage usage** as the main button), and does not retry in a loop or switch billing path by itself.
- **The sign-in is kept in `~/.cascade-ai/chatgpt-accounts.json`** (mode 0600, written atomically), with a per-machine host ID in `chatgpt-host.json`. The CLI and the desktop app can run at once: the access token is renewed before it expires by one process at a time (a lock file), so the rotating refresh token is never spent twice, and a network error or a 5xx never erases a sign-in. The desktop app signs in from its main process and the window never receives a token.

### Fixed
- **A ChatGPT plan limit never moves your run to a paid provider.** A usage-limit or not-eligible error now stops the request with its own message, even when another provider is configured and even for a pinned ChatGPT model; the desktop usage-limit notice appears every time.
- **The desktop model lists follow the ChatGPT account.** Signing in, out or switching accounts refreshes the model picker and Settings, so the new account's models appear and the old one's go.
- **The desktop setup can finish with only a ChatGPT plan.** The provider step offers "ChatGPT plan" with Continue with ChatGPT, and a successful sign-in counts as the usable provider.
- **Token budgets count a ChatGPT (and Responses-only OpenAI) tool result in full.** The preflight used the Chat Completions rules and read a tool result array as empty, so `budget.maxTokensPerRun` could be passed with far more input than the cap.
- **A ChatGPT registration OpenAI no longer recognises (`invalid_client`) is recoverable.** The account is marked as needing a new registration, and `cascade chatgpt signin` (or the desktop button) registers afresh under the same host ID instead of saying you are already signed in.

### Changed
- **Docs and README:** providers and keys, the CLI reference, the desktop app and the FAQ describe the ChatGPT plan option: paid plans (Plus has a five-hour limit shared with your other apps), CLI and desktop only. The FAQ answer on subscriptions now says ChatGPT: yes there, Claude and Copilot: no.

## 0.99.12 - 2026-11-25

### Added
- **`cascade workspace serve` lets the CLI serve a folder to a Cascade Cloud run, as the desktop app does.** Run `cascade workspace serve` (or `cascade workspace serve ~/code/app`) in a terminal where you have run `cascade login` and `cascade relay pair`. It prints "Serving <label> to Cascade Cloud — Ctrl+C to stop" and stays connected, with the same device and key the browser relay uses: nothing new is registered. When a run asks for the folder the terminal shows which chat is asking and what you can give it: 1 read only, 2 read and edit, 3 everything. Enter is a no, and so is no answer within the offer's time (never more than ten minutes). You then choose what the run sees the folder called, "Workspace on <your computer>" or the folder's own name; the path is never sent. Risky calls (deleting, installing, sending things off the machine, rewriting git history) ask again in the terminal: `y` allows one, `a` allows the rest of that run, and anything else, or two minutes with no answer, refuses it. While a run works, one dim line per call shows the tool and a relative path or the command, with your configured keys masked and never file contents or the code of `run_code`. Ctrl+C ends the run's access at once. When a run ends having changed files, the terminal offers to undo them from the checkpoint taken before its first change, or tells you to run `cascade` in that folder and type `/undo`. The same rules as the desktop app apply: a whole drive, your home folder and a folder that holds it are refused, `.cascadeignore` and `privacy.paths` are respected, your configured keys are scrubbed from commands, an undo or a previous run still finishing blocks a new run from opening the folder, and a service that was stopped can no longer open or end a newer one's run. Options: `--tools <read|edit|all>` and `--label <device|folder>` set the default answers, and `--yes-read-only` answers "read only" for a run that asks, without a question. It never answers for anything more, and a risky call is always asked about.
- **`cascade workspace status`** says whether this machine is paired, which server it would serve, and whether the server still lists it as one of your devices.
- **The docs at cascadeai.in/docs are now a full documentation site, with a page for each topic.** There are 37 pages in seven sections: getting started (what Cascade is, the web quick start, the desktop app, the CLI, the SDK, the OpenAI-compatible `/v1` API), using Cascade (providers and keys, how tiers route and what "Why?" shows, thinking levels, web search, attachments, file generation, images, memories, skills, connectors and MCP OAuth, spend and budget, chats and branches), your computer (Workspaces, the browser relay, checkpoints and `/undo`, privacy paths, the process jail), a CLI reference (every command and slash command, the `/settings` panel, keyboard shortcuts, auto mode and approvals), the config file, `.cascadeignore` and environment variables, self-hosting with Docker and every server variable, and help (FAQ, troubleshooting, privacy and security, a link to this changelog). It was one short page with ten sections. Each page was written from the code, not from the design notes in `docs/`, which stay internal.
- **Reading the docs is easier.** A sidebar groups the pages and becomes a menu on a phone, each page has an "On this page" outline on wide screens and links to the previous and next page, Ctrl+K (Cmd+K on a Mac) searches titles, headings and text, and code blocks have a copy button. Light and dark follow the app, with a button to switch. The docs home has a small 3D mark that follows the landing page's, drawn about 30 times a second and only while it is on screen. With reduced motion on, or without WebGL, a still mark is shown instead.
- **A Thinking button in the message box, and Settings → Environments on the web.** The thinking level (Auto, Off, Low, Medium, High) was inside the routing menu at the bottom right, where it was hard to find. It now has its own brain button beside Tools and Environment, which names the level when it is not Auto and opens a small menu of the five levels with a line each. The Mode menu keeps routing, tier and Fast answer, and the old thinking chip is gone, since the button says it. Settings has a new Environments section listing every device you paired (the desktop app, the CLI and the Chrome extension) with its kind, whether it is online now, and what it can do: a workspace (the desktop app, and the CLI where the server lets it serve one) and a browser. Each can be renamed or removed, and with none paired it explains how to connect each kind and links the Workspaces and Browser relay docs. It also says so when the server has the relays off. A server that lists a CLI as workspace-capable shows it that way with no further change to the page.

### Changed
- **The server now lets a CLI device serve a workspace.** The workspace relay admitted only desktop devices; it now admits CLI devices too, and still refuses a browser extension. A CLI machine that is serving shows in the web app's Environment menu like a desktop does. The message for a computer that is not serving now also mentions `cascade workspace serve`, and a chosen computer that cannot serve a workspace reads "not one of your devices that can serve a workspace". The docs (Workspaces, CLI reference, Troubleshooting) and the README describe the CLI command.
- **The Environment button is always there when you are signed in.** It used to appear only when the server had workspaces on, so with them off the feature looked missing. Now the button is always shown. With workspaces off, its menu keeps "Cloud (no files)" chosen, offers nothing else, says the server doesn't have workspaces turned on so runs work in the Cloud only, and tells anyone hosting their own server to set `WORKSPACE_RELAY` and `BROWSER_RELAY`, with a link to the docs. With workspaces on it works as before.
- **Settings → Browser no longer lists your devices.** The list moved to Settings → Environments, with rename and remove, and the Browser section points there. It keeps the choice of where runs get a browser and what leaves your device during a run.
- **Server: devices can be renamed, and the workspace devices list says more.** A new `PATCH /api/browser-relay/devices/:id` renames one of your own devices (a plain name of up to 80 characters; someone else's id is "not found"). A server with workspaces on and the browser relay off also gets `PATCH` and `DELETE` on `/api/workspace-relay/devices/:id`, for devices that can serve a folder. `GET /api/workspace-relay/devices` now includes each device's `kind`, `createdAt` and `lastSeenAt`, never a key or a path. Removing a device through the browser relay now also ends a workspace it is serving.
- **`/docs` is served by the web app, not by the server.** `/docs` and `/docs/<topic>` (for example `/docs/workspaces`) open straight from a link or a reload, a visitor who is signed out can read them, and Back and Forward move between pages. The docs are their own chunk, so the chat app does not download them. The old links `/docs#privacy`, `/docs#keys` and the other section links still work: they open the matching page.

### Fixed
- **The first message in a new tab no longer lags the browser with On-device assist on.** The page started loading the on-device model onto the GPU at its first idle moment, and the first message waited for the whole load because a load that had only started counted as ready. The model now loads only after your first reply has finished, in idle time; a message never waits for it (it is used only once it is fully loaded), and a small note above the message box shows its progress.

## 0.99.11 - 2026-11-24

### Added
- **Choose where a Cascade Cloud chat works, from the message box.** When the server has workspaces on, a new Environment button next to the tools lists "Cloud (no files)", which is the default, and each of your desktop computers with a dot for whether it is serving now. A computer that is not serving is shown but cannot be picked, with a note to open the Cascade desktop app on it and turn workspace serving on. The list is read again each time you open it, the choice is remembered per chat, and with no paired computer the menu says how to pair one. Fast answer is turned off while a computer is chosen, because it uses no tools. Runs started this way carry your choice to the server, and any refusal (the computer is offline, or you said no there) shows as the error it is.
- **A run in your folder shows where it works and what it changed.** The chat shows "Waiting for <computer> to allow this run…" while your computer asks you, then a chip "Working in <folder name> on <computer>" (never a path), a notice "Waiting for your approval on <computer> (<tool>)" while a step waits for you there, and the chip reads ended when the run is over. A "Files changed in your workspace" list shows each file the run wrote, edited or deleted, with a red and green diff for an edit, the new content for a write, and "deleted" for a delete, and notes any file that changed on your computer since the run read it. To feed it, the server now sends two small events for workspace runs: the path and change of each file-changing call, and when a call is answered. Command output and file contents it read are never sent, and nothing is logged.

## 0.99.10 - 2026-11-24

### Added
- **The desktop app can now let a Cascade Cloud run work in a folder on this computer.** Turn it on in Settings → Workspaces (it uses the same pairing as Cloud runs, and is off by default). When a run asks, the app asks you which folder it may use and which tools it may have: read only, read and edit files, or everything, or any mix. Risky actions ask again before they run. A checkpoint is taken before the run's first change, so you can undo the run's changes afterwards. A "Serving a Cloud run" banner with a Stop button is always visible while a run is working, and Stop ends its access at once. The folder's location never leaves your computer: the run is told only a name.

## 0.99.9 - 2026-11-24

### Added
- **Cascade Cloud can serve a run's coding tools from a folder on your own computer.** A run started with one of your desktop devices now runs its shell, file, search and git tools in the folder you chose in the Cascade desktop app, on your machine. The run itself still happens on the server; only the tool calls cross, and each is checked and, if risky, asked about on your computer first. Nothing is hosted by Cascade, and the server logs none of the files, paths or command output. This is the server side: the desktop switch and the web picker come next. It is off unless the server sets `WORKSPACE_RELAY`.
- **The machine tells the run when files it read have changed.** Your computer keeps, for each worker, the files that worker read in the folder, and tells it before its next step if any changed since (by the run, by you, or by anything else), so it reads them again instead of relying on an old copy. Only paths inside the folder are named, never contents, and never a file you marked local-only.

## 0.99.8 - 2026-11-24

### Fixed
- **Local models whose chat template can't render tools no longer fail the run.** gpt-oss on some local servers failed with a 500 ("Function is not a bool value") as soon as it was given tools, because the model's chat template can't render array parameters there. Cascade now switches such a model to the text tool format and retries the step, and remembers that for Ollama and OpenAI-compatible servers.

## 0.99.7 - 2026-11-24

### Added
- **The desktop Code view opens images, PDFs, audio and video.** Pictures (PNG, JPG, GIF, WebP, SVG, BMP, ICO, AVIF) are shown to fit the pane, with their pixel size and file size underneath. PDFs open in the built-in PDF viewer. Audio and video files get a normal player. Any other binary file, such as a Word document, spreadsheet or zip, now shows "Open in default app" and "Show in folder" buttons instead of garbled text. Previews are read-only, so they never show as unsaved and Ctrl+S ignores them. Very large files (over 50 MB, or 100 MB for video) are not previewed. "Open in default app" and "Show in folder" work only for files inside the open workspace, and a program or script is never opened from there (opening it would run it); it is only shown in its folder.

## 0.99.6 - 2026-11-24

### Fixed
- **The desktop app's Comms panel shows workers' messages.** Messages workers
  send each other (and the dotted lines between them in the graph) never
  reached the window, because the local server sent them to an unnamed
  session. They now go to the run's own session.

## 0.99.5 - 2026-11-24

### Added
- **A thinking setting for each run, in the web and desktop apps.** Choose
  Auto, Off, Low, Medium or High in the composer: the web app's mode menu, or
  the desktop chat's Thinking list. It applies to every model call of the run
  and is kept for your next visit. The web app shows a chip while it isn't Auto.
  Each provider gets it in the form its models take:
  - Claude: adaptive thinking and effort on current models, a token budget on
    older ones. Models that can't turn thinking off (Fable, Mythos, Opus 5.5)
    think as little as they can for "Off".
  - OpenAI: reasoning effort, for reasoning models.
  - Gemini: a thinking level on Gemini 3, a budget on 2.5.
  - Azure deployments are never sent it (they reject it), so with only Azure set
    up the setting is shown as unavailable. Ollama and OpenAI-compatible
    endpoints don't get it either.

  SDK and CLI: `thinking` in config (`"auto"`, `"off"`, `"low"`, `"medium"`,
  `"high"`).

### Fixed
- **Requests to current Claude models no longer carry settings they reject.**
  Opus 4.7 and later, Sonnet 5 and later and Haiku 5.5 reject a temperature,
  and Opus 4.7 and 4.8 reject a thinking token budget. Cascade sent both.
  These requests now send only what each model accepts.
- **Azure deployments are no longer sent `reasoning_effort`.** A GPT-6 Luna or
  Sol deployment was sent the `none` that OpenAI's own API needs for tool calls.

## 0.99.4 - 2026-11-24

### Fixed
- **The model leaderboard no longer loses models.** The shared learning pool
  (`model-perf.json`) behind Auto routing and the leaderboard was being
  overwritten instead of added to. Each run saved its whole picture of the pool,
  and three things made that picture wrong:
  - the run saved before its non-blocking load had finished;
  - the load had failed;
  - other runs had saved since it loaded.

  In each case everything else in the pool was replaced by the models that run
  used. Now a save adds only what its own run recorded: the file is re-read
  under a lock, the run's increments are added to it, and the sum is written
  whole. Runs on the same pool take turns: the cloud server's concurrent runs,
  and the CLI and desktop app on one machine. A pool that can't be read is
  never written over; the run's increments wait for the next save. A file
  that isn't a pool is kept beside it as `model-perf.json.corrupt-<time>`,
  not replaced. Models lost before this fix aren't recovered; the pool refills
  as models are used.

## 0.99.3 - 2026-11-24

### Fixed
- **A "Syntax error in text" graphic no longer appears at the bottom of the
  desktop app.** When a Mermaid diagram in a reply didn't parse, which happens on
  nearly every chunk while a diagram is still streaming in, Mermaid drew its own
  error graphic into a hidden scratch element and left it on the page, below
  the chat. Diagrams are now checked before they are drawn, Mermaid's error
  graphic is turned off, and anything a failed render leaves behind is removed.
  The reply still shows the diagram's source until the diagram is complete. The
  web app gets the same protection.

## 0.99.2 - 2026-11-24

### Added
- **Groundwork: your own machine as a coding environment for cloud runs.**
  A run in the hosted web app will be able to work in a folder on your own
  computer, through the desktop app: the run's model calls stay on the server,
  and its tool calls (shell, files, git) run on your machine. This release adds
  the core only; nothing is switched on yet. The server and desktop pieces come
  next (see `docs/design/workspace-env.md`).
  - Nothing runs without a yes on your machine, where you choose the folder and
    the tools the run may use. A call for any other tool is refused there,
    whatever the server sends.
  - Risky calls are asked about on your machine (deleting, sending things off it,
    rewriting git history, installing software, changing files outside the
    folder). The folder is checkpointed before the run's first change, so you can
    undo everything it did. If no checkpoint can be taken, every change is asked
    about.
  - Files your `privacy.paths` rules mark local-only are never read for the run,
    since its models are cloud models.
  - The folder's path never leaves your machine; the run sees only a label you
    choose. Stop on your machine ends the run's access at once.
  - Workspace approvals are signed under their own domains, so a browser
    approval can never be used as a workspace one, nor the reverse.

## 0.99.1 - 2026-11-24

### Fixed
- **A worker is told when a file it read has changed.** A worker that read
  a file kept working from that copy after another worker, a command, or an
  edit outside Cascade changed it. Now, before its next model call, it is
  given the list of files it read that have changed or been deleted since,
  and told to read them again. Its own edits don't count. A file under a
  `privacy.paths` local-only rule is named only to a worker on a private
  model. Only paths are given, never contents.
- **A read of named files is reused until one of them changes.** Any change
  in the project used to clear every stored answer. Now `cat`, `head`,
  `tail`, `wc`, `file`, `cmp`, `diff` and `Get-Content` (and `type` on
  Windows) on files named outright keep their answer until one of those
  files changes, however long ago the command ran and whatever else has run
  since. A file edited outside Cascade counts as a change too. This applies
  to a single command with plain file names inside the project and
  display-only options: no globs, quoting, symbolic links, or options that
  read other files. Folder
  listings, searches and `stat` keep the stricter rule.
- **Facts are checked against the machine.** "Not a git repository" and
  "command not available" are dropped once they stop being true, even when
  no worker ran anything to show it: for example, you ran `git init` or
  installed the tool. Workers that were told the fact are told it no longer
  holds. A fact kept by an earlier run is checked as the next run starts.
- **The planners are told what workers found.** T1's plan and T2's subtasks
  now take facts about this machine into account, so the plan and the
  workers' briefs don't ask for what can't be done here. The facts are
  filtered by the privacy rules first.

## 0.99.0 - 2026-11-20

### Added
- **Workers share what they find, and the project remembers it.** Workers
  running side by side used to each find the same things out: one ran
  `git status` in a folder with no repository, and the next did the same
  and paid to learn it again. Now one board covers the whole run, every
  section's workers alike:
  - **Facts about your machine** are read from commands that ran here and
    failed: a folder that is not a git repository, a command your shell
    doesn't have (as bash, cmd and PowerShell say it). A file or log that
    only mentions such an error is not taken as one. Each worker is told
    the ones it hasn't seen yet, before its next model call.
  - **A command that only reads, run again** in the same folder (`ls`,
    `rg -n todo`, `cat a | wc -l`; every part of a compound command is
    checked) gets the earlier answer instead of running and being reasoned
    about twice. Anything else that runs clears these, including git
    config and git fetch, and while it's running no earlier answer is
    given. Commands whose answer moves by itself, like `date` or `ps`, are
    never reused, wherever they sit in a command. A change made by another
    run in the same project, in this window or another, counts too, and so
    does a file saved in the desktop app's editor. An answer is reused for a
    minute at most, since an edit made in another editor or a terminal
    can't be seen. git commands are never reused: your repository's
    configuration can make any of them run a program (a hook, a diff
    helper, a signature check).
  - **It grows with you.** The facts are kept in the project's knowledge,
    so the next run starts out knowing them, with folder names spelt as
    they are (`Docs` and `docs` are two folders). One that stops being true
    (git works in that folder now, a command starts working) is taken back
    out.
  - Only short facts in Cascade's own words are kept, never what a tool
    printed, and none while `knowledge.factsExtraction` is off (changing
    it mid-run counts from then on). A subtask under your local-only
    `privacy.paths` neither adds to the board nor reads from it, though
    what it changes still clears the stored answers. What an earlier run
    kept is shown only if it may go to any model (the same check as the
    plan's project knowledge), and a folder that is local-only is never
    named on the board. What git says after a
    `cd`, or with `git -C` or `--git-dir`, isn't taken as being about the
    folder the command started in.
## 0.98.2 - 2026-11-23

### Fixed
- **The web app's run mark no longer looks frozen while a run works.** The
  Cascade mark beside a run's status lights the tiers working right now. A
  lit arc only breathed between 75% and full brightness, so with one tier
  busy for minutes the mark looked stuck. With reduced motion on (the
  system setting, which Windows sets when animation effects are off, or
  Settings → Reduce motion), it didn't move at all. Now a lit arc pulses
  clearly, several lit arcs light in tier order from the top, and with
  reduced motion the pulse stays and only the small movement goes.
## 0.98.1 - 2026-11-23

### Fixed
- **`cascade index` works with a Gemini key, and never sends a bare Ollama
  entry to OpenAI.** Only OpenAI, OpenAI-compatible and Ollama providers could
  embed, so with Gemini configured the index picked the Ollama entry Cascade
  adds by default. That entry has no address, and the OpenAI library then
  fell back to api.openai.com with a placeholder key, failing with
  "401 Incorrect API key provided: sk-none". Now:
  - A Gemini key embeds through Gemini (`gemini-embedding-001`), and reranks
    with a small Gemini model.
  - Ollama is reached at its address, `http://localhost:11434` by default.
  - The order is OpenAI, an OpenAI-compatible endpoint, an Ollama you set an
    address for, Gemini, then the default Ollama entry. Code search in runs
    uses the same order.
  - `cascade index` says which provider and model it embeds with, and a
    failure is one line (a refused key is said plainly, without repeating
    it) instead of a stack trace. In a run, the code index is skipped with
    the same line.
## 0.98.0 - 2026-11-20

### Added
- **Charts and images in the CLI.** A reply's charts and pictures used to
  show up in the terminal as their raw text: a `chart:bar` block as CSV, an
  image as `![...](generated\...png)`. Now:
  - **Charts** are drawn with characters every terminal has. Bars are scaled
    to the widest value with each value written out. Line, area and scatter
    charts are drawn in braille dots, with the range and the first and last
    labels on the axes. A pie is one bar split by share, with a legend of
    percentages. Several series get a colour each and a legend. A chart
    that doesn't parse is shown as written. Labels in Chinese, Japanese or
    Korean are measured by the columns they take, so values stay in view.
    An area chart is shaded to zero from either side, and a line chart
    names both its first and last label. A chart written out as an example
    inside an ordinary code block stays as written, and a legend of long
    series names wraps instead of running off the edge. Charts keep to
    narrow terminals and split panes (below 24 columns the block is shown
    as written), and small values like 0.004 keep their digits. This works in the
    alt-screen view too.
  - **Images** on your machine, inside the project or Cascade's own folders,
    are drawn as a small colour thumbnail made of half blocks, with an
    "open full size" link. This includes the browser's screenshots
    (`@screenshots/...`). Image syntax written inside inline code or a
    code block (``` or ~~~) is an example and stays as text. Terminals with clickable links open the image in
    your viewer. A web address is never fetched: it stays a link.

## 0.97.4 - 2026-11-20

### Fixed
- **The CLI says when the cost shown leaves calls out.** When a run moved
  on to a model Cascade has no price for, its calls were counted in tokens
  but added $0, so the cost stopped rising while the tokens kept climbing,
  with nothing to say why. Now:
  - The status bar shows the cost as a floor: `$8.51+`, and on a wide
    terminal how many calls it leaves out ("42 calls not priced").
  - `/cost` names each model it couldn't price and how many calls each made.
  - The first call to such a model puts a notice in the chat, which also
    says when a cost budget can't see that spend (the token cap still
    applies).
## 0.97.3 - 2026-11-20

### Fixed
- **On your own browser, the agent no longer loses track of a frame from
  another site.** When a page added a frame from another site, the agent
  sometimes kept seeing it with no address at all, for good. The relay
  forwards the browser's events as they arrive, but reads and filters its
  answers to the agent's own requests first. So a frame's snapshot, taken
  before it loaded, could reach the agent after the news that it had loaded,
  and the agent kept the older, empty one. Everything the browser says now
  reaches the agent in the order the browser said it. This was also the
  intermittent failure in the relay's browser tests.
## 0.97.2 - 2026-11-20

### Fixed
- **Gemini no longer refuses every request because of one tool.** Gemini
  needs every list parameter to say what kind of items it holds, and turns
  down the whole request, with every tool on it, when one doesn't
  ("properties[paths].items: missing field"). A tool written by the agent
  or added from an MCP server could leave that out, and Cascade passed it
  along as it was. Such a list now holds text unless it says otherwise,
  however deep it sits in the tool's parameters.

## 0.96.3 - 2026-11-20

### Fixed
- **The CLI no longer fills the screen with "Encountered two children with
  the same key" warnings.** Gemini gives its tool calls no id, so Cascade used
  the tool's name, and every `shell` call shared one. The activity list
  warned about the repeat on each redraw.
  - Gemini calls now get a unique id, made of letters, digits and `_` so a
    run can still fail over to Anthropic. Each result goes back to Gemini
    under the name of the call it answers, and sessions saved before this
    still work.
  - The activity list no longer relies on ids being unique.
  - The CLI loads React's production build, so React's development warnings
    are never printed over the screen. This is set only while loading and
    cleared straight after, so commands Cascade runs for you never inherit
    it. A `NODE_ENV` you set yourself is left as it is.
## 0.96.2 - 2026-11-20

### Fixed
- **A run that needed a second pass reads as one.** When the review sends a
  fix pass, the run's tree no longer shows what looks like the same section
  twice, a tick on a section that didn't fully work, or a step left "running":
  - Sections of a fix pass are named as fixes ("Fix 1 · Story Generation and
    PDF Export").
  - A section where some subtasks failed shows "✔ partly" in the warning
    colour, not the plain tick of a full success. Its work is still used.
  - A subtask that couldn't start because the one it needed failed now ends
    as ⤫ (not attempted). It used to stay ◐ with its clock running after its
    section had ended.
- **A fix pass builds on what the first pass left.** It is told which of the
  files the plan named are already in the workspace, by name and size (never
  their contents), and plans to check, fix or finish them where they are.
  Before, a story written in a pass that failed part-way was planned and
  written again from scratch, and paid for twice.

## 0.96.0 - 2026-11-20

### Added
- **Skills written with AI (Cascade Cloud).** Your own model helps with
  three things in the Skills panel:
  - **Write it with AI.** In New skill, say what it is for in a sentence or
    two. The name, description and instructions are filled in for you to edit
    before Create. Press Rewrite to try again.
  - **Improve with AI.** On a skill you have, say what should change. The
    proposed instructions are shown beside the current ones, and nothing
    changes until you choose "Use this" and save.
  - **Suggest from my chats.** Pick chats (your 40 most recent are chosen at
    the start) and see the cost first. Your model suggests skills for tasks you
    come back to. Each says why, and which chats it came from. Only your own
    words are read, not the replies, and a suggestion must come from at least
    two of the chats it was shown. Add one to edit it before it is saved, or
    dismiss it.
  - Every call can be stopped, runs on your own providers, and shows in your
    spend report. A rejected key or a failed call is reported as such.

## 0.95.0 - 2026-11-20

### Changed
- **A paused section now asks for your decision on one clear card**, in Cascade
  Cloud and the desktop app.
  - **Where it stopped, on the cascade:** a path of Plan › Section 2 of 4 ›
    Review in the tier colours, the section's title marked Paused, and its
    goal in two lines that open in full.
  - **The time left drains along the top**, with "auto-fails in 1:17" beside
    it, instead of a sentence at the bottom.
  - **What failed and what it has, at a glance:** failed checks as chips
    (✕ completeness, ✕ compliance), and the draft in one line with its size
    and a View link, instead of long blocks of text.
  - **Three ways on, as cards side by side:** Guide (redo with your notes),
    Retry (redo the same way) and Skip (keep the draft and move on). Each says
    what it does to the draft. Nothing is sent until you choose and confirm.
    The notes box appears only for Guide, focused and ready to type.
  - **Keyboard:** G, R and S choose, and Enter confirms (Ctrl/⌘+Enter in the
    notes). The keys never fire while you type.
- Each paused section now carries where it sits in the plan ("Section 2 of
  4"), so the path is the run's own, not a guess.

## 0.94.1 - 2026-11-20

### Fixed
- **A session that dies without warning now leaves a clue.** Some endings run
  no handler at all, such as running out of memory or a crash in native code.
  The next start could only say "stopped without warning", which also blamed
  another program or a closed window.
  - **What Node says.** If Node itself stops Cascade, for example "JavaScript
    heap out of memory", it now writes a report beside the exit record. The
    next start says so, and `/logs exit` shows the error and its stack.
    Only those two are kept: the report's environment variables (your API
    keys among them), command line and network details are never read, and
    the file is deleted.
  - **Where it was.** While Cascade waits for your answer on an approval, and
    after you answer, the exit record notes the tool's name and your answer
    (y, a or n). Never the command or anything you typed. If the session
    dies there, the next start says so.

## 0.94.0 - 2026-11-20

### Added
- **Build memories from your chats (Cascade Cloud).** In the Memory panel,
  **Build from my chats** reads the chats you choose and suggests what is worth
  remembering about you.
  - **You choose and you see the cost first.** Your chats are listed by title,
    and ones too short to learn from can't be chosen. Before you start, it
    says how many chats it will read, with which model, and about what it will
    cost. It runs on your own providers, and its cost shows in your spend
    report.
  - **You can stop it.** Progress shows as it reads. Stopping keeps what it
    found so far for you to review.
  - **Nothing is saved until you review it.** Each suggestion shows your own
    words from the chat. One the model can't back with a quote of yours is
    dropped before you see it. You can keep, edit, re-categorize or drop each
    one.
  - **It knows what you already have.** A suggestion matching a memory you
    keep is marked "Already kept"; keeping it only records another place you
    said it. One that says it differently is offered as an update, and the old
    wording is kept in that memory's history.

### Changed
- **The Memory panel is grouped by category:** About you, Preferences,
  Projects & work, Goals, Instructions, and Facts. A memory saved earlier
  under a label of your own keeps it and is shown under "Other".
  - A memory built from your chats shows how many chats it came from. It opens
    to show your words and any earlier wordings.
  - Memories true for now, such as a current project, are marked "for now",
    and Cascade prefers what you say in the moment over them.

## 0.93.1 - 2026-11-20

### Fixed
- **On Windows, the CLI could close the moment you approved an agent-written
  tool.** There was no error, and the next start said "stopped without warning".
  These tools ran in the `isolated-vm` sandbox, a native addon, and a crash in
  native code ends the whole process before Cascade can save anything. On
  Windows the default sandbox is now the WebAssembly one that ships with
  Cascade. It confines the code the same way, only slower. Setting the sandbox
  to `isolate` still uses `isolated-vm` there.
- **A crash inside a native sandbox now says so.** Just before an agent-written
  tool runs in `isolated-vm`, Cascade notes which tool it is in its exit record.
  If the process dies there, the next start names the tool and the sandbox,
  instead of blaming another program or a closed window. It records only the
  tool's name.

## 0.93.0 - 2026-11-20

### Added
- **A live model leaderboard on the landing page.** It shows how each model
  has actually done on each kind of task (coding, analysis, writing, data,
  mixed) across every run Cascade has routed. These are the numbers routing
  itself learns from, not a published benchmark.
  - **Ranked by what is known at least.** Each model's score is the range its
    success rate is 90% likely to be in, and models are ranked by the low end
    of it. A model with a few lucky runs doesn't outrank one proven over
    hundreds. Confidence is shown, and a model needs 5 runs to be ranked.
  - **Runs, success rate, cost per run** and the **change over the last
    week** beside each, with the **published benchmark** for the same kind of
    task in a column of its own, for comparison.
  - **Nothing is forgotten.** The scores are all-time. A model Cascade stops
    choosing stays on the board, marked *inactive* after 30 days without a
    run. The server keeps a snapshot a day beside the learning pool
    (`leaderboard-history.json` on the data volume) for the trends and for
    telling when a model's runs stopped.
  - **Counts only.** It is built from the shared learning pool, which holds
    counts and sums per model and task type: no prompt, answer or account.
    `GET /api/leaderboard` is public and cached for five minutes. A "How we
    score" note on the page says all this.
  - The ranking is in the SDK (`buildLeaderboard`), using the same Beta
    posterior routing uses, so the board and the router agree.
## 0.92.0 - 2026-11-20

### Added
- **Several tabs at once on your own browser.** When parts of a run browse at
  the same time (checking prices across shops, reading several sources, filling
  forms on different sites), each now gets a tab of its own instead of taking
  turns in one. The run finishes in about the time of its slowest page, not the
  sum of all of them.
  - **You choose how many**, from one to eight, when you approve the run: four
    unless you pick. The extension, the CLI and the desktop app all ask.
  - **One question per run.** The run's later tabs come under the answer you
    gave for its first. Tabs it asks for before you answer wait for your answer.
  - **The same rules for every tab.** Each tab has its own lease, fence and
    connection, exactly as the one tab had: the sites you allowed, the
    private-network block, popups closed, screenshots only if you ticked them.
  - **No more than two of a run's tabs on one site at once.** Many signed-in
    sites take several sessions acting together for a bot. A part of the run
    heading for a site that already has two takes its turn in one of them.
  - **In the extension** the tabs share the run's window. Each is set up in a
    window of its own and moved in only once its rules are on, so the run's
    other tabs never mistake it for a popup. **Stop**, **Take over** and closing
    the window act on every tab; the toolbar says how many the run has.
  - **With the CLI and the desktop app** each tab is a fresh browser window of
    its own.
  - **Older extensions and apps** give a run one tab, as before. The run then
    shares it, its parts taking turns, and the model is never told of it.
  - In the chat, a run's steps say which tab they were in once it has more than
    one.

### Changed
- Extension 0.4.0.

## 0.91.0 - 2026-11-19

### Added
- **Auto mode asks only about what can't be undone.** Each call is now judged
  on what it does, not which tool it uses. Reading (`ls`, `git status`, `cat`)
  and changes a checkpoint can put back (editing files in the project,
  running tests and builds, commits) go ahead. Auto mode stops to ask before:
  - deleting files;
  - sending anything off the computer (push, publish, deploy, POST, email);
  - rewriting or discarding git history;
  - installs and system changes (packages, sudo, PATH, services, scheduled tasks);
  - writing outside the project;
  - destroying database data (DROP, TRUNCATE, DELETE without WHERE, migration resets);
  - stopping processes or containers;
  - changing permissions or ownership;
  - commands it can't read before they run (`eval`, `curl | sh`, encoded PowerShell);
  - writing a file a checkpoint doesn't record (one your `.gitignore` leaves
    out), or one whose name a script works out only as it runs.

  Shell commands are read part by part, including inside `sh -c`, `cmd /c`,
  `$(…)` and `npx`. "Allow for this run" now covers that kind of risk (say,
  deleting), not the whole shell. The question says who asks, exactly what,
  why, and whether `/undo` can take it back.
- **Every run is checkpointed, and `/undo` takes it back.** The project is
  recorded before and after each run, in a git repository of Cascade's own in
  the project's state folder. Your own git is never touched. `/undo` puts back
  the files the last run changed and removes the ones it made; `/undo 3` takes
  back three runs. A file you changed by hand since is left alone unless you
  add `--force`. `/checkpoints` lists the runs. Files your `.gitignore` leaves
  out aren't recorded, and stay as they are, even if the run edits the
  `.gitignore`. A run Cascade stopped before recording its end is undone only
  with `--force`. The last 50 runs are kept; the space of older ones is
  reclaimed. A run you start while `/undo` is still working waits for it.
- **`/settings`: every setting in one panel.** Eight sections: models and
  keys, account and sync, autonomy and approvals, context and memory, budget,
  tools and browser, privacy, appearance. Arrows move, Enter changes, `/`
  searches. Keys and the sync passphrase are typed masked and only ever shown
  as `set ••••1234`. Shortcuts: `/settings budget` opens a section,
  `/settings mode auto` sets a value. Changes apply from the next run without
  a restart, except tool settings, which say so.
- **`/login`, `/logout` and `/sync push|pull` inside the REPL**, with the
  sign-in code and the passphrase handled there.
- **A new live view of the cascade.** The run's tree is the main view, with
  each node's state, its time, and how many of T1's sections are done. Beside
  it on a wide terminal (under it on a narrow one) is what the picked or
  busiest node is doing: its latest thought, each tool call as it happens,
  lines written, and test results. Agent comms are in plain words. `↑↓` picks
  a node during a run, Enter follows the busiest again, Tab shows comms. The
  header shows the mode, the run's checkpoint, the tiers' models, spend and
  run time.

### Fixed
- **Cascade no longer stops in the middle of a long run without a word.**
  - Commands now run in a process group of their own. A command's Ctrl-C
    event used to reach Cascade on Windows, and Cascade quit.
  - A stray interrupt from another program is now ignored and noted on screen.
  - A command that would stop Cascade itself (`taskkill /IM node.exe`) is
    refused, with a way to stop the right program.
  - A timed-out command now stops everything it started.
  - Any other ending is written down: `/logs exit` says how the last session
    ended, and the next start says so if it wasn't you.
- Opening a panel from a command (`/settings`, `/model`) clears the input
  line, instead of leaving it and its suggestions behind the panel.
- **A requested picture that can't be made no longer costs the answer.** A
  browsing run asked for "real images from the internet" could end with the
  worker's own correction note ("call generate_image…") as its answer, and
  the research gone. Now:
  - A run that can browse also gets `find_image`, even with web search off.
  - A screenshot taken with `browser_control`'s `capture` counts as a picture.
  - Real pictures are tried before generated ones.
  - A correction round that comes back empty keeps the answer it was meant
    to improve.
  - A missing picture is reported as a plain note under the answer.

## 0.90.0 - 2026-11-19

### Added
- **Reports use real pictures, not generated ones.** Two new tools, both free:
  - `find_image` finds a real picture of a real thing, such as a product, a
    place or a person. It looks on the page itself (its chosen picture, its
    product data, its large images) or on Wikimedia Commons. The picture is
    saved with a caption naming where it came from (site, author, licence),
    and the report keeps that caption under it. Workers are told to use it,
    or a screenshot, before `generate_image`, which is now for things that
    don't exist yet. Image generation costs money; these don't.
  - `annotate_image` circles, boxes, points to, highlights, labels, numbers or
    blurs parts of a screenshot or picture, and saves a marked copy. On a
    screenshot, a control can be marked by its ref (`e14`), not only by
    coordinates.
- **Screenshots for reports from browser control.** `browser_control`'s new
  `capture` action saves what's on screen (or one control, by ref) as an image
  for the report, with a caption naming the site and date. The picture goes
  into the report and is not sent to the model. The same privacy check as
  other screenshots applies: none while a password, card or one-time-code
  field is on screen.
- **Screenshots from your own browser, if you allow them.** The extension's,
  desktop app's and CLI's approval for a run has a new choice, off by default:
  *Let Cascade take screenshots of these sites for your report*. Your device
  enforces it. Without it, a screenshot is refused there whatever the server
  asks. With it, the device takes still pictures of the run's window only:
  never a recording, never past the visible window, never of a frame on its
  own. Password, card and one-time-code fields, and frames from other sites,
  are blurred in each picture, including inside web components' open shadow
  roots. A page with a field or frame in a closed shadow root, which no script
  can blur, gets no picture. Older devices keep refusing screenshots, so
  runs on them fall back to `find_image`. Chrome extension 0.3.0.

### Changed
- The desktop app ships `sharp` for the image tools. If it can't load on a
  machine, those tools say so and everything else works. The cloud image
  installs a font so labels on marked images render.
## 0.89.1 - 2026-11-19

### Fixed
- **A deploy no longer floods the extension with connection errors.**
  Railway stops the old server before starting the new one for a service with
  a volume, as this one has. The server was killed mid-connection, and every
  paired browser retried straight into the gap, so Chrome logged a connection
  reset and then 502s. The cloud server now shuts down cleanly on SIGTERM: it
  tells paired browsers it is restarting (WebSocket close code 1012), ends any
  run's lease on purpose, closes its sockets, and closes the database. A device
  that is told the server is restarting waits about eight seconds before
  reconnecting, so its first try reaches the new server. `DeviceClient.restarting()`
  reports it.
- **The extension doesn't retry while there is no network** (extension
  0.2.2). It waits for Chrome's `online` event instead of logging an
  `ERR_NETWORK_IO_SUSPENDED` or a connection reset on every backoff while the
  computer sleeps. The one-minute wake alarm no longer cuts a backoff short.

## 0.89.0 - 2026-11-19

### Added
- **See each agent's thinking.** When a reasoning model works a run, its
  thinking now shows under its own node in the run's tree: under each row of
  the activity list on the web (and in the finished reply's fold), and in the
  node's detail panel in the desktop Cockpit. It streams while the model
  thinks. A finished reply keeps the thinking it showed (up to 4,000
  characters per agent). A local-only subtask's thinking never leaves the
  machine, the same as its words. Engines: a new `tier:thinking` event.
- **Models nobody has benchmarked get an estimated score.** A model no board
  has measured used to score a flat 0.5, so a 1B model and a 70B one were
  routed alike. Its score is now estimated from its size (from the local
  server or its name, such as `-32b`) or, failing that, its price. The
  estimate is pulled toward the middle, is capped below the measured leaders,
  and gives no agentic score.

### Fixed
- **A model's reasoning is no longer read as its answer.** Reasoning models
  (Claude thinking, DeepSeek, Qwen, QwQ) write `<think>` blocks into their
  reply. Planners, managers and workers parsed those blocks as the answer, so
  a bracket in the thinking could reduce a manager's plan to a single task. A
  worker's thinking also went to its manager as part of the result, and was
  re-sent on every later turn. Reasoning is now set aside before anything
  reads the reply, including a close-only `</think>` and an unclosed block.
- **Model JSON is read the way weaker models write it.** Plans, critiques,
  facts and generated tools now use one parser. It tries each bracket in
  turn, prefers a fenced block, and repairs trailing commas, comments, curly
  quotes and Python's `True`/`False`/`None`.
- **A model that lists tool support but writes its calls as text is
  understood.** The call runs instead of being taken for the final answer,
  and the model gets the text tool format from then on. For OpenAI-compatible
  and Ollama models that is remembered for later runs too. The text format now
  also reads Llama's `parameters`, `<function=…>` tags and Mistral's
  `[TOOL_CALLS]`.
## 0.88.2 - 2026-11-19

### Changed
- **Routing benchmarks refreshed to 2026-11-19.** Vals AI's Terminal-Bench 4.0
  and Vals Index (both updated 2026-11-18) are recaptured. Terminal-Bench 2.1
  and SWE-bench Verified (archived by Vals) and LMArena creative writing are
  re-read. The Artificial Analysis music and text-to-speech boards are now read
  directly, where before they came from search quotes.
- **New models are scored as themselves.** Claude Fable 5.2, GPT-6.2 Astra and
  Sol, and Gemini 4 Carbon, Neon and Hydrogen have their own scores. Fable 5.2
  used to score as Fable 5.1 and GPT-6.2 as GPT-6.
- **Other providers' current models are scored too.** This covers Kimi K3 and
  K3.1, GLM 5.3 and 5.3 Flash, Grok 4.6 and 4.7, DeepSeek V4 Pro and V4.1
  Flash, Qwen 3.8 Max and 4 Max, MiniMax M3 and M3.1 Flash, Mistral Large 4,
  and MiMo V2.6 Pro and Flash. Whether reached through their own APIs or an
  OpenAI-compatible gateway, they are routed on their own scores. Their rows
  on Terminal-Bench 4.0 are left out on purpose: they score far lower there
  than first-party models with the same Terminal-Bench 2.1 score, which would
  fail the board's calibration and drop it for everyone (see the source note).

### Removed
- **τ²-bench (Artificial Analysis) is retired as a routing source.** It no
  longer calibrates against Terminal-Bench 2.1 (ρ 0.50, gate 0.6) after AA
  re-ran two models, and it has not run the current generation. The capture is
  kept in `scripts/benchmarks/retired/`.

## 0.88.1 - 2026-11-18

### Fixed
- **An empty DuckDuckGo page isn't taken for "nothing found".** From a hosted
  server, DuckDuckGo can answer with a page that has no results on it and
  doesn't say so. That page is now treated as unreadable: Lite is tried, and
  if it does the same the source counts as failed, not as having found
  nothing. A page where DuckDuckGo says "No results." is still believed.
- **A chatty query gets a second try with its key words.** When every source
  answers but none has a match, the search runs once more with the query's
  key words alone (no quotes, operators or common words) before a run is told
  nothing was found, and the result says it did.
- **A run isn't told search is broken when it simply found nothing.** The
  message now says search is working, nothing matched, and to try other words
  or read a known site with web_fetch. A small model told only "found
  nothing" answered without doing the research.

### Added
- **A line in the server's log for each free web search** (Cascade Cloud):
  which sources answered and how many results there were, and whether the
  shorter query was tried. Never the query, a result's address, or a hash of
  either. Hosts opt in with `onOpenWebSearch`; the CLI and desktop log
  nothing.

## 0.88.0 - 2026-11-18

### Added
- **Open Web: free web search that holds up, with no key.** With no search
  backend set, `web_search` asks several free sources at once instead of
  scraping one: DuckDuckGo, Marginalia and Wikipedia always, and Stack
  Overflow, GitHub, Hacker News, arXiv, npm and PyPI when a query is theirs
  (an error message, a library, a paper, a package). Their lists are merged
  into one ranking (reciprocal rank fusion), the same page under two
  addresses is folded into one, no single site takes over the top, and each
  result says which sources found it.
- **It looks after itself.** DuckDuckGo's bot check is recognised and Lite
  tried instead; a source that turns it away, or rate-limits it, is rested
  (honouring Retry-After), one that keeps failing is rested longer, answers
  are kept for ten minutes, and the whole fan-out has an eight-second
  deadline. A hosted server's address is what gets turned away most; with
  several sources one refusing still leaves an answer.
- **Search and read in one call.** `web_search` with `read: true` opens the
  top three results and returns only their passages that answer the query
  (ranked with BM25, each under its heading and numbered for citing),
  instead of ten links to open one at a time.

### Changed
- **`web_fetch` reads a page as a reader would.** The main content with its
  headings, lists, code and tables, without menus, footers, cookie banners
  and hidden text; the page's links at the end so a run can go on to the next
  page without a browser; long pages in parts (`offset`); and with `prompt`,
  the passages that answer it first. Still through the SSRF guard.
- Settings say "Free: Open Web (DuckDuckGo, Wikipedia and more), no key
  needed" when no backend is set.

## 0.87.0 - 2026-11-18

### Changed
- **One approval for a run on your own browser.** The question your device
  asks (which sites, which window) is now the run's approval. Opening pages on
  those sites, reading, scrolling, clicking, typing and searching go ahead
  without a prompt in the chat, where before every action could be asked
  about, and clicks on controls the page view gives no name (most of
  YouTube's) asked every time.
- **What may not be undoable is still asked, and only you can answer it.** A
  control named Pay, Buy, Delete, Send, Publish, Subscribe, Confirm and the
  like, Enter in a field other than a search box, or a control whose name the
  page view cut short: these come to you, never to a tier's model, since the
  run is signed in as you. "Allow for this run" on one covers the later ones.
  Other browsers (hosted, your own CDP endpoint, the desktop app) are asked
  about as before.
- **No model calls spent on advice nobody can use.** A dangerous tool's call
  (a browser action, a shell command, a file write) always comes to you: T2
  and T1 can't decide it. They were still each asked about every one, for
  advice the web app never showed, two model calls per request. Now they
  aren't, unless you set `approvalAdvice: true` (the desktop app shows that
  advice in its approval window).

### Fixed
- **A click that never became ready says why.** "Timeout exceeded" now comes
  with the reason from Playwright, in fixed words: covered by another element
  (named by its tag), not visible, still moving, disabled, or gone. Nothing
  else from its log is passed on, since it quotes elements' attributes.
- **A control covered by something the pointer brought up is tried again.**
  A hover card or video preview left over the page by the last action is moved
  out of the way (the pointer goes to the corner) and the control is waited
  for once more.
- **A control that changes during the longer wait isn't used.** Since 0.86.1 a
  checked click may wait longer on a slow link to your browser; the control's
  state (checked, pressed, expanded, disabled, its value and words) is read
  after the check and again just before the click, and a change stops it.

## 0.86.1 - 2026-11-18

### Fixed
- **Clicks on your own browser work when the server is far away.** A click on
  a control from the page view is checked once more just before it's sent, and
  that last check had 500 ms. Through the relay to your Chrome, one exchange
  with the page can take a quarter of a second, so every such click was
  refused as "stopped being ready", though nothing had changed. The wait now
  grows with how long the link to your browser takes.
- **A step that didn't work says why.** The side pane shows the reason under
  it, without anything that was typed.
- **Private windows can be turned on from the extension.** Chrome lets an
  extension open private windows only after "Allow in Incognito" is turned on
  for it. The question a run asks, and the toolbar button, now say so plainly
  and open Cascade's page in Chrome's settings (extension 0.2.1).

## 0.86.0 - 2026-11-18

### Added
- **Any public site, for research runs.** When a run on your own browser asks
  which sites it may use, you can tick "Any public site" (`*` in the CLI): it
  opens whatever public site it finds. Your private network stays blocked: in
  the extension by the run's rules, and for the background workers of each
  site it opens, as it opens them.
- **The site the run starts on is filled in.** The question shows it, for you
  to keep, change or add to.
- **A private window, or a normal one.** In the extension each run asks which:
  a private (incognito) window by default, signed out of everything; or a
  normal one, where your sign-ins apply. Your last choice is remembered.
- **Keep an answer for a chat.** "Use this answer for this chat's next runs"
  lets later runs from that chat go ahead without asking, until Chrome closes
  (8 hours at most). The extension says when it does, and its toolbar button
  lists and forgets kept answers.
- **The side pane shows a run on your own browser.** In place of "it cannot be
  streamed", it says which device the run is on, shows the page it's on and
  each step it takes (never what it typed), and "Show the window" brings its
  window forward on that device.

### Changed
- The extension is 0.2.0. It asks for incognito access (spanning), which Chrome
  grants only when you turn on "Allow in Incognito".

## 0.85.0 - 2026-11-17

<!-- One `### Added` / `### Changed` / `### Fixed` per release, not per PR.
     The release workflow copies this whole block verbatim into the GitHub
     release notes (.github/workflows/release.yml), so appending a fresh
     heading per merge ships a release page with four "Added" sections — which
     is what happened to 0.69.0. Add bullets under the existing heading.

     RENAME THIS HEADING to `## <version> - <date>` in the same commit that
     bumps package.json. The workflow matches sections by version prefix, so
     a bumped version with the heading still reading "Unreleased" matches
     nothing — which is how 0.70.0 published with an empty stub for notes. -->

### Added
- **Your own browser for cloud runs.** A run on Cascade Cloud, or on a server
  you host, can use a browser on your own machine instead of one the server
  hosts. Pair a device once, with the new **Cascade Chrome extension**
  (`extension/`, load unpacked from `extension/dist` after
  `node extension/build.mjs`) or with **`cascade relay pair`** and
  `cascade relay serve`; turn on Browser in the web composer as before. Each
  run asks on your device first, and gets only the sites you type there: a new
  window with one tab in your Chrome, or a fresh browser with an empty profile
  from the CLI, never a tab or profile you're using. Pages from any other site,
  private-network addresses, popups, dialogs and downloads are stopped on your
  device, before anything is sent, and no screenshot or live view leaves it: you
  watch where it runs, and in the extension or the desktop app **Take over**
  pauses the run while you use its tab, until you hand it back. Devices sign in with a key made on them,
  and the server holds only its public half. In the extension a run also
  reaches past its window, and says so when it asks: while it's open, WebRTC
  sends no UDP in any tab (a call elsewhere may get worse), and until Chrome
  restarts, workers of the sites you allowed can't reach your private network.
  See `docs/browser-relay.md`.
- **`BROWSER_RELAY=true`** turns this on for a server you run. It needs no
  other setting, and can run alongside a hosted browser: a run uses the user's
  own device when one is online. Only the hosted browser counts against a
  plan's daily browser sessions.
- **`HOSTED_BROWSER=off`** retires a server's hosted browser: `REMOTE_BROWSER_*`
  are ignored, its daily session allowance goes, and every run's browser is the
  user's own. On unless set off, so a hosted browser keeps working until its
  operator turns it off.
- **Settings → Browser** in the web app lists your paired devices, whether each
  is online, and removes one (which also ends a run it is serving). It also
  chooses where your runs' browser comes from: your devices, **your own CDP
  endpoint** (a `wss://` browser you run, kept encrypted and shown back only as
  its host), or **the desktop app**, which a chat is handed to when a message
  needs the browser.
- **The desktop app as a device.** Settings → Cloud runs lets runs on Cascade
  Cloud use a browser in the app while it's open. Each run asks in the app, and
  gets a window of its own with an empty, in-memory profile, policed in the
  app's main process as the CLI's browser is. It serves only while the account
  it was paired for is signed in.
- **Images and documents in the desktop app.** The desktop chat takes images
  (attach or paste), shows them on the message, and gives them to the run. A
  chat handed from the web to the desktop app brings its files: images as
  they are, documents as the text a run reads. If the chat ends on a message
  not yet answered, it opens with that message ready to send. Only a signed-in
  sender can attach files to a handoff. A chat sent the other way, or redeemed
  on the web, keeps its text, and says its files stayed behind.
- **Web search names what it uses.** Settings in the web and desktop apps say
  which search is in use, and that with no backend it's "Free: DuckDuckGo, no
  key needed", which is also the fallback when a configured one fails.
- **`BROWSER_ENDPOINTS=true`** offers users their own CDP endpoint. Only public
  addresses are accepted, resolved once and pinned for the run, unless
  **`BROWSER_ENDPOINTS_PRIVATE=true`**, for a server on the same network as its
  users' browsers.

### Changed
- **cascadeai.in no longer hosts a browser.** Runs there use your own Chrome
  through the extension or `cascade relay`. The Free and Pro daily browser
  session counts applied to the hosted browser only, and go with it.
- The SDK exports the relay's server and device pieces (`src/browser/relay`),
  which the cloud server, the extension and the desktop app build on.

## 0.84.0 - 2026-10-22

### Added
- **A spend & savings report in the cloud app.** What your runs cost and
  what delegating below T1 saved, over today, 7 or 30 days, or all time:
  totals, a chart by hour, day or month, each tier's spend split by the
  models that served it, and the chats that cost the most. It opens from the
  account menu, the saved figure at the top of a chat, and a reply's /why.
  Every run is kept in a ledger apart from the chat it came from, so
  deleting a chat does not take its cost off the report, and runs that
  failed or were stopped are counted too; replies already stored are counted
  once, when the ledger is first made. Days end at your local midnight under
  your time zone's own rules, so a day with a daylight-saving change has 23
  or 25 hours and a run near midnight lands on the right day. A free local
  model shows $0.00; only a model with no published price shows "no price",
  even when it reported no usage. The saved figure is the sum of each run's
  saving, so no percentage of an all-T1 total is claimed for a period.
  Runs on the CLI or the desktop app count too: each sends its own cost and
  /why with the chat it copies to your account (`cloudRunReport`), so the
  report splits them by tier and model like a hosted run, and the web shows
  their /why. A run there that fails, is stopped, or answers with no text
  is sent too, with no reply, even if it finishes while another chat is
  open, as is the spend of a desktop scheduled task (which is not copied as
  a chat). One with no chat yet counts under "Runs with no chat" rather than
  leaving an empty chat behind, the desktop keeps adding to the same cloud
  chat after a restart, and runs reach the cloud in the order they ended. The CLI used to send the whole session's cost with
  every reply; it now sends that run's alone, and a call from the previous
  run that settles late stays with that run: the CLI waits up to 30 seconds
  for a run's last calls before sending its report. An older run whose $0
  model may have had no price counts no saving, since its saving cannot be
  checked. A reply from an older CLI,
  stored or still arriving, is counted at what its running total grew by.
  `GET /api/usage/report` (`tz` takes a time zone name), and
  `POST /api/usage/runs` for a device run with no reply. The router's stats
  now split each tier's cost by model (`costByTierModel`,
  `tokensByTierModel`) and count unpriced calls per model
  (`untrackedByTierModel`); `getRunStats()` gives one run's usage alone.
- **The browser agent reads a page as a list of its controls, and can see
  it.** On the web (CDP or Steel), `browser_control` now describes each page
  as a page view: the controls on screen and further down, each under a ref
  like `e14`, from Playwright's own accessibility snapshot. The model clicks,
  types, chooses and hovers by ref instead of guessing CSS selectors, which
  still work. New actions: `observe`, `scroll`, `select_option` and `hover`.
  A select is listed with its options, and on a ref `select_option` takes
  one by its text, never by a value the page hides in it; text the view
  shortened or rewrote still picks the option it came from.
  A page view never shows what is typed into a field, nor that text where
  the page copies it into its title or address — a search box's query
  included, though the results the page lists for it stay as the page
  wrote them. A page too large to list
  shows only its site. Only the two newest
  views are sent whole; older ones fold to a line. Page views need
  Playwright 1.60 or later, which Cascade installs; a host that brings an
  older one gets the original actions only.
  `tools.browserVision` (`off`, `list` by default, `image`, `marked`) adds a
  screenshot for models that can see images:
  - It's taken clean, at 1280×800 on Steel, and sent with one step only, so
    it isn't kept in the history. A step that leaves the page looking exactly
    as it did in the last screenshot sends none and says so. A page with
    nothing to act on, like a chart drawn on a canvas, still gets one.
  - None is taken while a password, PIN, card or one-time-code field is on screen,
    in any frame, or when the page can't be checked for one, or right after
    you took control of the browser or hid it. The page is checked again once
    the picture is taken. A picture taken as such a field came up, or as the
    page went to another or scrolled, is dropped.
  - A model that can't see images, or would be charged far more than usual
    for one, gets the page view alone.
  - `marked` draws each ref on a copy of the screenshot, as an experiment.
  - /why counts the screenshots a run sent.
  - Hosted deployments set it with `REMOTE_BROWSER_VISION`.
  Approval prompts now name the element and the site. A click, entry or
  choice on something labelled pay, buy, purchase, order, check out, delete,
  remove, send, transfer, publish, confirm, approve, authorize, allow,
  withdraw, subscribe or donate (in any of the forms buttons use, and read
  past accents, invisible characters and lookalike letters) asks every time,
  even after "always allow". So does Enter or Space where it may submit a
  form, alone or in a key combination, and, where pages are described, a
  click, fill or key press on something the page view did not name — a
  selector, an icon-only control — or named only in part, because the name
  was too long to show or had typed text taken out of it. Text typed into a
  text box is kept out of the names of other controls too, a button named
  after the field included. An approved action runs only on
  the page it was approved on: not after the page moved to another site, or
  to another page of the same one. One by selector also stops if an app has
  changed its route. A ref whose control the page has renamed since the view
  is refused too, even where only the part of its name the view cut off
  changed, and so is a ref inside an iframe once a frame on the page has
  loaded another document. A page view taken while an app changed its route
  is taken again. `scripts/browser-vision-eval/` has ten test
  tasks and a runner to compare the settings.

### Changed
- **The desktop app runs on Electron 41** (from 33), and the SDK, desktop
  and web apps take the pending dependency updates: `@anthropic-ai/sdk`
  0.135, pdfkit 0.20, KaTeX 0.19, lucide-react 1.x (whose brand icons are
  gone, so GitHub and Slack show generic ones), DOMPurify 3.4.17 and the
  minor and patch group. Native modules are rebuilt for Electron 41.
- **Building the desktop app on Windows works with Visual Studio 2026.** The
  native-module rebuild tool (`@electron/rebuild`) moves from 3.x to 4.2.1,
  whose `node-gyp` recognises Visual Studio 2026 as well as 2019 and 2022.

### Fixed
- **A brief cloud outage no longer signs you out or loses a run's report.**
  Any failed token refresh, even a 503 or 429, cleared the saved sign-in. The
  desktop then took that for an account change and dropped the pending run
  report for good. Now only a rejected refresh (401) ends the sign-in; the
  report stays queued and is sent once the cloud answers.
- **A desktop run's cost is no longer lost when the cloud is unreachable.**
  The app told the backend a run's report was handled even when both tries
  to copy the turn and both tries to record its cost had failed (offline, or
  a 5xx), so the backend deleted the only copy kept on disk and the run was
  never counted. A report is now confirmed only when the cloud has it or it
  was skipped on purpose (opted out, signed out, another account signed in);
  otherwise it stays on disk and is sent again, under the same run id, the
  next time a desktop window connects. A turn that could not be copied is
  sent again the same way, once its cost is counted. A report the cloud
  refuses for good (a 4xx other than a sign-in to renew, a timeout or a rate
  limit) is not kept, so it is not resent on every connect.
- **A desktop run's turn and cost go only to the account it ran under, in
  order.** The backend now records which cloud account the desktop was
  signed in to when each run ended, and a report sent later (a retry, or one
  kept while no window was open) is skipped rather than uploaded if another
  account is signed in by then. Each request also names that account, and
  the app's main process refuses it if another account has signed in
  meanwhile, even part-way through a send or when retrying after renewing
  the sign-in. If the sign-in changes while it is being renewed (including
  while the renewed tokens are being read), the request is not sent or
  retried, and the renewed tokens never replace the newer sign-in. Requests
  that find the sign-in expired at the same moment (a run's upload and a chat
  list, say) now share one renewal instead of each spending the same refresh
  token, so the second is no longer mistaken for an account switch and its
  run is no longer dropped from the cloud report. Runs in the same chat are also sent in the
  order they ended: a run whose late calls were still settling, or whose
  upload failed and was sent again later, used to let the next run's turn
  reach the cloud chat first.
- **A desktop run that ended while cloud sync was off is never uploaded.**
  The opt-out was read only when a report reached a window, so a run that
  ended while syncing was off could be uploaded if syncing was turned back
  on before it was sent (during the wait for late calls, while no window was
  open, or on a replay after a restart). The app's main process now keeps
  the setting (an opt-out set by an earlier build is carried over), the
  backend records it with each run as it ends, and the main process also
  refuses each upload while syncing is off now, checked again just before
  each request leaves (after renewing the sign-in, and before a retry), so
  turning syncing off stops a request that was waiting. A setting it cannot
  read counts as off, and so does the time before the earlier build's
  opt-out has been carried over at the first start. Reports an earlier build
  kept on disk, which cannot show whether syncing was on when the run ended,
  are not uploaded. This is deliberate, so that an opt-out set before the
  upgrade is honoured: those runs are left out of the cloud spend report for
  good. They still count in the desktop's own Insights → Costs, which reads
  the locally stored sessions, not the upload queue.
- **You can start a new chat from the session sidebar.** Before, only the Code
  view's chat picker and the command palette could. The sidebar (and its
  collapsed rail) now has a New chat button: Mission Control and Chat start the
  fresh session in place, and other views open Chat.
- **A misspelled tool name no longer runs a tool that needs approval.** When
  a call failed, the worker retried it with a tool whose name shared a word
  with it, without asking — so `browser_click`, which needs no approval
  because it does not exist, ran as `browser_control`, and a failed file call
  could land on `file_delete`. A replacement that needs approval now goes
  through the same approval checks as a direct call, including its browser
  target and site; without an approver it is not chosen. A known read never
  falls back to a write.
- **A failed browser action no longer quotes the page back.** Playwright's
  errors print the elements they found, attributes and all — in the log it
  adds, and in the list of matches when a selector matched more than one — so
  a failed choice on a password field printed the password to the model. Only
  the first line, the reason, is kept.
- **A run that used a model with no published price no longer claims a
  saving.** Its total leaves out what those calls cost, so "all on T1 minus
  the total" counted money that may well have been spent as saved. The
  saved figure, /why and the spend report now show no saving for it.

### Security
- State migration retries symlink cleanup even after the source has moved;
  existing state with missing, invalid or unreadable identity is refused, and
  new identity is saved before importing legacy history. Git trust must be
  saved before a command runs. Local-only commands establish a durable privacy
  barrier before launch; incomplete final scans keep the affected subtree
  local-only, or the whole workspace when its root cannot be inspected.
- macOS shell/code commands now fail closed because `sandbox-exec` cannot
  contain descendants or isolate the parent environment. Auto Git uses its
  hermetic fallback; `off` remains an explicit opt-out. Credential files named
  by standard environment variables are hidden along with their hard-link
  aliases, and command environments omit those path hints.

## 0.83.0 - 2026-10-13

### Added
- **The MIT License text, in `LICENSE`.** Cascade AI was already declared
  MIT in its package metadata and README, but the licence itself was not in
  the repository, so the README's licence link went nowhere. It now ships at
  the root and in the npm package.
- **A daily allowance of browser sessions: 5 a day on Free, 50 on Pro.** A
  session is claimed the moment one is about to be opened, which is what the
  provider bills for, and returned if none was, so a Browser-chip run that
  never needs the browser costs nothing and concurrent runs cannot share the
  last one. Each claim is returned on its own, so two opens at once never
  leave a session that did not open counted. Once the day's sessions are gone the Browser chip switches
  off and says when they reset (midnight UTC), and it stays off until
  today's count has been read for this sign-in, so it cannot be turned on
  for a run that will be refused. A run sent with it anyway is refused before anything is
  spent, and a run that runs out partway through
  is refused the next session with the same message shown in the chat. If
  the allowance cannot be checked, the chat says so too, and a later refusal
  for a different reason is shown as well. The
  chip's tooltip shows how many are left today, and it follows a plan change
  in either direction without a reload. A deployment without a browser
  never asks for it. After a reconnect, the newest browser refusal is the
  one shown. Only billed sessions are rationed:
  a deployment driving its own browser over CDP opens none, so it has no
  daily limit.

### Changed
- **Cascade keeps a project's state outside the project.** Its settings,
  sessions, audit trail, world state, code index, run checkpoints and the
  record of what local-only subtasks wrote used to sit in the project's own
  `.cascade/`, where every tool and command in the project had to be kept
  from them and where they could be committed by accident. They now live in
  `~/.cascade-ai/projects/<folder name>-<hash>/`, and the project holds only
  `CASCADE.md` and `.cascadeignore`. The folder, and those above it, are
  readable by you alone. An existing `.cascade/` is moved there the first
  time anything in Cascade opens the project, and removed; if it was tracked
  in git, that shows as its deletion. A `.cascade` that is a symlink is left
  where it is, and what it points at untouched. A project renamed or moved
  on its disk takes its state with it, found by the folder's identity on
  disk; a copy, or a move to another disk, starts afresh, with a notice of
  where the old state is. Another folder made at a project's path — the
  old one deleted, a fresh clone — keeps its settings, local-only rules and
  own keys, and has what the earlier one did and knew set aside. `cascade doctor` prints where a
  project's config is. A hosted server names a state folder of its own
  (`useProjectStateDir`), outside the workspace — which a folder inside it
  is refused — and never writes the machine-global one. `useProjectStateDir`
  returns a function a host calls when the run ends — one that fails as it
  starts included: once the last run holding a workspace has, the process
  forgets it, so what it keeps follows the runs going on, not every tenant
  that ever ran. A state folder whose preparation fails is prepared again
  the next time it is asked for. A host's folder is judged by where it will
  be — through a symlinked parent, for one not made yet — and kept by that
  path. A state folder others can read, which Cascade cannot tighten, or
  one owned by another account however closed its mode, is refused rather
  than used.
- **Provider keys are kept once, for the machine.** They lived in both
  `~/.cascade-ai/credentials.json` and each project's config; a project's
  config now holds its providers without their keys, and every project uses
  the machine-wide ones. A project whose key differed from the machine-wide
  one when it moved keeps it, in the same file under that project, and goes
  on using it ahead of the environment, as before. Processes saving at once
  take turns under a lock, and each writes only the providers it changed,
  so neither drops or brings back the other's change — nor does a save
  taken back, when the config could not be written after it, undo what
  another process saved in between. `cascade init` and the first-run
  wizard add the providers chosen there to the machine's, removing none of
  the others.
- **Browser screenshots are named `@screenshots/<file>`,** a path
  `image_analyze`, the file tools and `generate_document`'s images read
  from the project's state folder, rather than an absolute path in the
  project.
- **`tools.dynamicToolSandbox` offers `wasm` in place of `worker`.** `worker`
  ran agent-written tools in a bare thread that confined nothing. A config
  that still names it gets the new WebAssembly sandbox, and Settings →
  Advanced offers `auto`, `wasm` and `isolate`.
- **Commands no longer see provider keys in their environment.** `shell`,
  `run_code` and `git` launch with the model and search providers' keys,
  and any variable holding a configured secret, taken out. A project
  script that needs one of them in a command it is asked to run no longer
  gets it; `tools.processJail: "off"` restores the old behaviour.
- **A workspace's `.cascadeignore` takes effect.** Nothing passed it to the
  tools, so it protected nothing. The template `cascade init` writes lists
  `node_modules/`, `dist/` and `build/`, so in such a workspace agents can
  no longer read or change those through the file and search tools; delete
  the lines to allow it. Agents may read `.cascadeignore` itself but not
  change or remove it — the file tools refuse, and commands see it
  read-only, whatever it links to or is linked from, and find it as it was
  when they end — since a line taken out would unprotect a path in the next run.
- **A run with a budget plans within it, and always answers.** A per-run
  cap used to end the run the moment it was crossed, answer or not: half a
  plan's work could be paid for and the reply was only "stopped to avoid
  runaway cost". Now the planner is told how many sections and workers what
  is left pays for, a plan over it keeps its first ones, and Cascade Auto
  picks cheaper models as the money runs down. Work may spend 80% of the cap
  (the cost cap and the per-run token cap alike). Past that no new work
  starts, and the rest pays for writing the answer from what is finished.
  Whenever the budget held planned work back, cut from the plan or not
  started, a line under the answer says so. A worker whose draft was
  finished keeps it, marked unchecked, instead of stopping to ask about it.
  If nothing finished at all, the rest answers the question directly, the
  way Fast answer does; if even that cannot be paid for, the finished
  sections are returned as they are. The cap itself is never exceeded by
  work, and nothing changes without one.
- **Cascade Cloud has a calmer look.** Flat paper in light and "midnight" in
  dark replace the frosted glass and background glows, and the azure → sky →
  teal ramp is now the only accent, used where it means something: tiers and
  live work. Answers are set in a serif for reading, and the header above
  each reply is replaced by one receipt line underneath (`T1 · model · $cost
  · saved $x`) that opens /why, which now draws Cascade against all-T1 on one
  scale. A live run shows a thin flowing spine beside the agent tree. Fonts
  (Geist, Source Serif 4, Geist Mono) are bundled with the app rather than
  loaded from a third party. Tier badges and the tier mix were still green /
  amber / violet from an older palette and now match the tier colours used
  everywhere else. The landing page and /docs follow the same design, with
  the three-arc mark in place of the old three-bar one. The receipt names
  the tier that answered even when a provider reports no token or cost
  figures. The app now has the prototype's structure too: a sidebar with
  Search, Files, Skills and an account menu (usage, settings, keys, import,
  sign out); a menu on the chat's title to rename or delete it; the chat's
  total saving at the top right, which no longer resets on reload and opens
  what the whole chat spent against all-T1; and a composer whose attach, skill, tools and routing controls live in three
  menus, with whatever is switched on shown as a removable chip. "Run detail"
  replaces the Simple / Advanced view, and an orchestrated reply keeps its
  agent tree, folded above the answer. The landing page follows the
  prototype's layout too — the arcs card, a receipt, where Cascade runs, the
  desktop downloads and the two plans — and signing in opens a small dialog
  instead of sending you to the bottom of the page. See
  `docs/design/calm-direction.md`.

### Fixed
- **`pdf_create` wrote relative to the process, not the workspace.** In the
  desktop app and the server those differ, so a PDF landed outside the
  workspace, where no file check looked. It resolves its path in the
  workspace like every other file tool.
- **File tools work in a workspace opened through a symlink.** Each file's
  real path was checked against the workspace's name rather than its real
  path, so every file looked like an escape — which on macOS includes any
  workspace under `/tmp` or `/var`.
- **Maths in an answer is typeset, whichever way the model wrote it.** GPT
  and Gemini write `\(…\)` and `\[…\]`, which Markdown reads as escaped
  brackets, so an equation reached the web chat as
  `[ r = \operatorname{rank} E(\mathbb{Q}) ]`. Those, and bare
  `\begin{align*}` blocks, now render as maths. The desktop chat rendered no
  maths at all and now matches the web. Prices are no longer read as maths
  either: "costs $5 and $10" used to show "5 and " as an equation. Code
  blocks and code spans are left exactly as written.
- **`/mcp` lists your MCP servers instead of crashing.** MCP tools are
  registered as `mcp__server__tool`, but the command still split their names
  on the old `::`, so with any MCP tool connected it threw. It now reads each
  tool's server from the tool itself.
- **`/theme` accepts the theme names Cascade uses now.** The themes were
  renamed (`midnight`, `aurora`, `daybreak`, `bloom`, `tide`, `ember`), and
  config and `--theme` took the new names, but `/theme` still checked the old
  list: `/theme midnight` answered "Unknown theme". It now takes either name
  and lists the current ones. A name every object inherits, such as
  `toString`, is no longer taken for a theme by `/theme`, `--theme` or the
  config, where it used to hand the renderer a function and break it.
- **A long answer no longer slows the chat down as it streams in.** Each
  token re-rendered the whole answer, so the work grew with the square of
  its length. Both chats now re-render as often as the answer's size
  allows, and show the finished answer in full once it is done.
- **A run that cannot do something now says so instead of inventing the
  result.** Asked to open a site with browser control and return its
  chatbot's answers, a run that could not reach a browser "simulated" the
  answers and presented them as results. Every prompt that can hand you an
  answer now forbids that, including the correction and rewrite steps that
  used to run without the worker's rules. The worker's self-check now sees
  what each tool actually returned, so an output claiming a visit that the
  browser refused fails the check. It is shown the parts of each result that
  the answer draws on, from anywhere the worker read, not just the start of
  each one, so a correct answer taken from further down a long page is no
  longer mistaken for an invented one. That includes a short result read
  early in a long run, and the work handed over by the steps a step depends
  on, so a summary of what an earlier step did is no longer failed for
  describing calls that step made. A revision made after that check has to
  pass it too, and a section summary is told which of its workers did not
  finish, so a half-done section no longer reads as complete.
- **Secret redaction catches more, and no longer leaks part of what it
  matches.** A rule without a capture group replaced only one substring of
  its match, so an IP address could pass through with a single digit
  removed. It now also catches `sk-…`, GitHub, Slack, Google and Stripe
  tokens, bearer and Basic credentials, the value of any `Authorization` or
  `Proxy-Authorization` header however short, cookies in `Cookie` and
  `Set-Cookie`, private keys, values labelled by
  names like `ANTHROPIC_API_KEY`, any value assigned to a password, secret,
  token or key however short (`DB_PASSWORD=hunter2`, `PGPASSWORD=…`), the
  keys a connection string names (`AccountKey`, `SharedAccessKey`,
  `SECRET_KEY`), a credential in an XML element (`<password>…</password>`)
  or beside the name of one (a Kubernetes `name: DB_PASSWORD` / `value: …`
  entry, a .NET `<add key="ApiKey" value="…"/>`), a YAML block scalar under
  a secret name (`password: |` and the lines below it), a quoted value that
  runs over lines or holds an escaped quote, a private key whose first line
  was cut off, the signature
  on a signed URL, and the password in a
  connection URL (`postgres://user:…@host`). The
  self-check and the reflection critic, which can run on a different
  provider, get their evidence with credentials removed. The self-check
  also recognises each tool's own way of reporting a failure — a failed
  `run_code`, a non-zero shell exit, an HTTP or GitHub API error — instead
  of counting it as a result — an empty transcription and a media tool with
  no model configured included — and only for the tool that uses that wording,
  so a page or file that happens to start "Failed…" or "Error:" still
  counts as what the tool returned. A failed MCP tool call now says so
  instead of reading as its error text, and a call the worker answered with
  a stand-in tool says which tool actually ran. The self-check sees what was written or
  typed unless the field is a credential; `#author` is no longer mistaken
  for one.
- **With the Browser chip on, a website errand is planned around the
  browser.** No tier above the worker was told the browser existed, so "go
  to this site, ask it something, bring back the answer" was routed as a
  multi-section plan whose workers wrote what the site might have said. The
  complexity classifier, both planners and the worker now know the browser
  is there, keep a website task on one worker that drives it end to end, and
  never plan to invent a site's reply. A run whose only tool is the browser
  also gets tool guidance again.
- **You are told when the browser is busy.** When every browser session is
  in use by another run, the refused run now shows "The browser is busy…"
  in the chat instead of leaving the model as the only one who knew. The
  notice clears if a retry gets the browser, and at the next run.
- **The live browser view appears on Complex runs.** The top tier ran under
  a different id from the one the run announced, so the panel, Stop and
  take-over never showed while a real session was driven and billed.
- **The "section needs your decision" prompt says what you are deciding.**
  It shows what the section was asked to do, what it has so far, and what
  each choice does to that work — on the web and in the desktop app.

### Security
- Hard-link aliases of protected or local-only dependency files stay protected,
  including explicit rules through symlinked dependency folders, mixed-case
  rules and `**/` prefixes. Commands refuse cyclic symlinks reached by such
  rules. Git calls run one at a time across processes, so overlapping policy
  snapshots cannot restore weaker `.cascadeignore` rules.
- **Reading a provider's error no longer slows down on a crafted message.**
  Two patterns for "model … not found" were tried again from every
  "model " in the message, so one made of them took time growing with its
  length squared; they now read it in one pass.
- **Agents can no longer read `.cascade/config.json`.** It holds your
  provider keys in plain JSON, and nothing protected it: `file_read`
  returned it, `grep` printed its lines, and the code index could embed it
  and hand it back through `code_search`. It is now always protected, with
  the dashboard secret, the session database, the audit trail and the
  project's world state (with their keys) and the code index, and no
  `.cascadeignore` line can undo that. An index built before is pruned of
  such files, and nothing is shown to its reranker that could not be shown;
  where left-out files hold a search's best matches, it looks further for
  ones it may show. Protection covers every tool that
  takes a path — `grep`, `glob` and `file_list` among them, which used to
  see everything, and could search outside the workspace — and follows
  symlinks.
- **Agent-written tools always run confined.** Without the optional
  `isolated-vm` addon — and the desktop app never ships it — they ran in a
  worker thread whose code could reach `process`, and through it the
  files, network and processes of the machine. They now run in a
  WebAssembly sandbox (QuickJS) that ships with Cascade, on a thread of its
  own with a memory cap and a hard kill at the deadline, reaching the
  machine only through `callTool` and `fetch`. There is no unconfined
  fallback left. The deadline ends what the code started too: an approval
  it is waiting on is withdrawn, a tool call or request it made is told to
  stop — `shell` and `run_code` kill their command — and nothing it asked
  for starts afterwards.
- **`privacy.paths` is enforced when a file is read.** It applied only to a
  subtask whose assignment named a matching path, so a worker that came
  across the file by search read it on a cloud model. Reading a local-only
  file with `file_read`, `file_edit`, `image_analyze` or a `grep` of that
  file now moves the subtask to a private model before the contents reach
  any model, or refuses the read when there is none; so does grading an
  acceptance criterion against one. A `grep` across folders leaves
  local-only files out for a subtask that is not local-only, so that
  whether they matched says nothing about them, and `file_list` and `glob`
  leave out their names — and directories covered whole — since a name can
  carry what a local-only subtask read. A file an assignment names, as an
  artifact or in an acceptance criterion, is judged by what it is, so a
  link to a local-only file counts; a protected one is not read to check
  it. Nothing a local-only subtask knows leaves the machine
  through Cascade's tools: it cannot message its peers, ask for more
  workers or have a replacement tool written for it; web, browser, GitHub,
  media, `code_search` and MCP tools are refused to it; and a tool the
  agent wrote cannot `fetch` once it has read a local-only file. Local-only
  files are kept out of the code index, never sent for transcription, and
  not embedded by `generate_document` in a document that is not local-only.
  What a local-only subtask makes goes to its private folder, outside the
  project — `@private/…` to the file tools, `$CASCADE_PRIVATE_DIR` to its
  commands, whose new files are moved there when they end — so a name it
  chose, which could carry what it read, shows to no one else, and only a
  local-only subtask reaches it; a new file in a folder a local-only pattern
  covers whole stays there, with that folder's names hidden. What it changes
  is local-only too — a file tool's destination before it writes, whatever
  its commands changed once they end — and stays so in later runs, recorded
  in the project's state folder even when a configured pattern covers it,
  so narrowing the pattern later does not release it, whatever characters
  its name holds (a backslash included); a write that leaves
  the file as it was takes its record back off. What it deletes is marked
  the same way — which files it chose to delete could say what it read —
  so the rest sees the path as local-only, not as missing. When a command's
  marks cannot be saved, they are tried again with the workspace still held,
  and failing that, the files it changed are moved to its private folder
  rather than left where another process could read them. Runs sharing a
  workspace share the record: each merges its changes in under a lock, and
  sees another's as they are made. A record that cannot be read — cut
  short, edited by hand — stops a run starting rather than reading as none,
  refuses every check mid-run until it can be read again (what was read
  before may lack another run's new marks), and is never written over; nor is a credential store that cannot be read. The code index reads each file while no
  local-only command can write, in any run or process, so it never embeds
  what one is writing before it is marked. A planner reads nothing of a
  local-only result from the project's world state, not even its length. Its commands write nowhere else (their
  `/tmp` is private, the rest of the machine and the git store read-only)
  and run alone meanwhile — against every run in the workspace, in other
  windows and processes too, and against a worker checking its own
  artifacts. Nor does it write through a file with other
  names — hard links, whose names outside the workspace could be neither
  marked nor hidden: a file tool refuses, and to its commands such files,
  and the package folders pnpm links them into, are read-only. Siblings waiting on it get a status line, not its
  output, and no facts are taken from it into the knowledge graph. Each
  fact now records the files it came from, and with any `privacy.paths`
  rule, one with no record — every fact saved before this — or with a
  source that has since become local-only is left out of T1's plan and of
  `knowledge_graph_search` for a caller that is not local-only. Nothing is
  deleted: loosen the rules and they come back.
  An approval it needs goes to you, not to the T2 and T1 models, which may
  be cloud ones and would see the call's input — nor does an "always" one of
  them gave earlier answer it. The request says it is a local-only
  subtask's, and the hosted server, whose viewers are off the machine,
  shows its tool but withholds its input.
  `file_edit` asks like a read does, and so does any change or deletion of a
  local-only file by a subtask that is not local-only yet — `file_write`,
  `file_delete`, `pdf_create`, `generate_document` — which moves it to a
  private model first, or is refused. Every file the assignment declares
  counts at the start, one without an extension (`Dockerfile`) too.
  `read_current_page`, which takes no input, stays open to it.
  Plugin tools are refused to it like
  MCP ones, as is any tool registered from outside that does not declare
  `localOnlySafe`. Its output, tool calls and results, and streamed text are
  kept out of the status and tool events the dashboard broadcasts and the
  audit log records: those carry the same withheld line, a malformed call's
  error included, and a tool name its model made up shows as a placeholder. A subtask that
  turns local-only mid-run moves to the private
  model, and that model's tool protocol, before its next call; only private
  endpoints still usable count, not ones in backoff or out for the run.
- **`shell`, `run_code` and `git` run in a process jail.** An approved
  command could `cat .cascade/config.json`, read a local-only file, or read
  Cascade's own environment from `/proc` — and approval can come from a
  tier above rather than a person. On Linux they now run in bubblewrap:
  Cascade's own files, the built-in secrets, `~/.cascade-ai`, the usual
  credential locations in the home folder (`~/.ssh`, `~/.aws`,
  `~/.config/gcloud`, `~/.kube`, `~/.netrc`, `~/.npmrc` and the like, which
  the `git` tool alone keeps, to push and pull with) and local-only paths
  (for a worker that is not local-only) are mounted over — and the git
  store too, while its history holds any of them, since a blob is as
  readable as the file, or while git keeps anything no branch reaches — a
  deleted branch, an amended commit, a file staged and unstaged — whose
  contents no name tells; the `git` tool keeps working, runs only in the
  workspace, compares only files `file_read` could read (`git diff
  --no-index`, or given a path outside the work tree, compares any file,
  the home credentials it keeps included) and writes no diff to a file,
  leaves them out of
  its diffs and of what it stages or stashes (where they read as empty),
  never runs a hook — git's configuration files are read-only to commands,
  so none can name a program for it to run with the credentials it keeps —
  and refuses a push that would send a commit holding one — asking the
  destination what it has, not trusting tracking refs, through the same
  jailed git the push uses, since reaching a remote can run a program. A
  repository nested in the workspace, or a submodule, is checked as the
  workspace's own is — every path its history holds, named as the
  workspace names it — and its store hidden, and its config frozen, the
  same way; every file a git config includes is frozen too, one not there
  yet made empty first — and runs
  no hook and none of the global or system git or ssh configuration there,
  since a command could rewrite those and git would run what they name with
  the history in view — and so is
  a hard link to any of them, under whatever name. Each command gets its own process namespace and no
  capabilities, and a local-only worker's commands get no network and no
  Unix sockets, which would reach host daemons such as Docker's. A symlink
  whose name is covered hides what it leads to, a whole directory included.
  Tool calls wait while a command runs, and a command for the tool calls in
  progress, and a tool call checks its path again once its turn comes, so no
  command can swap a path a tool has checked for a symlink before the tool
  opens it.
  On macOS, `sandbox-exec` denies the same paths, and a local-only worker
  cannot run commands: nothing there stops such a command from
  hard-linking a file from outside the workspace in and writing to it, or
  from leaving a child running that writes after it ends. Where neither
  jailer works (Windows, or a Linux without working bubblewrap), `shell`
  and `run_code` are refused, since taking the keys out of a command's
  environment leaves the files on disk readable; `tools.processJail: "off"`
  runs them anyway. There the `git` tool still runs, with the provider keys
  taken out of its environment and no configuration that can start a
  program, since one would run outside any jail: git reads no global or
  system file (the words in them — line endings, your name — are passed on,
  and a filter they define is marked required, so a file that needs it is
  not added unfiltered), a repository whose own configuration names a
  program (a diff or merge driver, a filter, a credential helper, an ssh
  command) is refused with the setting named, and a commit your
  configuration would sign is not made. Pushing over HTTPS then has no
  credential helper, and ssh reads no `~/.ssh/config`. Agents' file tools
  can no longer change anything in `.git`, where git's configuration lives,
  under any name. `tools.processJail`: `auto` (default), `bwrap`,
  `sandbox-exec` — that jailer or no commands — or `off`.
- **The code index's database is protected wherever it is.** Only its
  default place was, so with `codeIndex.dbPath` set the file tools and
  commands could read the indexed text, deleted chunks included. The
  configured file and its journals are now protected too — a relative
  `dbPath` is the workspace's, where it was opened relative to the process —
  in git as well:
  its blob hides the git store from commands, and a push that would send
  it is refused — and a hard link
  to any protected file is protected like the file — by the file tools,
  commands and the code index alike. So are the run checkpoints in
  `.cascade/resume/`, which hold earlier prompts and outputs, and a write
  through a symlink whose target, outside the workspace, does not exist yet
  is refused like any other write outside it.
- **A private model is one whose endpoint is private.** `forceLocal` chose
  any model marked `isLocal` — which means it costs $0 — so an
  OpenAI-compatible server on a public host configured with `local: true`,
  or an Ollama pointed at someone else's machine, was sent local-only
  subtasks. It is now judged by the endpoint's host: this machine, an IPv4
  or IPv6 private range, or a `.local` name. A bare name like `ollama` does
  not count by itself — a resolver's search domain or a hosts entry can send
  it anywhere — so a provider reached that way (a compose service, a private
  DNS zone) is declared with `privateNetwork: true`.
- **Commands see git's configuration without its credentials.** A token in a
  remote's URL, or an `http.extraHeader`, was readable to every command, and
  what a command prints goes to the model. On Linux a command now sees a copy
  with the user part of each URL and every secret-named key taken out; on
  macOS, where there is no mount to put the copy in place, a configuration
  holding one is not readable to commands at all. The `git` tool keeps the
  real file to push and pull with.
- **The jail hides what it cannot look into.** A folder in the workspace that
  can be entered but not listed is hidden whole, a bare repository nested in
  the workspace has its store checked like any other, and a store git cannot
  locate (a malformed config) is hidden rather than left in view. A policy
  file such as `.cascadeignore` that a command creates where there was none is
  removed when the command ends.
- **T1 no longer falls back to the world-state log with `privacy.paths`
  rules**, whose entries say nothing of the files they came from; an
  agent-written tool's `fetch` reads at most its limit of a response rather
  than the whole of it; and a worker's approval request is withdrawn when its
  run is cancelled.
- **More that reached a command or an agent-written tool is closed off.**
  An environment variable holding a configured provider key anywhere in its
  value (`Bearer <key>`, a URL) is taken out of a command's environment, not
  only one that is the key. The `git` tool refuses a push naming the program
  to run at the other end (`--receive-pack`, `--exec`, however abbreviated),
  which for a remote on this machine git runs here. A symlink on the way to
  a git config file that a command replaces is put back when the command
  ends, and the `git` tool no longer runs while a shell or `run_code`
  command does, so it never reads one put there meanwhile. An agent-written
  tool makes at most 100 calls to tools and `fetch` in a run, 4 at a time,
  and is stopped as soon as its run is cancelled.
- **What fails is refused, not passed over.** A `.cascadeignore` that is
  there but cannot be read stops Cascade starting rather than reading as
  none; a git configuration including more than 1,000 files refuses commands
  rather than leave the rest writable (every include is followed, where 64
  files were); and a Python artifact is checked by compiling it in memory, so
  the check leaves no `__pycache__` behind for a local-only file.
- **No tool runs past the approval it needs.** An agent-written tool's
  `callTool` asks about every tool the registry's approval policy covers —
  `tools.requireApprovalFor` included — not only those marked dangerous. A
  failed tool call's fallback no longer turns a tool that needs no approval
  (a read) into one that does (a write), and the tool a fallback or a
  synthesized replacement runs is validated and asked about as itself.
  Checking an artifact never runs a compiler the workspace supplies: no
  `npx tsc` (which prefers a workspace's `node_modules/.bin/tsc`, or fetches
  one) — Cascade's own TypeScript, when it has one — and Python only from a
  PATH entry outside the workspace, run isolated. The workspace gate treats
  markers it cannot list as an error and a lock it cannot read as held,
  where both read as nobody there.
- **What can't be checked or put back now stops work rather than slipping
  by.** Commands are refused when the workspace folder itself can't be
  listed; a `.cascadeignore` or git-config symlink a command changed that
  can't be put back keeps every command and git call from running — in later
  runs too — until it is; and an old `.cascade/` entry that can't be moved
  stops Cascade starting rather than being shadowed by fresh state. A name
  that is `.cascadeignore` on a case-insensitive filesystem (`.CASCADEIGNORE`,
  `.cascadeignore.`) can't be written either. The workspace gate's lock is
  removed at the end only while it is still this process's, a call waiting
  for its turn gives up when its run is cancelled, a call naming a local-only
  file makes the subtask local-only before its approval is asked (so the
  request skips the tier models), and facts learned after a command or
  another tool whose reads aren't seen record their sources as unknown.
- **Fewer ways around the jail and the privacy rules.** Container daemons'
  sockets (Docker, Podman, containerd, CRI-O, LXD, BuildKit) are hidden from
  a cloud worker's commands, which could otherwise have a daemon mount the
  host for them. The `git` tool refuses to push to a repository on this
  machine that has receive hooks, which would run with the credentials it
  keeps. Every tool is refused once the workspace folder has been moved or
  replaced — by a symlink to `/`, say — since the run started. A protected
  or local-only name that is a symlink covers the file it leads to under its
  other names too, and a file with several names counts as protected when a
  folder could not be searched for them. An agent-written tool's call
  naming a local-only file makes the subtask local-only before approval is
  asked. Artifact checks run Python only from a folder this user cannot
  write to. Marks a local-only command made that cannot be saved keep other
  Cascade processes out of the workspace until they are — and refuse them,
  naming the files, should this process end first. Symlinks are no longer
  carried out of an old `.cascade/` into the state folder, where a relative
  one would lead somewhere else.
- **Programs Cascade starts come from folders commands can't write to.**
  bubblewrap, ripgrep and the jail's own git calls, which run outside any
  jail, and the `git` tool's git with everything it starts (ssh, gpg, a
  credential helper), are taken only from PATH folders this user can't
  write to — as root, only the system's program folders — so a command
  can't leave its own `git` or `bwrap` in `~/.local/bin` for the next call.
  The `git` tool checks a repository's own configuration as it does without
  a jail — naming no program — when that configuration was made or changed
  since Cascade first saw it other than by the tool itself, as a repository
  a command creates is; it refuses `git push --signed`; a push to a local
  repository looks for receive hooks under a relative `core.hooksPath` in
  its git directory, where they run. Commands no longer see a protected file
  inside a symlinked folder outside the workspace (`.env` in `shared/`). A
  local-only write's mark stays unless the file's contents are unchanged,
  not just its times, which some filesystems keep to the second.
- **Commands reach less of the machine, and fail closed where they can't be
  checked.** Run as root, a command sees the system read-only apart from the
  workspace, the temporary folders and the home folder, since root could
  otherwise rewrite the programs Cascade itself runs; on macOS, Cascade run
  as root runs no commands. Commands other than the `git` tool's no longer
  reach the session's D-Bus, systemd's sockets (`systemd-run --user` would
  start a program outside the jail) or the ssh and gpg agents. When a hidden
  folder can't be read through, every other file in the workspace with
  several names is hidden too, bar installed packages. An agent-written tool
  can't call another one or itself, and each of its approval requests gets
  its own id. A TypeScript artifact is checked on its own, without the files
  it imports, so the errors the model sees quote nothing it wasn't allowed
  to read. A project moved on its disk whose old state can't be looked for
  or moved stops opening rather than start afresh and leave it behind.
- **Commands run one at a time in a workspace**, across processes too: the
  jail takes what it puts back when a command ends as it finds it when the
  command starts, which a command already running could have swapped. A
  hard link in the workspace to one of Cascade's own files (the keys, a
  project's state) is protected as that file. Without a jailer, a `git`
  call that changes `.cascadeignore` (a checkout of an older commit) has
  the change undone and fails saying so. The filter that keeps local-only
  commands off Unix sockets is kept in the project's state folder, out of
  every command's reach, and written again whenever it isn't the filter.
  `cascade index` reads each file in the workspace gate across processes,
  privacy rules or not. A rule naming a path inside `node_modules` hides it
  from commands too.

## 0.82.0 - 2026-09-22

### Added
- **Benchmark data now covers every modality, not just text.** Cascade's
  routing scope is expanding to orchestrate every kind of model on the
  market, so the weekly benchmark refresh now also ingests vision/multimodal
  understanding, image generation, video generation, speech-to-text,
  text-to-speech, music generation, embeddings, and reranking — 13 new source
  files, 8 modalities, real published numbers for 100+ models. It lives in a
  new, additive `modalities` section of `benchmark-data.json` (nothing about
  `families`/`TaskType`/`benchmarkScore01` changed, so this ships ahead of the
  router actually routing non-text requests on it).
- **A second, source-appropriate normalization method.** Different sources
  benchmark differently, and non-text sources have no shared unit at all (an
  Elo, a Word Error Rate, an nDCG@10) and no established floor/ceiling to
  calibrate against the way SWE-bench's ~75% frontier ceiling does for code.
  `scripts/benchmarks/modality-aggregate.mjs` normalizes each modality source
  by **percentile rank within that source's own model set** instead of a
  fixed band, then aggregates across sources with the same conservative
  (lowest-value, outlier-dropping `robust` mode) policy as the text pipeline.
  See "Non-text modalities" in `docs/benchmark-aggregation.md`.
- **Documents are limited by size, not cut through their text.** Uploads now
  carry a per-plan byte limit — `PlanLimits.documentBytes`, 5 MB on free and
  10 MB on pro — enforced at upload beside the quotas that already live there,
  and the refusal names the plan and what lifts it.

### Changed
- `scripts/refresh-benchmarks.mjs` now aggregates the text and modality
  source pipelines in the same pass and writes both sections only when either
  actually changed, so a quiet week still produces a no-op diff.

### Fixed
- **A document's text is no longer destroyed at ingestion.** Extraction cut
  every file at 200,000 characters and persisted only the trimmed text, in
  front of the retrieval layer that sizes documents against the run's real
  context window. The original bytes were on disk the whole time, unread.
- **The no-embeddings-key path reports what it actually did.** It told you the
  full text was included, which it could only claim because ingestion had
  already truncated the file. Each document now gets an equal share of the
  run's real document budget and the notice carries real character counts.
- **`CascadeIgnore.getPatterns()` no longer reads the `ignore` library's
  private internals.** That field stopped being an array in ignore 7, turning
  the getter into a TypeError. It reports the patterns it was given instead,
  and `src/config/ignore.ts` has tests now.
- **The SSRF guard's connection pinning is verified.** `safeFetch` passes
  undici's dispatcher — the thing that closes the DNS-rebinding gap by
  validating inside the lookup the socket uses — through a cast, and had no
  tests at all. Nine now cover it, including that the agent reaches `fetch` on
  every redirect hop.

### Security
- **33 advisories down to 25, and one of two criticals cleared.** `express`
  4.22.3 lifts `qs` past the array-limit bypass and the isBuffer denial of
  service; `@anthropic-ai/sdk` 0.125 closes the insecure-default file
  permissions on the local filesystem memory tool; `vitest` 5 and `vite` 8
  close the Vitest UI arbitrary file read and execute, the `@vitest/mocker`
  path traversal, and vite's optimized-deps `.map` traversal. The remaining
  critical is node-tar, reached through electron-builder's toolchain.
- **Two dependencies removed rather than upgraded.** `conf` and `marked` were
  declared at the root and imported nowhere, in no source tree and in no
  built bundle. The declarations are gone.

## 0.81.0 - 2026-09-15

### Added
- **Cascade can ask instead of guessing.** A model with no way to ask has one
  move when a request is ambiguous: guess, and present the guess as though it
  were the request. `ask_user` gives it the other move — a short questionnaire,
  rendered as controls rather than typed into the chat, because prose comes
  back as prose and has to be parsed into a decision by the thing that asked.
  Several questions are asked together: ambiguity arrives in clusters, and the
  same questions one per turn read as an interrogation. A question can never
  park a run — if nobody is watching, if the run is unattended or autonomous,
  if you press Stop, or if two minutes pass, the model is told to proceed on
  its best reading and to say which assumption it made. "Skip, decide for me"
  says that deliberately, so declining does not mean waiting out the gate. The
  form shows how long is left, and says what is LEFT rather than starting over
  when a question is inherited by a page that reconnected, so a considered
  answer is not typed into a questionnaire that has already expired.

- **A Browser control beside Web, named for what it does.** The hosted browser
  was reachable two ways and neither was discoverable: turn the web toggle off
  so the model has nothing cheaper to answer with, or type `browser_control`
  into the prompt. Reaching the internet is now one decision with three
  outcomes — read pages as text, drive a real one, or neither. The control is
  absent rather than disabled where no provider is configured, because the
  capability does not exist until an operator supplies an endpoint.

  **This changes when a browser can be opened.** An operator configuring a
  provider is now necessary but no longer sufficient: a turn has to ask for the
  browser before `browser_control` is registered or any session is allocated.
  Every session is billed, so reaching one should be something a person chose
  rather than something a model reached for — and a capability that cannot be
  gated cannot be metered. With the control off the tool is not refused at call
  time, it is absent, and the model never sees a capability it was not given.

  **A Steel deployment now needs a credential to advertise a browser.** Setting
  `REMOTE_BROWSER_PROVIDER=steel` with no URL falls back to the hosted API, and
  with no API key that endpoint refuses the first request — so the control
  appeared and then failed on authentication. A self-hosted Steel given its own
  URL is unaffected and still needs no key: only the hosted fallback is refused,
  because requiring one for an endpoint the operator typed would break a working
  deployment to guard a default.

### Changed
- **The permission prompt looks like the rest of Cascade.** It was the one
  surface built from inline styles and hardcoded hex, and those were dark-theme
  colours written literally — so the most consequential thing the UI ever asks
  rendered as a muddy brown box in the light theme and could not follow a
  palette change. Rebuilt on the design tokens, with Deny in `danger` rather
  than sharing a border colour with Allow, and moved away from "Allow for this
  run", which sat a mis-click from it.

- **`SteelProvider.endSession` now rejects when a release fails**, where it
  previously resolved silently. A release that never happened leaves a billed
  browser running until the provider reaps it, and both layers discarded that
  fact — so a leak and a clean handback were the same event to everything
  above them. The guarantee that a failed release must not fail the run is
  unchanged; it now lives in the caller, which catches and reports. Embedders
  calling the provider directly will see a rejection where they saw a silent
  resolve.

### Fixed
- **The live view comes back if you lose the panel.** A browser was advertised
  only when it was created, once per run, and nothing re-announced it — so a
  panel that went away stayed away for the life of the run, taking Stop and
  Take control with it while the agent went on driving a page nobody could see
  or halt. Reported from the field: the panel appeared on the first browser
  action, was dismissed, and never returned.

- **A parked section survives a reload, and no longer hides behind another.**
  A section that stops and asks for a decision starts a five-minute timer the
  moment it asks. Two things quietly spent that timer for you. Reloading the
  page lost the prompt while the server kept the run — nothing replayed it, so
  there was no way to answer and the section failed when the clock ran out. And
  a Complex wave dispatches sections concurrently, so several can be parked at
  once, but only the first was shown and the rest were counted: they were not
  waiting their turn, they were expiring unseen while you worked through the one
  on top. Every parked section is now shown, in one window, each with its own
  deadline and its own controls; and a reload gets them back with the time they
  have actually got left rather than a fresh five minutes.

- **An escalation can no longer be parked by whoever was told about it.** When
  a section's review timed out, the announcement went out before the gate
  settled — so a listener that threw (a logging sink, a telemetry exporter)
  unwound the timer before the section was released, leaving it waiting on a
  one-shot timer that had already fired and holding its worker until teardown.
  Being a timer callback, the same throw had no caller to unwind into and
  surfaced as an uncaught exception. The gate now settles first and the
  announcement cannot take it down.

- **A provider session that could not be handed back now says so**, with the
  session id the provider's own dashboard is keyed by. Two sessions in the
  field ended at exactly five minutes — the provider's default timeout, not a
  release — and nothing anywhere recorded whether a release had been attempted
  or had failed. That ceiling is now read from the provider and named in the
  failure itself — "the provider reaps it 5m after creation" rather than an
  open-ended "until it times out" — so the report says how long the leak costs
  money instead of only that it does. It cannot be set:
  Steel's create API accepts no timeout field, and an option feeding a field
  the API ignores would look like control while changing nothing.

- **One chat's work no longer speaks for another's.** A hosted connection can
  carry several runs at once — a reconnect hands a dropped page's run back, a
  duplicated tab inherits one while starting its own — and almost everything
  addressed those runs by their *conversation*, which is not the same thing:
  two runs can share one chat. So Stop aborted every run on the connection and
  the background one acked with its partial output as though that were its
  answer; a second run's tokens were appended to the first's reply a token at a
  time, splicing two answers into one bubble; and a run ending settled the
  approvals, questionnaires and parked sections its sibling was still blocked
  on. Runs are now addressed by identity rather than by chat: Stop names the
  runs it means, tokens are attributed or dropped rather than guessed at, and a
  chat's gates wait for its last run to finish.

- **The "this input is too large" confirm survives a reload, and cannot expire
  behind another one.** That gate proceeds on its own after two minutes, on
  purpose — the feature is opt-in and the budget cap is the real guardrail — so
  a question nobody could answer was not a missing dialog but a compaction
  billed without consent. A reload lost it entirely, with nothing to replay it;
  and when two runs asked at once only the first was shown while the second's
  timer ran down unseen. The question now comes back after a reload with the
  run it belongs to, every pending one is shown rather than queued, and
  answering one no longer takes its sibling's away.

## 0.80.0 - 2026-09-08

### Added
- **You can see the hosted browser now, whoever is hosting it.** Watching used
  to depend on the provider issuing a viewer URL, so a bare CDP endpoint — the
  configuration anyone self-hosting is most likely to have — got a Stop button
  and an apology. The page is now streamed from the browser itself over CDP, as
  adaptive JPEG frames: Chrome sends one when the page actually changes rather
  than on a clock, so an idle page costs nothing and there is no media pipeline
  running inside the deployment. Nothing is encoded until somebody opens the
  panel, and it stops when they close it — an unwatched run does not pay to
  render frames nobody sees. Frames go to the run's own socket and nowhere
  else: a picture of a half-filled form is exactly as sensitive as the
  live-view URL it replaces.

- **You can take the browser off the agent, use it, and give it back.**
  Watching left a run stuck the moment the agent reached a login, a captcha or
  a consent dialog only a person could answer, with Stop — throwing the whole
  session away — as the only control. **Take control** hands the page over
  properly: the user becomes a holder of the same lease the agent's workers
  queue on, so control is exclusive rather than concurrent. That is the
  difference from a provider's interactive viewer, whose input goes straight to
  the session without passing through any lease, and which stays switched off
  for exactly that reason.

  It waits before it says yes. An action already inside Playwright cannot be
  interrupted — a click waits for its element to become actionable and then
  clicks — so control is granted only once that has settled. Afterwards the
  agent's next call is refused rather than queued: a worker parked behind a
  person acts the moment they look away, on a page they have since changed.

  The hold lapses after two minutes without input, because a person has no
  terminal signal — no worker end, no run completion — and an abandoned
  takeover holds a billed session that, at the default of one, blocks every
  other run on the deployment. Each thing the user does extends it.

  **Hide the page** suspends the picture without giving control back, for
  signing in: the password is dots, but the manager's dropdown, a one-time code
  and the confirmation page afterwards are not. And Stop still takes the
  browser from everyone, the user included — a handoff must not turn the kill
  switch into one that only stops the agent.

## 0.79.0 - 2026-09-03

### Added
- **Browser control on the web surface, through a browser you point it at.**
  The desktop drives the Chromium you are signed into and can watch. A hosted
  deployment has neither, so it connects to a remote browser over CDP instead
  of running one in the container — which would be an SSRF engine (a page's own
  JavaScript issues requests no URL check ever sees, from inside the trust
  boundary) and would cost 200–400 MB per session against tiers that start at
  512 MB.

  Two adapters. A **generic CDP endpoint** is the important one: a `ws://` URL
  and nothing else, covering a self-hosted Steel, a Browserless container, or a
  bare `chromium --remote-debugging-port`, with no vendor account and no
  dependency on anyone's API staying stable. **Steel** is the branded one,
  because a real create/release lifecycle and a separate live-view URL exercise
  the parts of the seam a bare URL does not.

  **You can watch it work, and take it away.** The live session is embedded in
  the chat and Stop withdraws the browser without stopping the run. The frame is
  watch-only, deliberately: input there would reach the session over the
  provider's own channel rather than through the lease that decides who may
  drive the page, so "taking over" would mean driving it at the same time as the
  agent, not instead of it. That panel does for the web what the
  desktop's on-screen requirement does there: it is what makes the kill switch
  mean something. A provider with no live view is a weaker configuration and
  says so rather than showing an empty box.

  A hosted deployment turns it on with `REMOTE_BROWSER_PROVIDER` (`cdp` or
  `steel`), `REMOTE_BROWSER_URL`, and — for Steel — `REMOTE_BROWSER_API_KEY`.
  Operator configuration only, with no field on the run request: the value is a
  URL the *server* connects to, so accepting one from a caller would aim that
  connection at the deployment's own network.

  Absent by default — no provider, no capability, nothing to switch off. One
  session at a time unless raised (`REMOTE_BROWSER_MAX_SESSIONS`), because every
  session is billed and a wave of workers each opening their own is a cost
  nobody chose. The API key is
  never echoed back in any settings response, and the live-view URL is treated
  as the bearer capability it is: it goes to the run's owner and is never
  persisted or logged.

  The remote browser is signed into nothing, which is the honest limit of this
  surface: it is for public-web work, and the desktop remains the place for
  anything authenticated.

### Fixed
- **A dangerous-action prompt that outlived the decision it was asking for.**
  The orchestrator times an unanswered approval out after ten minutes, denies
  it, and carries on; the hosted chat was never told, so the buttons stayed on
  screen for the rest of the run and pressing one changed nothing. The prompt
  now goes away when the window closes.
- **One tenant's browsing state reaching the next on a shared endpoint.** A
  hosted run took the browser's existing context and the page left in it, so
  the run that came after inherited the previous one's page, cookies and local
  storage — a different person, on a shared deployment. The one-session cap
  prevented two runs overlapping there; it did nothing about the run after. A
  run on an endpoint it does not own now gets a context of its own and destroys
  it on the way out. Providers that hand out a browser per session are
  unaffected, and deliberately so: their default context is the one the live
  view shows.
- **A regular expression that could stall on a long URL.** Stripping trailing
  slashes from a configured endpoint used a pattern that backtracks
  quadratically — 32 seconds on a 200,000-character input, against effectively
  nothing for the replacement. Found by CodeQL.

## 0.78.0 - 2026-09-02

### Added
- **The agent can act on the page you have open** (`browser_control`, desktop
  only). Navigate, click, fill a field, press a key, wait for an element,
  extract text — in the built-in browser you are already signed into, not a
  headless copy with an empty cookie jar. Off by default behind a new Settings
  toggle (**Agent browser control**); every run still goes through the approval
  chain, and the browser panel carries a Stop control that halts the acting run
  without turning the feature off.

  The Browser tab shows a banner and a **Stop** control while a run is acting,
  shipped alongside the toggle rather than a release later: a user who can turn
  the capability on has to be able to see it working and halt it.

  It only acts while the browser is **watchable** — on screen, in a live window
  that is neither minimized nor hidden to the tray, and it stops the moment that
  stops being true, including part-way through a page load. Hiding the panel does not
  destroy the view, so without that gate the agent could click and type in an
  authenticated page nobody was watching. An action waits briefly for the panel
  to come back rather than refusing outright, because the approval modal for the
  action itself hides it. Stop is scoped to the run the user was watching, not
  to the process; and Stop, disabling the feature, losing sight of the browser,
  or cancelling the run all abort an action already in flight, including a
  navigation still loading. The Stop control stays available between a run's
  actions, not only while one is executing, and retires when the run ends.

  **The browser is leased to one worker for a whole sequence, and everyone else
  queues.** Serializing individual actions was not enough: a worker doing
  navigate → fill → click released the page between each step, so a sibling
  could navigate away in the gap and the fill landed on the wrong page. Every
  action was serialized and the sequence was still corrupted. The lease is
  keyed by worker rather than by run — every T3 worker in a run passes the same
  task id, so a run-keyed lease handed the same lease to all of them at once —
  and it is released by the worker's own terminal path, not by a timer. Earlier
  versions released after 15s, then 5 minutes, of idleness; but that gap is
  where the worker is back at the model choosing its next step — or waiting on
  a human approval, which allows 10 minutes by default — so any fixed bound
  handed the browser away mid-sequence and recreated the corruption it was
  meant to prevent. Where the host reports worker lifecycles, no timer decides
  ownership at all. Workers that
  arrive while it is held wait their turn instead of being told "another action
  is running", which is a refusal a model can only answer by retrying blind.
  The banner says how many are waiting, since a queue nobody can see looks
  exactly like a hung action; Stop clears the queue as well as the step on
  screen; and a run that is stopped or ends gives the browser up at once rather
  than sitting on it for the rest of the idle window.

  **A queued action will not run on a page it was not prepared for.** Approval
  happens in the worker, before the tool runs, so an action can be approved for
  one page, wait its turn, and arrive at a different one — the holder is
  deliberately free to navigate during its own sequence. On a signed-in site
  the same selector can be a different button doing something else entirely, so
  a page-relative action whose document changed while it waited is refused and
  the model is told to look again.

  Run-end cleanup carries the Cascade **task id** rather than the chat session
  id, and a run announces that id when it STARTS rather than only on success —
  a run that throws is exactly the one whose browser lease needs releasing, and
  a caller that learned the id from the result could only name the run before
  it. They are different things — one conversation holds many runs — and it is
  the task id that reaches tools, so passing the session id meant cleanup
  matched nothing: a finished run kept its Stop control armed and held its
  browser lease until the ceiling expired.

  Unattended runs are refused outright, in whichever order the host wires
  things up. A scheduled task auto-approves every tool because nobody is there
  to ask, which disqualifies it from one whose safety rests on a person
  watching — so `runScheduledTask` declares itself unattended, and declaring it
  revokes an already-registered tool rather than only refusing the next
  registration. Enforced when the tool RUNS, so a caller holding its own
  reference is refused too; the guarantee no longer depends on the scheduler
  calling two methods in the lucky order.

  Every browser-module gate derived from settings is pushed by one helper that
  both settings writers call. The desktop panel writes through an IPC handler
  and the dashboard through a socket, and a gate wired into only one of them
  does nothing on the other — which happened twice, to the control toggle and
  then to the approval-wait ceiling.

  An action approved by the user is no longer failed by a second approval
  queued behind it. The browser panel hides while any approval is pending, so
  the wait is bounded by the approval window rather than by a fixed ceiling
  shorter than it — 120s against an `approvalTimeoutMs` that defaults to 600s
  meant spending three minutes on the next prompt killed the action already
  said yes to.

  Deliberately separate from the existing `browser` tool, which drives a
  throwaway Playwright Chromium. Most pages worth automating are behind a login
  a fresh headless session does not have — and the desktop already runs a
  Chromium the user is signed into. Registration is host-supplied, so the tool
  does not exist in the CLI or a hosted run rather than being present and
  always failing.

## 0.77.0 - 2026-09-01

### Security
- **Dependency refresh, lockfile only.** `undici` 6.27.0 → 6.28.0 (an upstream
  security release), plus `ws`, `mermaid`, `body-parser`, `brace-expansion`,
  `fast-uri`, `ip-address`, `js-yaml`, `shell-quote` and `socket.io-parser`.
  No `package.json` changed: every one of these was already permitted by the
  range the project declares, and only the resolved version in the lockfile was
  behind. Vite and Electron are deliberately excluded — both are majors and both
  need their own change, Electron especially, since the desktop build rebuilds
  `better-sqlite3` and `node-pty` against its ABI.

- **Dependabot is configured** (`.github/dependabot.yml`). With no config it put
  all 18 updates in one pull request, welding routine security patches to six
  major versions of Electron — and that PR could not even install, because the
  Vite major pulls in the `@rolldown/*` family and the generated lockfile was
  missing every one of those entries. Patch and minor updates are grouped now;
  majors arrive one PR each, where they can be looked at properly.
- **NAT64 `64:ff9b:1::/48` decodes to the right IPv4 address.** RFC 6052 splits
  the embedded address across bits 48-63 and 72-87 for the /48 local-use prefix,
  not into the last 32 bits as for the well-known /96. Reading the wrong groups
  yielded `0.0.0.0`, which counts as private — so it blocked every IPv4-only
  destination on a /48 DNS64 deployment rather than letting anything through.
  A `64:ff9b` address in no decodable layout is now refused rather than guessed at.
- **IPv6 addresses that carry an IPv4 address are blocked.** `http://[::ffff:127.0.0.1]/`
  reached loopback, and `http://[::ffff:169.254.169.254]/` reached the cloud
  metadata endpoint. The mapped-address check only recognised the dotted
  spelling, and `new URL()` canonicalises every one of these to hex before the
  guard sees it — so on a real URL that check never ran. A literal IP also
  needs no DNS, so the connect-time guard does not apply either. IPv6 is now
  expanded to its eight groups and judged by any IPv4 address it embeds:
  IPv4-mapped, IPv4-compatible, NAT64 (`64:ff9b::/96`) and 6to4 (`2002::/16`).
  Public IPv6 is unaffected, mapped-public (`::ffff:8.8.8.8`) included.
- **`safeFetch` now re-checks the address at connect time, closing a DNS
  rebinding window.** It resolved the hostname to decide whether to proceed and
  then let `fetch` resolve it again to open the socket — two independent
  lookups, so a name whose DNS an attacker controls could answer publicly for
  the check and with `127.0.0.1` or `169.254.169.254` for the connection. No
  amount of strictness in a pre-flight lookup can see that happen. Validation
  now runs inside the resolution the connection itself uses, so the address
  that passes is the address the socket goes to. Applies to every `safeFetch`
  caller — `web_fetch` and the dynamic tool-creator as well as the hosted
  search backend. `CASCADE_ALLOW_LOCAL_FETCH=1` still opts out.
- **A hosted SearXNG URL now goes through the SSRF guard.** `web_fetch` has
  always routed through `safeFetch`, which rejects loopback, link-local and
  private addresses and re-checks every redirect hop; `web_search` did not, and
  on the hosted server that URL arrives in the request body. Guarded there via a
  new `tools.webSearch.guardSearxngUrl`, and left off for CLI and desktop runs,
  where the URL is the machine owner's own config and a self-hosted SearXNG
  legitimately lives on a private address.

### Fixed
- **Hosted runs ignored the search backend you configured.** The SearXNG URL,
  Brave key and Tavily key were written to a top-level `webSearch` key that
  nothing reads — every reader goes through `tools.webSearch`, and the config
  passes through `CascadeConfigSchema.parse()`, which strips keys the schema
  does not declare. So the setting was deleted on its way into a run and every
  hosted search silently fell back to the keyless DuckDuckGo scraper. It
  type-checked throughout because the key was contributed by a spread, which
  TypeScript does not excess-property-check.
- **Screenshots are written under `.cascade/screenshots/`.** They landed in the
  workspace root, which is normally a git checkout — so ordinary browser use
  left untracked PNGs behind and they accumulated. `.gitignore` already covers
  `.cascade/`.
- **Screenshots no longer overwrite each other.** The filename came from
  `Date.now()` alone, and T3 workers run concurrently against one shared
  registry and workspace — two screenshots in the same millisecond resolved to
  the same path, so one silently replaced the other and both workers were told
  to inspect the survivor. The path returned is also absolute now:
  `image_analyze` reads with a bare `fs.readFile` and never consults its own
  workspace root, so a relative path resolved against `process.cwd()` and
  failed wherever that is not the workspace — every hosted run, every SDK
  embedder, and the desktop app.
- **Browser screenshots are readable again.** The `browser` tool returned the
  PNG inline as a `data:image/png;base64,…` string. A tool result is plain
  text, and nothing converts a data URI into an image content block, so the one
  action needing a vision model was the one no model could see — several
  hundred KB of base64 spent as context tokens saying nothing. Screenshots are
  written into the workspace now and the path returned.
- **The `browser` tool no longer advertises a restriction it never enforced.**
  Its description and two README entries claimed vision- or multimodal-only;
  the only gate that has ever existed is `tools.browserEnabled`.

## 0.76.0 - 2026-08-27

### Added
- **PowerPoint decks animate.** `pptxgenjs` has no timeline at all — no
  `p:timing`, no `p:transition` anywhere in its output — so every generated
  deck appeared flat, all at once, on every slide. The rendered package now
  gets a real OOXML timeline written into it: a slide transition, and each
  slide's elements entering in reading order. Decks animate by default; a first
  line of `animation: none`, or e.g.
  `animation: transition=push entrance=fly advance=auto duration=300`, tunes or
  disables it. Unknown values and malformed durations are ignored rather than
  written into the XML, because PowerPoint treats a bad timing tree as a
  corrupt file rather than a bad animation. `entrance=fly` renders as a fly:
  the preset id only labels an effect in PowerPoint's UI while the filter is
  what draws it, and this asked for a wipe under the Fly In name, so the shape
  was revealed in place instead of moving onto the slide.


### Fixed
- **A failed review printed a wall of text instead of saying what was wrong.**
  The reviewer answered in prose and that prose went into `currentAction`, a
  one-line status field. Most surfaces truncate it — the CLI at 38 to 80
  characters, the run drawer with a CSS clamp — but the web chat's status
  button renders its label unclamped, so a 780-character verdict appeared as a
  paragraph beside a chevron sized for a sentence. Clamping it there would only
  have hidden the one explanation of why the run was repeating itself. The
  reviewer now returns a verdict: a short summary for the status line and the
  gaps as data, each naming the sections it applies to. The web chat shows them
  as a card; the correction pass still receives the full detail. A reviewer that
  ignores the format and answers in prose degrades to a first-sentence summary
  plus one gap, rather than back to a paragraph on the status line. The summary
  leads that status line on every surface, so the CLI, the local dashboard and
  the desktop run drawer — none of which render the card — still say what was
  wrong and not merely that something was. A rejection is also cleared when the
  correction loop stops without resolving it — the pass limit running out, or a
  corrective pass that made no progress — so the card no longer says
  “replanning” over a run that has moved on to compiling. Section attribution
  keeps titles intact: one called "Research and Development" is no longer reported as two
  sections, and one called "All Hands Migration" is no longer read as the
  "all" wildcard and stripped of its attribution.

- **A table in a slide came out as literal `|---|---|` text.** `parseSlide` had
  branches for headings, images, list items, quotes and chart fences, and none
  for a table row — so every row fell through to the bullet path. The same
  Markdown already produced a real table in `.docx`, because the block parser
  used by Word documents has always handled it. Slides now render a genuine
  PowerPoint table object, and both parsers share one scanner so they cannot
  drift apart again. Tables written without outer pipes (`Name | Score` over
  `--- | ---`) are recognised too, and a table too long for its slide is cut to
  fit with a count of the rows that did not make it, rather than running off
  the bottom edge where nothing showed they were missing — a count measured
  against the rows actually kept, since the "+N more rows" marker occupies one
  of the slots itself. A table also ends where the next block begins: Markdown
  needs no blank line before a heading or a list, so `## Notes | caveats`
  written straight after a table is a heading again rather than another row.
  Cells keep their inline markup, so `**Total**` is still bold in a Word table,
  and cell splitting reads backslash parity rather than asking whether the
  previous character was one, so `C:\\| next` is two cells with a literal
  backslash and `A \| B` stays one cell with a literal pipe. Tilde fences (`~~~`) are fences too, in both parsers and
  for `chart:` blocks — recognising only backticks left a `~~~` block's markers
  in the body while the table-shaped lines between them were lifted out as a
  real table. One definition of "what opens a fence" now backs both parsers and
  both `chart:` sites, including the up-to-three spaces of indentation Markdown
  permits — the block parser required column zero while the slide parser
  trimmed first, so the two disagreed about the same input.

- **An exhausted provider quota was retried for the rest of the run.** A spent
  billing quota and a 429 arrive as the same status, and the router's failover
  path told them apart with a regex that matched `/quota/` — so a dead wallet
  was treated as a rate limit and put on the 30s→300s backoff ladder, whose
  entire premise is that the condition clears by itself. It does not: the
  provider was re-enabled every window, called, and failed, over and over,
  never giving up. `provider-errors.ts` had classified the two apart from the
  start (`rate_limit` "eases with time"; `quota_exhausted` "does NOT ease") and
  nothing making a routing decision had ever asked it. It does now, and an
  exhausted quota or a dead key earns a verdict the clock cannot lift — only a
  call that actually succeeds, the next run starting, or the user clearing it,
  brings the provider back. The verdict also binds calls that were already
  bound to that provider, not just future selection. A dead key now fails over
  at all, where before it fell straight through to a raw error.

- **One Azure deployment's failure disabled every other Azure deployment.**
  Verdicts were keyed on the provider enum, but Azure supports several
  configured deployments across separate resources, each with its own endpoint
  and key. A quota or auth failure on one therefore made every healthy sibling
  ineligible as a fallback. Verdicts are now scoped to the RESOURCE that
  actually failed — deployments sharing an endpoint share a key, so they share
  the verdict, while a genuinely separate Azure account stays usable — and
  every selection path honours that scope, for ordinary rate limits as well as
  permanent ones.

- **A failed-over answer was credited to the model that never ran.** Callers
  reported the model they asked for, but the router fails over mid-call — and
  the hosted server persists that reported model onto the assistant message,
  where `/why` and thumbs feedback read it back. So a dead model got the credit
  (or the blame) for an answer a different model produced, and the
  model-performance history learned something untrue about both. `generate()`
  now reports which model actually served, and every tier call goes through a
  wrapper that adopts it, so a new call site cannot quietly reintroduce the
  mis-attribution.

- **A model your key merely lacks access to was retired for a week.** A
  model-scoped 403 was recorded in the durable dead-model store, which is meant
  for ids that genuinely do not exist. Granting the project access, or swapping
  in a key that already had it, left the model excluded across later runs and
  process restarts. It now fails over without writing anything durable.

- **A grading call could steal the answer's attribution.** Critics, self-tests
  and extractors run beside the answer, deliberately on a different model — the
  critic exists so a model is not marking its own work. They were updating the
  worker's serving model, so the subtask's output, its terminal status and the
  feedback history all named the grader rather than the model that wrote the
  answer.

- **A model under an ordinary backoff was still called directly.** A tier
  binding or an explicit per-call model resolves without consulting the
  selector, so the backoff every selection path respected did not apply to
  them. Such a call now moves to another model when one can serve, and only
  proceeds if nothing else can.

- **A worker queued behind a rate limiter still called a dead account.** The
  check that refuses a call to an exhausted credential ran when the model was
  resolved — before the tokens-per-minute bucket and the local-inference
  queue, either of which can hold a call for a refill interval or more. In a
  concurrent wave that is exactly when a sibling discovers the account is
  dead, so every worker already past the first check went on to submit. The
  check now also runs immediately before the request leaves, handing back the
  rate-limit capacity it had reserved.

- **A tool call could fail over to a model that has no tools.** The caller
  picks native-tool or text-tool mode from the original model and shapes the
  request around it, so a tool-less replacement leaves that request
  unanswerable — and the worker free to reply without doing the work. Failover
  now prefers a tool-capable model whenever the call carries tools.

- **A vision request could be answered by a model that never saw the image.**
  `selectVisionModel()` is the only path a vision-required call resolves
  through, and it checked provider availability directly instead of going
  through the usual model check — making it the one selection route that
  ignored a credential-scoped verdict. An image could therefore be sent to an
  account whose quota was already gone.

- **A provider's rate limit could be mistaken for its billing running out.**
  Google words an ordinary per-minute throttle as `Quota exceeded for quota
  metric 'Generate Content API requests per minute'` — a limit that clears in
  under a minute, described entirely in the vocabulary of a spent account. Any
  classification keyed on the word "quota" therefore wrote off a provider that
  was about to start working again. Rate-shaped wording (`per minute`, `per
  day`, `requests per`, `quota metric`) now reads as a rate limit, and only
  billing wording reaches `quota_exhausted`; an ambiguous "quota" breaks toward
  transient, since being wrong that way costs a retry rather than a provider.
  Retry metadata — `retryDelay`, a `Retry-After` header — settles it outright:
  nothing genuinely out of money tells you when to come back.

- **An Azure deployment you lack access to disabled the whole Azure provider.**
  Every HTTP 403 was read as a dead credential, including Azure's `The API
  deployment for this resource does not exist or you do not have access to it`
  — where the key is fine and every other deployment on the resource still
  works. A model- or deployment-scoped 403 is now classified as a model
  problem, leaving the provider usable.

- **One streaming call asked a dead account twice.** When a stream rejected,
  the router fell back to a non-streaming call — and the built-in OpenAI and
  Anthropic providers implement that by calling the streaming path again. An
  exhausted quota or a bad key was therefore hit twice per logical call, and
  doubled again across a concurrent worker wave. A systemic stream failure is
  now classified and handed straight to the failover path.

- **A model your key cannot use was thrown rather than routed around.** With
  a model-scoped 403 correctly classified as a model problem, the routing
  branch still only handled quota, auth and rate limits, so the run failed
  with a perfectly good alternative model sitting on the same key. It now
  fails over like any other unusable model.

- **Topping up an account did not win its traffic back.** Clearing the verdict
  at the run boundary made the provider selectable again, but a tier still
  bound to the fallback never consults the selector — so later runs kept
  charging the fallback account. Tiers repointed by a verdict are now restored
  when it is lifted.

- **A late failure from a finished run could condemn the next one.** A call
  admitted by one run can still be settling when the next begins; its verdict
  landed after the boundary reset and disabled the provider for a run that
  never saw the failure. Verdicts from a superseded run generation are now
  ignored, the same way the budget counters already ignore them.

- **A concurrent success could erase a newer "provider is out" verdict.** In a
  parallel wave, a call already at the provider can land after a sibling has
  come back with an exhausted quota. It was admitted while the account still
  looked fine, so it says nothing about the balance now — but it cleared the
  verdict anyway and sent the rest of the wave back to the dead credential. A
  success now clears a verdict only if the call started after that verdict
  existed.

- **Anthropic running out of credit was not detected at all.** The classifier
  matched `insufficient credit`, but Anthropic says `Your credit balance is too
  low`, so the one message that genuinely means "this account cannot pay" fell
  through as `unknown` — non-systemic, and therefore retried per subtask.

  When another configured provider can serve the tier, the run continues on it
  rather than dying — but that moves spend onto a different account, so it is
  announced once, naming the provider that stopped working and where the work
  went. When nothing else can serve it, the failure now carries the actionable
  message ("check the provider's billing page") instead of the bare vendor
  string, which said nothing about which account to go and look at.

- **A crashed CLI left the terminal unusable.** Ink puts stdin into raw mode to
  read keystrokes and hides the cursor, and undoes both when it unmounts
  cleanly. On a crash it never runs, and the exit handler restored the
  alternate screen but not the terminal mode — so the shell came back with no
  echo, no line editing and no working Enter, which reads as though a modifier
  key were stuck down rather than as a program that died. (`stty sane` or
  `reset` recovers a terminal already in that state.) The exit handler now
  hands stdin back out of raw mode and shows the cursor, which covers a normal
  quit, an uncaught exception and an unhandled rejection alike — `exit` fires
  for all three.

- **Gemini rejected every tool-using run after its first step.** Gemini's
  2.5-generation thinking models attach an opaque `thoughtSignature` to the
  part they request a function call on, and require it back, verbatim and in
  the same place, when that call is replayed as history. Cascade captured a
  tool call as `{id, name, input}` and rebuilt it bare, so the signature was
  discarded at the first opportunity and the *next* request came back
  `400 Bad Request … missing thought signature`. Plain conversation was
  unaffected — it never replays a call — which is why this looked like
  "difficult prompts fail" rather than a provider bug: every worker that
  reached for a tool died on its second step, taking the nodes that depended
  on it with it. The signature now rides on the normalized tool call and is
  returned exactly where it arrived; a model that signs nothing still sends
  byte-identical history.

- **A hosted run failed the nodes it had no way to complete.** On the cloud
  webapp the tool registry is an allowlist of `web_search` and `web_fetch` —
  shell, file and code tools are genuinely absent, not approval-gated — while
  T1 and T2 were asked, unconditionally, for acceptance criteria phrased as
  "file exists / contains X / command exits 0", with a worked example that ran
  `npm init` and asserted `package.json exists`. The planner obliged, so a
  difficult prompt produced sections like "Project Scaffolding" and subtasks
  like "Create Project Directory Structure". The deterministic rung of the
  verification ladder then stat'd those paths, graded the missing file as
  **failed** rather than undecidable, ran a correction round, failed the
  recheck, and escalated — discarding a finished answer. Because a worker whose
  dependency escalated returns `Blocked by failed dependency` immediately, one
  impossible subtask turned every node downstream of it red.

  Both halves are fixed. Planning is capability-aware: with no file tools the
  prompts ask for criteria a reviewer checks by *reading the answer*, leave
  `files` empty, and say outright that nothing on the run can touch the disk.
  Grading is capability-aware too: a file criterion on a run that could not
  have written one is `undecidable`, so it reaches the LLM grader — which
  judges the output — instead of being decided against the worker by `stat`.

  This is the third fix in this class and the first to cover this path.
  `shouldRequireArtifact()` has gated the *artifact* rung on tool presence
  since #151 (2026-07-21); the *acceptance* rung was added afterwards
  (2026-08-04) and never inherited the guard, and the two fixes since then
  patched the artifact side again. The capability question is now one exported
  predicate per rung, and the planners' spec text lives in one module both
  tiers render, so the pair cannot drift apart a fourth time.

- **A run died whenever its websocket blinked.** The server aborted every
  in-flight run on `disconnect`, which Socket.IO fires on a missed heartbeat or
  a proxy idle-timeout as readily as on a closed tab — and a missed heartbeat is
  exactly what a busy multi-tier run causes, since the pong is answered on the
  event loop. The client reconnected, but as a new socket, so nothing brought
  the run back: reported as a response that "just died" whether the user pressed
  stop, navigated away, *or* left it alone. A dropped connection now holds its
  runs for a grace window and abandons them only if nobody returns; the
  heartbeat timeout allows for a blocked tick; and a reconnecting client
  re-reads the transcript, so an answer that landed during the gap appears.
  The assistant message was always persisted before any event was emitted — the
  abort was what threw it away.

- **The UI announced tools that were never registered.** `Using tool: run_code`
  appeared on hosted runs where `run_code` does not exist: an unknown tool name
  has no schema, so input validation passed it through, and the status went out
  before anything consulted the registry. A hallucinated call now stays out of
  the status line. Execution is unchanged — it still falls through to the
  adaptive fallback that substitutes or synthesizes a real tool.

### Changed
- **Routing no longer writes a model off for one bad moment.** The performance
  term was a raw `successCount / sampleCount` floored at 0.05, so a single
  failure scored a model at 0.05 against a benchmark range spanning about 1.5x
  — one flaky network call outweighed every measured quality difference in the
  catalogue. Worse, selection was a pure argmax, so nothing ever routed to that
  model again to find out whether the failure meant anything: the penalty was
  an absorbing state that persisted for the life of the stats file. The score
  is now the mean of a Beta posterior with a weak 50/50 prior, so one failure
  reads as 0.40 and one success as 0.60, and the number moves as evidence
  accumulates rather than lurching on the first observation. The retry penalty
  is unchanged.

- **Exploration is off when there is nothing to learn from.** With
  `routing.learnFromOutcomes` disabled the tracker reads the shared scores but
  drops every observation, so a sampled posterior could never narrow: uncertain
  models would stay uncertain forever and routing would keep spending on
  experiments whose results it throws away. Selection ranks on belief in that
  configuration. An exploratory pick is also announced only when its call
  actually goes out, so `/why` no longer reports an alternative for a subtask
  that was cancelled before reaching a provider.

- **Routing occasionally tries a plausible alternative instead of only ever
  picking the current best.** Selection now scores each candidate twice — on
  what we believe (the posterior mean) and on a draw from the same posterior —
  and picks on the draw. A model we have barely tried has a wide posterior and
  will sometimes draw high enough to earn a turn; a model we have measured a
  hundred times draws its own mean every time and stops being explored. There
  is no exploration rate to configure and no bonus to decay, because the decay
  is the posterior narrowing: measured against an incumbent, a once-failed
  model is tried about 18% of the time after 2 incumbent successes, 7% after 5,
  2% after 10, and effectively never after 300. A draw carries the same retry
  penalty as the mean, so exploring cannot smuggle a model past a cost it has
  been shown to carry. When a pick is one the evidence alone would not have
  made, it is labelled as such in `/why`, naming both models and how little is
  known about the one that won.

- **An explicit thumbs-up no longer makes the router three times as confident
  as the evidence warrants.** A rating was worth three automatic outcomes and
  was implemented by recording the same observation three times, which also
  tripled `sampleCount` — the count of how many times a model was actually run.
  The weight is now carried on one observation, and it is spent on belief
  rather than on certainty: a lone thumbs-up moves the score exactly as far as
  a lone successful run, and what the weight buys is winning the argument
  against automatic outcomes that disagree with it. A single click no longer
  narrows the router's uncertainty as much as three independent runs would.
  `cascade stats` divides the success column by the evidence total rather than
  the observation count, so a rated model can no longer display — and sort
  by — a rate above 100%.

- **Every model a tier used now records the run's outcome, not just the last
  one.** Selections were stored one-per-tier and overwritten, which was
  harmless while routing was deterministic — every subtask in a tier picked the
  same model, so the overwrite replaced a model with itself. Sampled selection
  breaks that: two subtasks in one tier can legitimately pick different models,
  and the whole tier's outcome went to whichever was chosen last. The explored
  model — the entire point of trying it — recorded nothing, so its estimate
  never moved and its trial taught the router nothing. A tier's cost is split
  evenly across the models that served it rather than charged to each in full,
  and a tier default that a per-section or per-subtask selection replaced is
  dropped rather than paid for work it never did.

- **A long run of failures no longer inflated a model's chances.** The retry
  penalty was recovered by dividing the believed score by the posterior mean,
  which is the retry penalty only while the score's 0.05 floor is slack. Past
  about 37 straight failures the floor engages and that ratio becomes
  `0.05 / mean`, which grows without limit as the model gets worse — 2.6x after
  100 failures, 7.6x after 300 — so the worst-established models in the
  catalogue were the ones having their sampled scores amplified. The retry
  factor is now asked for directly rather than reverse-engineered from two
  outputs.

- **Only a model that actually ran is rated.** Routing evidence was recorded
  when a model was *chosen*, and choosing is not running: a rejected plan, a
  cancelled subtask, or a tier default that per-section routing replaced all
  left behind a selection that never reached a provider, and each was given the
  run's success or failure and an explicit rating along with it. The router now
  reports a model at the provider-call boundary — the only place that knows a
  request was really made and which model made it — and reports it *before*
  awaiting the response, so a run that fails still records failure evidence
  against the model that broke it. The report names the task type the model was
  selected under as well as the model, so a tier that chose one model for two
  kinds of work credits only the call that actually happened.

- **A model is credited under the task type it actually served.** Outcomes for
  a whole run were recorded under the task type of the LAST thing analysed, so
  a model that refactored a function early in a run could be recorded as having
  succeeded at `creative` because the closing section was prose — and an
  explicit rating inherited the same misattribution. Each selection now carries
  its own task type.

## 0.75.0 - 2026-08-14

### Fixed
- **Three more ways a public-host key could end up addressed to a gateway.**
  The rule that a missing `baseUrl` means the provider's own public host reached
  the desktop Settings save first; three sibling ingress paths still read the
  absence as "compatible with anything". The machine-global merge compared
  endpoints only when *both* rows had one, so a stored bare API key filled a
  workspace row pointing at a corporate gateway. The environment injection
  stopped inheriting a stored endpoint when it CREATED a row, but the branch
  that fills an existing one still left that row's gateway attached. And
  `cascade link` spread the configured row first, so a bare exported key was
  saved against whatever endpoint was already there. All three resolve the
  omission to the provider's canonical host before deciding, and detach an
  endpoint the key does not belong to. A bearer is exempt — it has no public
  host to fall back on, and adopting one against a configured gateway is
  supported.

- **A replacement key in desktop onboarding kept the old gateway.** The
  blank-key path was fixed; the keyed one still wrote through a helper that
  only rewrites the endpoint when given one. The Anthropic onboarding form has
  no base-URL field, so entering a normal API key against a row pointing at a
  corporate gateway replaced the secret and left the gateway in place.

- **Anthropic's `/v1` equivalence was being applied to every provider.**
  Anthropic's client appends its own version segment, so both spellings name one
  API root — but `OpenAICompatibleProvider` passes the URL through and builds
  discovery as `base + '/models'`, making `…/openai/v1` and `…/openai` different
  routes. Collapsing them let a key survive an edit that moved generation
  elsewhere. The normalization is now scoped to providers whose client owns the
  segment.

- **An Azure deployment could end up configured twice on one resource.** A
  workspace row naming only its deployment is excluded from the routable set, so
  the environment injection did not see it and added a second row for the same
  deployment on the same resource. The global merge then matched the *original*
  row by deployment name and filled it with the stored key — and the router,
  which takes the first deployment-name match, used that stale key, discarding
  the exported one. The endpointless row is completed in place instead.

- **A public-host key could be repointed at a gateway.** A provider row with no
  `baseUrl` is not unscoped — for Anthropic, OpenAI and Gemini it means the
  provider's own public host, which is where the client sends. Three paths read
  the absence as "compatible with any host": entering a gateway in desktop
  Settings with the key field blank kept the public key and attached it to that
  gateway; the key-optional onboarding save did the same on its own separate
  branch; and an exported `ANTHROPIC_API_KEY` with no `ANTHROPIC_BASE_URL`
  inherited whatever endpoint the machine-global store happened to hold. All
  three now resolve a missing endpoint to the provider's canonical host before
  deciding whether a credential still belongs to it, and a stored endpoint is
  adopted only when the credential arrived with evidence it belongs there.

- **An endpoint edit that changed nothing could still discard a key.** Anthropic
  treats `https://gw.example` and `https://gw.example/v1` as one API root — the
  client appends its own version segment — but credential scoping compared them
  as raw paths, so switching between the two spellings looked like a host change
  and retired a working key. Endpoint identity is provider-aware now, and shares
  its version-suffix rule with the provider itself rather than restating it.

- **Saving a new API key in desktop Settings deleted it.** The endpoint step
  asked "does the stored credential survive this edit?" and got back `false`
  both when the endpoint had moved and when a replacement key had been typed —
  and the caller cleared the credential on `false`. So a save carrying a key and
  an endpoint wrote the key and immediately removed it, and a key typed with no
  endpoint change went the same way. The answer is now three-valued, and the
  whole save sequence is one tested function rather than two loops with a
  boolean between them.

- **A workspace Azure key could be addressed to another resource.** The global
  merge let a row that already owned a key adopt a stored endpoint when the
  deployment names matched. A deployment name is unique only *within* a
  resource — which is why linking refuses to reuse one across resources — so a
  row holding resource B's key took resource A's endpoint. A row with no
  credential still adopts endpoint and key together; only one bringing its own
  is refused.

- **A deployment name on two resources picked one arbitrarily.** Both Azure
  routing paths resolved a named deployment with `find`, taking whichever row
  came first, and the automatic path checked "already configured" across every
  resource — so a name in use elsewhere silently suppressed creating the one the
  environment asked for while the key rotated another resource's deployments.
  The rule is now one function both paths call: without an endpoint a name must
  resolve to exactly one resource, with an endpoint a name claimed elsewhere is
  a reported collision, and the upsert check is scoped to the chosen resource.

- **A dead Anthropic tier pin could survive migration.** The check for "is there
  still a usable Anthropic provider" counted a bearer with no gateway, unlike
  every other usability check in the release — so a stale row kept the pin
  clearing from running and the router later threw on a pin it could not
  resolve instead of falling back.

- **Raw credentials could stay in memory for the life of the process.** The
  identity map was swept only during a later lookup, so a process that inserted
  a credential, had it rotated, and then went idle held the old value until it
  exited — the documented fifteen-minute retention was really "until someone
  asks again". Expiry now runs on its own timer, which stops once nothing is
  held.

- **`nodeHttpFetch` followed redirects unlike Fetch does.** It treated any
  3xx carrying a `Location` as a redirect (including 304, turning a cache
  revalidation into a second request), downgraded `HEAD` to GET on a 303, and
  kept `Content-Type`/`Content-Length` describing a body it had just dropped.
  It now runs the same state machine as `fetchSameOrigin` — which matters
  because OpenAI-compatible generation and discovery were routed through it for
  the cross-origin credential fix. Found alongside: any null-body status
  (204/205/304) made it **hang forever**, because constructing a `Response` with
  a body for those throws inside a callback and the promise never settled.

- **Electron tests were typechecked by nothing.** Excluding them from the
  desktop build was right — the build's root is `app/electron`, so a test
  importing the SDK broke it — but the root `tsc` covers only `src/**/*` and
  excludes tests, and the app config excludes `electron` entirely. A dedicated
  no-emit config now typechecks them, wired into `npm run lint`.

- **Desktop Settings could move a key to a host that never issued it.** The key
  and endpoint fields were handled independently, and a blank key means "keep
  the existing key" — so repointing an OpenAI-compatible provider at another
  host carried the old host's key with it. The Azure editor matched a prior key
  by deployment name alone, so moving a deployment between resources copied the
  first resource's key onto the second. Keeping a credential across an edit is
  now conditional on the endpoint being the same one.

- **A stored endpoint could be grafted onto a credential it was never paired
  with.** The global merge refused to import a secret into a row naming a
  different host, but not the reverse: a workspace row holding its own key and
  no endpoint silently adopted the stored gateway. Atomic in both directions
  now. An Azure row is the exception and stays one — a matching deployment name
  pins its resource, so the stored endpoint is the only record of where that
  deployment lives, not a guess.

- **A resource-scoped Azure key reached only one deployment.** A global row
  naming a resource and no deployment matched the first workspace row on it and
  stopped; its siblings stayed keyless and failed every request. Azure keys are
  resource-scoped, so it now applies to every deployment on that resource.

- **OpenAI-compatible keys were replayed across cross-origin redirects.** The
  provider installed the raw Node fetch helper as the SDK's transport and used
  it directly for model discovery, both carrying `Authorization: Bearer`, with
  no redirect origin policy — so an endpoint that redirected elsewhere handed
  the key to the second host. Same protection the Anthropic paths already had.

- **A Claude subscription token was only refused when it sat in `authToken`.**
  Discovery reported `ANTHROPIC_API_KEY=sk-ant-oat…` as usable, the environment
  injection wrote it into `apiKey` on every load, and both the native and
  browser migrations looked at the wrong field — so the provider boundary threw
  on a credential everything upstream had called healthy. All of them classify
  the secret by value now, and the migration removes whichever field holds it
  rather than a fixed one.

- **A failed model discovery could still be cached as endpoint-confirmed.** The
  OpenAI and Gemini providers accepted the "no static fallback" flag and ignored
  it, so a 401 or a network failure returned the bundled catalogue and router
  validation recorded it as confirmation. Both honour it now.

- **The automatic Azure environment path disagreed with `cascade link azure`.**
  It never created a deployment the environment named, and could not see
  deployments held only in the machine-global store — so an exported replacement
  key was dropped and the stale stored rows restored. Both paths now resolve the
  resource over the same workspace-plus-global view and upsert the named
  deployment, keeping the refusal when several resources are configured.

- **A discarded sync credential was counted but never named.** The CLI could
  print `Cascade config migration: .` when an orphan bearer was the only
  removal, and the desktop knew nothing about that count at all — reporting a
  clean sync over a credential it had just dropped.

- **The desktop reported every sync failure as a bad passphrase.** Decrypt,
  apply and persist shared one `catch`, so a read-only config or a failed write
  sent the user to retry a passphrase that was already correct.

- **Two security fixes were narrower than they looked.** The browser's
  local-endpoint filter missed bracketed IPv6 (`[::1]`), unique-local and
  link-local IPv6, IPv4-mapped addresses in their re-serialized hex form, and a
  trailing DNS dot. And the discovery credential-identity TTL was refreshed on
  every lookup — directly contradicting the comment above it — so a credential
  used once per window stayed a raw map key indefinitely; retention is measured
  from first use and no longer slides.

- **A credential could be paired with the wrong endpoint on adoption.** The
  machine-global merge copied an `apiKey` before considering the endpoint it
  came with, so a workspace row naming gateway B with no credential took the
  stored key from gateway A and kept B's URL. A credential and its endpoint are
  one unit now, for API keys exactly as for bearers — the environment path
  already treated `ANTHROPIC_API_KEY` + `ANTHROPIC_BASE_URL` as a pair, and an
  OpenAI-compatible key is endpoint-bound too.

- **A display label could join two unrelated Azure rows.** `label` was consulted
  whenever no strong identifier was present on both sides — including when each
  side named something real but different, e.g. one row naming a deployment and
  the other a resource. Matching those on a name the user typed assigned one
  resource's key to the other's deployment. Label now decides only when neither
  row names a resource or a deployment at all.

- **A Claude subscription token in `apiKey` was still sent.** The provider
  classified `authToken` only, so `ANTHROPIC_API_KEY=sk-ant-oat…` — or any
  config with the token in the other field — went out as `x-api-key`. The secret
  is classified by value now, before either auth mode is chosen.

- **A failed gateway was recorded as a validated catalog.** `listModels()`
  returns the bundled Anthropic models when discovery fails, which is right for
  a settings list and wrong for router validation: a 401, a refused cross-origin
  redirect or an outage was cached as "the gateway confirmed these ids", pinning
  Auto to models that gateway may not serve. Validation now asks for confirmed
  models only and gets nothing when discovery failed.

- **`cascade link azure` discarded a deployment it was told to create.** With one
  configured resource, `AZURE_OPENAI_DEPLOYMENT` naming a new deployment and no
  endpoint rotated the key on every existing deployment and reported success,
  without ever creating the one named. It is created on the inferred resource.

- **A synced bearer with no gateway erased a good local key.** The revoked-token
  filter only removes credentials Anthropic has revoked; an ordinary
  endpoint-less bearer is live, so it survived and won the merge — replacing a
  working API key with something the provider now refuses outright. Such rows
  are dropped from an incoming bundle and counted separately from revoked ones.

- **The browser vault held credentials it cannot send.** A bearer preserved
  alongside a rescued API key was pushed back on the next sync, where a native
  pull preferred it over that key — undoing the rescue one round trip later; a
  vault written before 0.75 kept a subscription token or bearer-only row that
  was never cleaned until the next pull; and a restore could introduce an Ollama
  or locally-addressed endpoint, which a hosted run cannot reach because it
  executes on the server, not in the page. Bearers are stripped, unusable rows
  are dropped with a reason-specific notice, and the migration runs on load as
  well as on restore. A locally-addressed endpoint the user typed themselves is
  left alone — only a restore is stopped from adding one.

- **A stored bearer could be paired with the wrong gateway.** Non-Azure rows
  merge on provider type alone, so a workspace row naming gateway B with no
  credential adopted the machine-global row's token from gateway A — and the
  endpoint fill, which only ran when the row had none, left B in place. The
  result passed every usability check on the way to the wire. A bearer and its
  gateway are one credential now: adopted together, or not at all, and never
  when the two rows name different hosts.

- **A Claude subscription token could still reach the wire programmatically.**
  The provider accepted any bearer once a gateway was named, but the public SDK
  runs no credential classification — `createCascade()` schema-validates and
  nothing else — so a config carrying `sk-ant-oat…` with a `baseUrl` walked past
  the gateway check that had just been added. Pointing such a token at a gateway
  does not make it a gateway's bearer; it is refused wherever it appears, with a
  configured API key used instead when there is one.

- **The browser vault dropped keyless providers it can actually use.**
  Quarantining bearer-only rows keyed off "has no API key", but
  `openai-compatible` is deliberately key-optional — the provider substitutes
  `not-required` and the vault accepts a row with just a `baseUrl` — so a synced
  self-hosted endpoint was discarded and reported as unusable in the one place
  it works. Only a row whose sole credential is a bearer is quarantined.

- **A gateway bearer could still reach the public Anthropic host.** Every
  config path refuses to configure `authToken` without the `baseUrl` of the
  gateway that issued it, but the provider itself enforced nothing — and the
  programmatic SDK skips those paths entirely: `createCascade()` runs schema
  validation alone, and the schema permits a bearer with no endpoint. The
  client was then built with no `baseURL`, which is the SDK's public default
  host. `listModels()` had the same hole independently, reading `authToken`
  straight off the config, so a bearer *and* an API key with no gateway had
  generation correctly use the key while discovery sent the bearer to the
  public host. Both now take one decision: a bearer is used only with its
  gateway, an API key alongside it is used instead, and a bearer with neither
  is refused rather than sent. "Has a credential" carries the same rule, so a
  bearer with no gateway no longer skips onboarding or passes the router's
  discovery gate.

- **Two Azure rows for one deployment could be split by their display names.**
  The resource-scoping fix above weighed `label` beside the deployment name and
  endpoint, but a label is a name the user types — "project prod" and "prod"
  are routinely the same deployment. A differing pair made the rows
  non-matching, so the global row was appended rather than filling the
  workspace row, and since the router binds an Azure model by deployment name
  the first, keyless row won while a correctly keyed duplicate sat behind it.
  `label` decides only when neither resource nor deployment can, which is the
  role it had before.

- **The browser vault accepted a credential it can never use.** A pull into an
  empty vault kept a desktop/CLI gateway row whose only credential is a bearer.
  The web client has no bearer field and the hosted run schema strips it, so
  the vault displayed a configured provider and the server received a keyless
  one — a restore reporting success for something that could not run. Such rows
  are dropped and named in the restore notice, which now distinguishes three
  cases: a retired provider, a revoked credential, and a live credential that
  simply cannot be used from a browser.

- **An Azure key could be sent to a different Azure resource.** The global
  credential store keyed Azure entries by deployment name alone, so in the
  normal routed shape — where a deployment name is always present — the
  endpoint never participated in the merge. A stored row for resource A named
  `prod` therefore matched a workspace row named `prod` on resource B: the
  merge kept B's own endpoint but filled its missing key from A. Azure rows are
  now matched on every identifier present on both sides, so a row naming a
  different resource is a different entry, while a workspace row that names
  only a deployment still adopts both endpoint and key from the store — the
  case the store exists for.

- **An exported API key was ignored for a provider held only in the global
  store.** Environment injection runs before the global merge specifically so
  an exported value outranks a stored one, but the API-key path searched only
  the workspace providers. With any other provider in the workspace file the
  creation gate was closed, so a fresh `ANTHROPIC_API_KEY` had nothing to fill
  and no permission to create a row — and the merge then restored the stored
  row, stale key and endpoint included. The bearer branch already consulted the
  global store; both paths do now, and a row created this way inherits the
  stored endpoint when the environment exports none, rather than defaulting to
  the public host. Relatedly, `apiKey` and `authToken` are competing
  credentials for one provider, so the merge no longer fills one alongside the
  other — a stored bearer used to shadow the key that had just been exported,
  and travel to the newly exported gateway with it.

- **`/api/config` served every credential that was not on a provider.** The
  redaction covered `providers` while the response was otherwise the whole
  config, so the Brave and Tavily search keys, every MCP server's auth
  `headers` and `env`, the dashboard's own JWT signing secret, and the
  telemetry key all went out in plaintext on the route this release hardened
  for `authToken`. Each is masked now, with the nested branches rebuilt rather
  than mutated — the shallow copy shared them with the live config the server
  runs on.

- **A bearer token was served in plaintext by `/api/config`.** The handler
  masked `apiKey` and nothing else, under a comment saying "Strip sensitive
  fields before sending". A provider configured with `authToken` — which both
  `cascade link` and `ANTHROPIC_AUTH_TOKEN` produce — had that credential
  returned in full to anyone who could reach the route. The redaction is now a
  single exported function covering every secret field, and is tested on its own
  rather than only through a running server, which is how the gap survived.

- **Claude subscription tokens are no longer offered as usable.** Discovery
  marked the Claude Code OAuth token `directlyUsable: true` and `cascade link
  anthropic --accept-risk` would adopt it. Anthropic's terms now state plainly
  that it "does not permit third-party developers to offer Claude.ai login or to
  route requests through Free, Pro, or Max plan credentials on behalf of their
  users", and it is refused server-side as well — so adopting one produced a
  provider that failed on its first call. The token is still *surfaced*, because
  knowing it is there and why it cannot be used beats silence, but it is no
  longer adoptable, and the warning names the policy and the alternatives
  instead of hedging with "may violate".

- **A desktop settings save threw after persisting.** `setGithubModelsKey` was
  still called when clearing the key inputs, having been removed with the rest
  of the GitHub Models provider in 0.71.0. Keys were written and then the
  handler died on an undefined function, so the UI never confirmed the save.
  This also left `app` failing to typecheck on main.

- **A provider configured with a bearer token showed as unconfigured** in every
  status surface, not just one. The dashboard route, `cascade doctor` (which
  reported "Anthropic API key — Missing" as a critical failure, and is exactly
  where `cascade link` sends you to verify), and the desktop onboarding gate all
  counted `apiKey` alone. `ConfigManager.getAuthToken()` is the companion to
  `getApiKey()`, and all three consult both now.

- **Linking a credential wiped the rest of the provider's configuration.**
  `cascade link` replaced the whole entry, so a configured `baseUrl` was lost —
  harmless while the Anthropic client ignored it, and not harmless now that it
  honours it: adopting a gateway token would have discarded the gateway and sent
  that token to `api.anthropic.com`, the one endpoint where it is not valid.
  Non-credential fields are preserved, and adopting a credential now clears the
  other kind rather than leaving a stale key beside a new token.

### Added
- **`ANTHROPIC_AUTH_TOKEN` is read from the environment.** It was the one
  documented Anthropic credential no environment path picked up, so a user
  following Anthropic's own gateway instructions got "No providers configured".

- **A gateway API key was being sent to `api.anthropic.com`.** Model discovery
  hardcoded the public host and `x-api-key`, ignoring both the configured
  endpoint and the configured auth mode — so a gateway deployment sent the
  *gateway's* credential to a host that was never meant to see it, and then
  replaced the gateway's own model catalogue with the public one, leaving
  routing free to pick models the gateway does not serve. With a bearer token
  configured it sent an empty key and always fell through to the bundled list.
  Discovery now follows the same endpoint and authentication as generation.

- **A newly entered API key could be silently ignored.** `AnthropicProvider`
  reads `authToken` in preference to `apiKey` whenever both are set, and three
  separate settings-save paths wrote the key without clearing the token it was
  replacing — so the key the user had just typed was never used, which from the
  UI is indistinguishable from the save having failed. All three now go through
  one `applyProviderApiKey()`.

- **A Claude subscription token adopted by an earlier release is now removed on
  load.** `cascade link anthropic --accept-risk` used to configure one, and this
  release cannot use it — but nothing was taking it out, so those installs kept
  a dead credential, kept skipping onboarding because something counted as
  configured, and had every request refused. It is stripped from the workspace
  config and the machine-global store, with a notice explaining why and what to
  set instead, reusing the migration path built for retired providers.
  Identification is narrow — the `sk-ant-oat` prefix, or the `credentialSource`
  `cascade link` stamped on it — so a gateway bearer is untouched, and the entry
  survives (minus the token) when it still holds a key or an endpoint. A tier
  pinned to `anthropic:<model>` is reset to Auto when the removal takes the last
  usable Anthropic entry with it, since a pin naming a provider that no longer
  exists fails the run outright rather than falling back — decided from the
  final merged provider list, because a key arriving from the machine-global
  store or the environment keeps that pin perfectly valid. The same filter runs
  on an incoming key-sync bundle: one written before this release can still
  carry the token, the incoming entry wins the provider merge, and pulling it
  would have overwritten a valid API key with a dead one — which the next launch
  would then strip, leaving the good key gone for good.

- **A gateway bearer no longer asks for the Claude OAuth beta.**
  `anthropic-beta: oauth-2025-04-20` belongs to the subscription flow this
  release makes non-adoptable; the SDK maps a bearer to `Authorization: Bearer`
  without it. Sending it to a gateway that validates beta requests is a way to
  have a perfectly valid credential rejected.

- **`ANTHROPIC_BASE_URL` now applies to an API key too**, not only a bearer. A
  key exported beside a gateway produced a provider with no endpoint, and model
  discovery then sent that gateway's key to the public host.

- **A Claude Code file holding both a token and an API key offers the key.**
  Switching authentication modes leaves the old value behind, and returning only
  the non-adoptable token made `cascade link anthropic` refuse with a usable key
  in the same file it had just read.

- **The desktop no longer hands a credential to the renderer.** `getConfig`
  returned the provider's API key across the IPC bridge, where any renderer
  script or DevTools session could read it, and the renderer used only
  `onboardingDone`, `migrationNotice` and `workspace`. It returns
  `hasCredential` now — the fact, not the secret.

- **`cascade link` no longer reports success when it changed nothing.** Azure
  adoption can decline, explaining why, and "✓ Linked" was printed over the
  explanation along with an invitation to verify it.

- **A configured gateway satisfies the bearer's routing requirement.** The
  warning tells the user to set `baseUrl` on the anthropic provider; the gate
  then checked the workspace for Azure only and refused to honour its own
  advice.

- **A bearer token could be adopted with no gateway to send it to.** It is
  issued BY a gateway and valid only AT it, so configuring one without an
  endpoint pointed the client at `api.anthropic.com` — the same credential leak
  closed above in model discovery, arriving by a different door. It is adopted
  only alongside `ANTHROPIC_BASE_URL`, or a `baseUrl` the workspace already has.

- **An Azure key was written across every configured deployment.** Azure keys
  are resource-scoped, so a key linked while deployments on other resources were
  configured would break them and overwrite the keys they already had —
  permanently, the global credential store included. The update is now confined
  to one resource: the one the credential names, or the only one present. With
  several configured and nothing to disambiguate them, `cascade link` lists them
  and changes nothing.

- **Model discovery could ask a gateway for `/v1/v1/models`.** A gateway
  `baseUrl` is commonly written with the version already in it, and the path was
  appended unconditionally — a 404 that fell silently back to the bundled
  catalogue and looked like a gateway with no models of its own.

- **`ANTHROPIC_AUTH_TOKEN` was treated as a subscription token.** It is the
  credential Anthropic documents for gateway routing, but sharing the `oauth`
  classification with the subscription tokens sent the documented `cascade link
  anthropic` down the risk-gate path and refused to persist it. Bearer
  credentials are their own kind now.

- **Linking a hosted service could mark it free.** Adopting a credential
  preserves the provider's other settings, which meant a self-hosted
  `openai-compatible` entry's `local: true` survived onto the hosted endpoint
  replacing it — and an explicit `local` outranks the URL, so every model from a
  paid service would have been priced at zero and slipped the budget caps
  entirely. The flag is dropped whenever adoption changes the endpoint, so it is
  recomputed from the new URL.

- **`config.baseUrl` now reaches the Anthropic client.** It was dropped on both
  the key and bearer paths, which made `authToken` close to useless: routing
  through an LLM gateway or corporate proxy is the sanctioned use of a bearer
  credential, and the request was going to `api.anthropic.com` regardless,
  carrying a token only the gateway had issued.

- **Credential discovery covers more of what is already in your shell.**
  `AZURE_OPENAI_KEY`, and OpenAI-compatible keys for OpenRouter, Groq, DeepSeek,
  xAI, Mistral, Together and Fireworks — each adopted together with the endpoint
  it belongs to, since a key alone would configure a provider with nowhere to
  send a request. `CLAUDE_CONFIG_DIR` is honoured when locating Claude Code's
  store.

  An Azure key is accepted when the WORKSPACE already carries the routing, not
  only when the environment repeats it — discovery sees environment variables
  alone, so a key exported beside already-configured deployments looked
  unusable.

  A fully routed Azure credential — one naming both its endpoint and its
  deployment — is added rather than refused. Requiring the endpoint to already
  exist turned away a key that carried everything needed to configure it, and a
  new deployment on a known resource silently updated the old rows instead of
  being created.

  Azure is the exception: a key alone cannot configure it — without a deployment
  name it resolves to no model at all, and without an endpoint the client falls
  back to a placeholder URL — so it is adopted only when `AZURE_OPENAI_ENDPOINT`
  and `AZURE_OPENAI_DEPLOYMENT` came with it, and the warning names whichever is
  missing. The same guard now applies to the environment injection that would
  otherwise create a routing-less Azure entry, mark the install "configured",
  skip onboarding, and fail later with "No model available for tier".

  Linking an Azure key also no longer collapses a multi-deployment setup. Azure
  is configured one entry per deployment, and adoption replaced every entry of a
  type with a single one — deleting the other deployments' names, endpoints and
  keys, from the global credential store as well. The key is filled into the
  deployments that are already there instead.

  Those services are linkable by name — `cascade link groq` — and the one you
  name is the one you get. They share a single provider type, so every one of
  them is reported rather than just the first, and matching on type alone would
  have configured whichever key sorted earliest.

- **A synced bundle could replace a working key with nothing.** The revoked
  subscription token was stripped from an incoming bundle's providers, but the
  entry itself was kept — the right call for local config, where the row still
  carries a gateway the user configured, and the wrong one here: the merge
  treats a matching incoming row as authoritative, so a row left holding only an
  endpoint overwrote a valid local API key and persisted with no credential at
  all. A row with nothing usable in it is now dropped whole.

- **An exported key and gateway are adopted as a pair.** `ANTHROPIC_API_KEY`
  filled an existing keyless entry, but `ANTHROPIC_BASE_URL` was applied with
  `??=` — so a stale configured endpoint survived and the newly exported
  credential went to a host that had not issued it.

- **An Azure key from the environment could land on the wrong resource.** Azure
  keys are resource-scoped, and `AZURE_OPENAI_KEY` was filled into the first
  keyless entry of that type regardless of which resource it was for. The entry
  is now chosen by `AZURE_OPENAI_ENDPOINT`, or by there being exactly one
  resource configured; with several and nothing to disambiguate them, no key is
  written. That mirrors what `cascade link azure` already does, which was
  otherwise scoping its own write correctly and then persisting the environment
  injection's mistake alongside it.

- **Removing a Claude subscription credential now clears the ordinary tier pin
  too.** Only `anthropic:<model>` was cleared, but the documented config shape
  and the setup wizard both write a bare model id — README's own example is
  `"t1": "claude-opus-4"` — so the common pin was left behind, pointing at a
  provider that had just been removed. The router throws on a pin it cannot
  resolve rather than falling back, so the migration meant to get an install
  working again left that tier dead.

  A bare pin is kept only when a configured provider is KNOWN to serve it —
  which, at config load, means an Azure deployment of that exact name. A gateway
  might serve `claude-sonnet-4`, since the router accepts any registered id
  whatever vendor its name suggests, but its catalogue is discovered at runtime
  and its mere presence proves nothing. Guessing wrong in that direction is the
  costlier mistake: an unresolvable pin makes the router throw on every run,
  where a cleared one costs a tier its pin and is announced. The notice names
  the model as well as the tier, so putting it back is one line.

- **The same dangling pin could arrive by sync.** `applySyncBundle` dropped the
  revoked provider and then reconciled pins with `clearRetiredPins()` alone —
  which does not cover this, because `anthropic` is not a retired provider type
  but a supported one whose credential died. The models merge lets the incoming
  pin win, so a pull from a pre-0.75 device persisted a pin naming a provider
  that was no longer there. Cleared now under the same two conditions the config
  loader applies: this pull actually removed one, and no usable Anthropic
  survives the merge.

- **A synced row holding a replacement key beside the dead token kept the key.**
  Dropping the row whole — right when it carries nothing but an endpoint — lost
  an API key stored alongside the revoked token, which is exactly the shape the
  settings-save paths fixed in this release used to produce, and exactly the
  credential the user was trying to transfer.

- **An environment Azure key now reaches every deployment on its resource.**
  Azure keys are resource-scoped and Azure is configured one entry per
  deployment, so filling only the first left the rest issuing requests with no
  credential at all — the router binds each model to its own row.

- **Azure endpoints are compared through one normalizer.** The provider strips
  trailing slashes before it builds a client, so `https://acme.openai.azure.com`
  and the same URL with one address the same service — but every comparison was
  done on the strings as typed. `cascade link` missed the existing row and
  appended a duplicate deployment while reporting success, and the router, which
  takes the first row matching a deployment name, went on using the old keyless
  one.

- **`cascade link openai-compatible` no longer guesses which service you meant.**
  They share one provider type, so with keys for several exported it adopted
  whichever came first in the discovery table and overwrote the single
  compatible entry with it. It now lists the candidates and asks for one by
  name; naming a service directly (`cascade link groq`) is unchanged.

- **An exported API key no longer moves someone else's bearer to a new host.**
  Environment injection filled a key into any entry without one — including an
  entry holding a gateway `authToken` — and moved `baseUrl` with it. The
  provider prefers `authToken` when both are set, so the exported key was
  ignored and the old gateway's token was sent to the new host. A bearer counts
  as a credential here, exactly as the bearer branch beside it already read it;
  replacing one is what the settings paths do, and they clear it when they do.

- **`ANTHROPIC_AUTH_TOKEN` finds a gateway configured in another workspace.**
  The endpoint check ran before the machine-global credential store was merged
  in, so a gateway entered once and stored globally was invisible: the bearer
  was refused for want of a gateway, and the merge then added that very
  endpoint a few lines later. The lookup reads the global store too, and the
  bearer is adopted whenever that store holds an Anthropic entry rather than
  only on a completely empty config. Refusing a bearer with no gateway anywhere
  is unchanged — sending it to `api.anthropic.com` is the case that rule exists
  for.

- **`cascade link` refuses a deployment name another Azure resource already
  uses.** A deployment name is the model id everywhere downstream, and the
  router binds an Azure model to the first row whose name matches without
  consulting the endpoint. Adding a second `prod` on a different resource
  created a row that could never be selected, while the command reported
  success and requests carried on to the other resource.

- **`ANTHROPIC_BASE_URL` travels with an exported API key through `cascade
  link`, not only through startup.** Adoption keeps whatever the credential says
  nothing about, and discovery attached the endpoint only to the bearer — so
  linking an exported key left the old gateway in place and sent the new key to
  the host that had not issued it. The environment injection cannot cover this
  case: the entry already holds a credential, so it is skipped by design.

- **`cascade link azure` accepts a key whose resource is named but whose
  deployment is not.** The configured deployments already supply that routing,
  and `AZURE_OPENAI_ENDPOINT` says which resource — but every configured
  resource was counted before narrowing, so the key was refused as ambiguous
  when nothing was in doubt. The refusal returns before the write, so nothing
  was persisted either.

- **`cascade doctor` stopped prescribing a step that cannot work.** With a
  Claude subscription token as the only credential on the machine it reported
  "1 found (0 usable) — run `cascade link` to adopt", about a credential
  `cascade link` is required to refuse. It now offers adoption only when
  something is adoptable, and otherwise points at `cascade link` for the
  explanation.

- **A gateway written with its version in the URL now works for generation, not
  just discovery.** The Anthropic SDK owns the version segment — it builds
  `/v1/messages` onto whatever `baseURL` it is given — so
  `https://gateway.example/v1`, the form discovery and `cascade link` both
  accept, produced `/v1/v1/messages` and failed every request. Model discovery
  issues its request by hand and had already been corrected, so a gateway could
  list its catalogue and then refuse every message. Both now derive their URL
  from one function.

- **A bearer-configured provider showed as having no credential in desktop
  Settings** whenever the backend socket was down and the IPC snapshot was used
  instead. That was the fourth hand-written copy of "does this provider have a
  credential", each fixed separately as it was noticed; they now share one
  exported predicate.

- **An exported API key can replace the subscription token the migration
  removed.** With any other provider in the config the list was not empty after
  the removal, so `ANTHROPIC_API_KEY` was not allowed to seed a replacement
  entry — the merged config ended up with no Anthropic at all, and the pin
  clearing above then removed the user's Claude pins, with a working key in the
  environment the whole time.

- **A Claude subscription token exported as `ANTHROPIC_AUTH_TOKEN` is refused
  like any other.** The variable is the documented way to configure a *gateway*
  bearer, and neither discovery nor the environment injection checked what the
  token actually was — so exporting a subscription token made it a "usable
  gateway bearer", adoptable by `cascade link` and written back into config on
  every load, immediately after the migration had stripped the stored copy. It
  went around this entire release. Anthropic refuses the token whatever header
  carries it, so it is now surfaced and explained rather than adopted.

- **A redirecting gateway can no longer be handed your API key.** Requests send
  `x-api-key`, and a custom header — unlike `Authorization` — is *not* stripped
  when a redirect crosses origins, so a gateway that was misconfigured or
  compromised received the key configured for it. Redirects are now followed
  only while they stay on the original origin, which is the policy the
  local-endpoint fetch already applied. Both paths are covered: model discovery,
  which issues its request by hand, and **generation**, which goes through the
  SDK client and therefore needed the guard installed as the client's own
  `fetch` rather than at a call site.

- **`cascade link azure` applies an exported `AZURE_OPENAI_API_VERSION`** to the
  deployments it keys, not only to a fully routed new one. Each configured
  deployment otherwise kept its stale or default version, and one that requires
  a preview version fails on its first request.

- **The model-discovery cache no longer derives its key from your API key.** It
  was a bare `sha256` of the credential — the exact artifact an offline guess is
  tested against, had it ever reached a heap dump, a crash report, or a log of
  cache keys. The cache only ever needed to tell credentials apart, so the
  secret is now used for an equality lookup and an opaque random id travels in
  its place; nothing derived from the credential reaches the key at all.
  (Pre-existing; surfaced because this release extends the same key to cover
  bearer tokens.) The identity that replaced it expires on the same clock as the
  discovery entry it exists to name, so a secret is held while it is in use and
  no longer, and the cache — which was never evicted at all — no longer grows
  for the life of a hosted process. The expiry runs on a timer rather than
  when the map grows past a threshold, so it applies to the ordinary case of a
  handful of credentials instead of exempting it.

- **`cascade link azure` rotates a key across the whole resource.** An Azure key
  is resource-scoped, but a fully routed credential updated only the deployment
  `AZURE_OPENAI_DEPLOYMENT` named. Its siblings kept the previous key — and the
  environment injection skips rows that already have one — so once the old key
  was revoked, every other deployment on that resource failed. It also fills a
  configured deployment that has no endpoint yet, rather than mistaking it for
  another resource's and refusing — and `cascade doctor` answers that question
  from the same function, so it no longer reports "none usable" a moment before
  `cascade link` accepts the credential. An Azure key is also scoped by an
  exported `AZURE_OPENAI_DEPLOYMENT` alone — a configured row carrying that name
  pins its resource as well as the endpoint would — and a row with no endpoint
  at all is never counted as a resource, since it cannot route a request.

- **A bearer-only gateway's model list now reaches routing.** Catalogue
  validation required an `apiKey`, and the availability probe uses `listModels()`
  only as a yes/no — so a gateway configured with `authToken` alone had its
  catalogue fetched, discarded, and replaced by the bundled public Anthropic
  list, leaving Auto free to pick a model the gateway does not serve. The
  discovery cache is keyed on the bearer as well, so switching credentials is
  not answered from the previous one's cache.

- **`cascade doctor` and `cascade link` agree on what is usable.** Doctor
  counted only the environment's own view, so it reported "none usable" about
  credentials `cascade link` adopts successfully — a bearer beside a configured
  gateway, an Azure key beside configured deployments. It also has to be
  *exact*: an Azure key is scoped to one resource at adoption, so "some
  deployment is configured" would have gone the other way and promised a link
  that then refuses as ambiguous. Doctor asks whether adoption would actually
  succeed; `cascade link` keeps a laxer gate on purpose, so that a credential
  reaching it gets the specific reason ("set `AZURE_OPENAI_ENDPOINT`") rather
  than a generic refusal.

- **An exported bearer and gateway are adopted as a pair.** The API-key path
  was fixed for this; the bearer branch beside it kept `??=` and so installed a
  newly exported `ANTHROPIC_AUTH_TOKEN` against the endpoint already in the
  config, sending it to the host that had not issued it.

- **A synced gateway bearer no longer costs the browser its API key.** A
  legitimate `authToken` is not revoked, so it survives the filter and won the
  merge — but the web can only use `apiKey`, and the restored value is
  persisted, so the browser's own key was gone for good and the next chat had no
  credential. The incoming row still wins for everything else, so the gateway's
  fields survive to be pushed back.

- **A redirect follows Fetch's own rules.** The same-origin guard treated any
  3xx carrying `Location` as a redirect and replayed the original request
  unchanged — so a `303` after a generation POST re-submitted the prompt body
  instead of becoming a bodiless GET, and a `304` was followed as though it were
  a redirect at all. A redirect's own body is drained before the next
  hop, so a chain of them cannot tie up a connection each.

- **A malformed provider entry reaches the validator again.** The
  revoked-credential migration runs before schema validation by design, and a
  `null` in a hand-edited `providers` array made it throw a bare `TypeError` —
  replacing the actionable "providers[0] is invalid" the schema would have
  produced.

- **The browser's sync path drops the dead credential too.** The web app runs
  its own merge and never reaches the SDK's, so a pre-0.75 bundle pulled there
  kept an Anthropic row holding only a subscription token — `authToken` is not
  even a field the browser sends — and let it overwrite a working local API key,
  ready to be pushed back on the next sync. It is filtered and explained now, in
  terms of the credential rather than the provider.

- **A sync that discards a dead credential now says so.** `cascade cloud pull`
  printed "Your keys are ready here" — and the desktop reported nothing — when
  the bundle's only content was a Claude subscription token the pull had just
  thrown away. The cleanup report covered retired provider *types* and cleared
  pins, and `anthropic` is neither: the provider is still supported, its
  credential is not. Both surfaces name it now.

- **`cascade doctor` checks the Azure deployment-name collision too.** A fully
  routed Azure credential is "directly usable" as far as the environment is
  concerned, which short-circuited the check — but adoption refuses a
  deployment name another resource already claims, so doctor promised a link
  that then refused.

- **`cascade link --accept-risk` says it no longer applies instead of doing
  nothing.** Every subscription token is now reported unusable and refused
  before any adoption path, which left the flag inert while `--help` still
  advertised it as the way to adopt one. It is still accepted, so an existing
  script does not start failing on an unknown option, and the refusal explains
  that there is no longer a risk to accept.

## 0.74.0 - 2026-08-11

### Fixed
- **A working Gemini API key no longer reads as no key at all.** Setting a
  Gemini key in the CLI could produce two messages that, together, said nothing
  true: `provider "gemini" is not available: availability check returned false
  (bad key, wrong endpoint/deployment, or unreachable)`, and then `No model is
  available for a fast answer — add a provider API key first` — about a key that
  was present and worked elsewhere.

  Gemini's availability probe was the only one that asked whether ONE PARTICULAR
  MODEL answered. It called `countTokens` against whichever model the router
  seeded it with, which is the first Gemini entry in the bundled catalogue
  (`gemini-2.0-flash`). A key that cannot reach that one model — retired, not
  enabled for the key's project, served on a different API version — failed the
  probe, and because everything downstream is gated on the verdict (both the
  startup model validation and the live model discovery return early for an
  "unavailable" provider) the account's real model list was never fetched. One
  unreachable model id erased the whole provider. It now asks the account-level
  question instead — the same question OpenAI's probe asks, and the same request
  discovery already makes.

  A failure that says nothing about the credentials — a rate limit, a 5xx, a DNS
  blip — no longer erases the provider either. Only an authentication status is
  treated as a verdict on the key; anything else leaves Gemini enabled and is
  logged as a warning, so a momentary blip at startup cannot cost a user their
  only provider for the rest of the session. That is the same reasoning already
  applied to Azure deployments and openai-compatible endpoints: the probe is
  advisory, and a provider that really is broken fails loudly at generate time
  with its own concrete error.

  It also no longer swallows the reason. `catch { return false }` discarded the
  only thing that would have identified the problem, leaving a three-way guess
  in its place; the API's own message ("API key not valid", "API has not been
  used in project X", "location is not supported") now reaches the log, and each
  of those points at a different fix. The router keeps what the probe reported,
  so a run that finds no usable model names the provider that failed and what it
  said, rather than telling a user with a key in hand to go and add one. An
  unresolvable pinned `fastAnswerModel` is reported first and by name, since a
  stale or mistyped pin fails even when every provider is healthy and leading
  with an unrelated provider's failure would send the user to fix a setting that
  is fine.

### Changed
- **The Gemini API key travels in a header rather than the URL.** Model
  discovery passed it as a `?key=` query parameter, which carries into proxy
  logs, error reports and shell history. It goes in `x-goog-api-key` now.

## 0.73.0 - 2026-08-11

### Fixed
- **A timed-out model call is now cancelled, not just abandoned.** Every
  provider request was time-boxed by racing it against a timer. Losing that
  race told the caller the call had failed; it did nothing to the request,
  which carried on generating and billing against the user's key with its usage
  never reported anywhere. Nothing was reading it by then either. The stream
  path made this visible — a stalled stream falls back to a non-streaming call,
  so two full submissions of the same input could be in flight and billable at
  once — but it applied to every timeout in the router, including the local
  inference path and the tool-support probe.

  Every provider already honoured an abort signal; nothing was handing them
  one. They are now given a signal that fires when the clock runs out, before
  the caller is told, so the first request is on its way down before any
  fallback starts. A caller's own signal chains in, so cancelling a run still
  aborts everything beneath it. Aborting is a request rather than a refund — a
  provider mid-completion may still charge for it — but the run stops paying
  for output nobody will read, and stops paying for it twice.

  This also removes the accounting that existed only to compensate: charging an
  estimate for the abandoned attempt, re-checking the budget before the retry,
  and holding a second reservation across it.

- **The per-run cost cap now refuses a request it cannot afford, instead of
  paying for it and stopping afterwards.** Both per-run ceilings were checked
  after a model call returned, which made them a stop rather than a
  pre-authorisation — the tokens were already bought by the time anything
  counted them. That was tolerable while a prompt could not exceed 20,000
  characters. Removing that cap in 0.72.0 made it matter: the complexity
  classifier sends the whole prompt on the very first call, so a multi-megabyte
  input to a priced model was billed in full before any ceiling looked, and no
  configured cap could give it back.

  A request whose input alone cannot fit what remains of the budget is now
  declined before it is sent, and the message names both the cap and the
  estimate — "would cost about $1.87 in input alone (~623,000 tokens), and only
  $0.50 of the per-task cap of $2.00 remains" — because "too expensive" with no
  numbers gives nobody anything to change.

  Deliberately narrow, since a false refusal is worse than a late stop. It
  counts input only: what a call returns is not knowable in advance, and
  reserving a worst-case output allowance would decline runs that would have
  finished comfortably. It judges against what remains rather than the whole
  cap. It skips a model with no usable price — an estimate cannot be made, and
  refusing on ignorance would break every local and self-hosted model the
  moment a cap was set — leaving those to the post-hoc stop as before. And it
  does nothing at all when no cap is configured.

  Tripping the ceiling now cancels work already in flight, not just work still
  queued. A parallel wave's earlier members are at the provider by the time a
  later one runs out of budget, and they carried on generating for a run whose
  output would be discarded. The router holds a per-run abort that every
  provider call chains to, so the ceiling reaches the requests that are
  running. A budget abort still reports itself as a budget failure rather than
  a cancellation — otherwise the reason the run stopped is lost on the way up.
  That signal is given room for the listeners a wave attaches to it; at Node's
  default of ten, an ordinary parallel run logged a `MaxListenersExceededWarning`
  and looked like a leak. The same applies to the two other things a wave shares
  — the per-wave abort signal T2 composes for cancel-and-respawn, and the peer
  bus every worker in a section subscribes to, whose listener count is simply
  the wave width.

- **Cancelling a T3 wave now reaches the model call that is running.** T2 aborts
  a per-wave signal to cancel and respawn a wave, and that signal reached the
  workers' tool calls but not the generation itself — only one of the five model
  calls in a worker passed it through. So a respawned wave left its predecessor
  generating and billing, stopping only at the next checkpoint. All of them pass
  it now. It is a superset of the run signal the router injects when a call
  supplies none, so nothing that was cancellable before has become less so.

- **A cancelled call no longer waits out the queue it was sitting in.** Two
  places hold a request before it is submitted — the per-provider rate-limit
  bucket and the local-inference queue — and both could hold it for a long
  time: most of a refill interval for the first, and half the inference timeout
  (150 seconds by default, at the default concurrency of one) for the second.
  Neither was watching the caller's own signal, and the local queue was
  watching no signal at all. So cancelling a run, or a manager respawning a
  wave, left those calls parked for the full window before anything noticed —
  waiting for capacity they would drop the instant they received it. Both waits
  now end as soon as any of the signals that make the call pointless fires, and
  a call that leaves the local queue this way gives up its place rather than
  taking a slot on the way out. The reservation it was holding is released too;
  previously a request that never reached a provider could shrink every later
  call's allowance for the rest of the run.

  A call already admitted when a sibling trips the ceiling no longer submits.
  The kill switch was checked when a call entered the router, but a request can
  then sit for a long time in the rate-limit bucket or the local-inference
  queue, and one member of a parallel wave can exhaust the budget while the
  others wait. Every one of them went on to spend against a run that was
  already over and whose output would be discarded. It is re-checked
  immediately before submission.

  An admitted call HOLDS its estimate against the budget until it settles.
  Checking against spent-so-far alone is a time-of-check/time-of-use hole that
  the common case walks straight into: a T2 wave launches its T3 workers
  concurrently, so every call reaches the check before any response has updated
  the total. Each would see the same untouched allowance, all would be
  admitted, and the run could bill several times the cap before the post-hoc
  stop noticed.

  The estimate also counts what the provider actually bills: serialized tool
  definitions, which Anthropic and others send in full on every native-tool
  call; an assistant turn's tool calls, which are a separate field from its
  content and are serialized back into the next request; images arriving either
  nested in a message or, for the one provider that reads that field, on the
  top-level `images` option; and dense scripts —
  CJK and emoji cost about a token per character, where the
  four-characters-per-token rule used elsewhere underestimates them fourfold,
  and an underestimate in an enforcement path is a cap that does not hold; and
  the per-turn framing every provider wraps around a message, without which a
  long history of short turns reserved about a token each.

  What gets billed is provider-specific, and the estimate now says so in one
  place instead of several. Every provider rewrites a request on the way out,
  and the differences are not small: Anthropic discards system-role history
  outright, which is where compaction puts its summary of the entire
  conversation; Gemini drops URL image attachments, folds system turns into the
  next user turn, rewrites every tool schema through a sanitiser that strips
  the metadata a large MCP schema is mostly made of, and attaches a top-level
  image twice in one particular shape of history; Anthropic and Gemini both
  ignore block content on an assistant turn entirely, and Gemini on a system
  turn; OpenAI ignores it on system and tool turns, and drops an assistant
  turn's tool calls when its content is a block array; a tool result carrying
  blocks is JSON-stringified whole by three of the four, base64 image payload
  included, so it costs its real size rather than the flat per-image rate.

  Tool definitions AND an assistant turn's historical tool calls are sized by
  the provider's own conversion function rather than a description of it. No provider sends a definition as it was given —
  OpenAI and Ollama wrap each one in a function envelope, Anthropic renames the
  schema field, Gemini rewrites the schema entirely — and the omitted envelope
  is a few tokens per tool, which a large MCP server turns into hundreds, always
  in the direction that lets a request slip a tight cap. Tool calls diverge
  further still: OpenAI serializes the argument object to a string and embeds
  that in JSON, so every quote inside is escaped twice over, while Gemini sends
  no call id at all. Those conversions are now shared with the providers
  outright, so the estimate is not a copy of what gets sent; it is the same
  function.

  A `tool_result` block sitting in a user turn is no longer charged. Every
  provider's array conversion has a branch for text and a branch for images and
  nothing else — the block is dropped by all four — but the estimator expanded
  its whole payload, so a tool-heavy history could be refused over data no
  provider ever sees. On a tool-role turn, where the array is serialized whole,
  it is still counted, because there it really is sent.

  Mixed-script input is measured by adding its parts rather than taking the
  larger one. Prose was bounded by character count and dense scripts by UTF-8
  bytes, and the guard returned whichever was bigger — so a document combining
  the two was charged for one half and nothing for the other, and adding more
  prose to a CJK-heavy prompt did not move the estimate at all until it
  overtook the dense part. Neither bound changed on its own.

  Each of those was found the same way — one at a time, in review, after the
  estimate was already wrong in production-shaped input — because the rules
  lived as one-off provider conditionals scattered through the estimator with
  nothing tying them to the code they modelled. They are now a single table
  (`core/router/wire-profile.ts`) derived by reading each serializer end to
  end, and its rows are tested by running the real serializers over a marked
  message and looking for the marker in what comes out. A provider that changes
  how it builds a request now fails a test rather than quietly biasing every
  budget decision.

  Per-run accounting is scoped to the run that asked for it. A call still in
  flight when the next task begins was charged to that task's fresh allowance,
  and if its usage pushed the total past the ceiling, the abort that followed
  cancelled the new run's work — a wave that had spent nothing — over a verdict
  about a run that was already finished. Session totals are unaffected: the
  money left the account whichever run asked for it, and a task boundary must
  not become a way to spend past the session cap.

  Token-dense ASCII — base64, hashes, minified data — is knowingly left at the
  prose rate. It tokenizes more densely than that, but the only cheap way to
  spot it is whitespace ratio, which cannot tell a payload from a long URL, a
  pasted code block, or a repeated character that compresses to almost
  nothing. Raising the rate for all of them refuses runs that would have
  completed. The residual under-count is caught by the post-call ceiling, as
  it always was.

  Images are charged a flat rate rather than sized from their bytes. Providers
  bill from decoded dimensions, so byte length misleads in both directions: a
  heavily compressed screenshot can be a few kilobytes and still be billed near
  the megapixel maximum, while a 20 MB photo is downscaled to that same
  ceiling. Sizing from bytes undercounted exactly the images that would slip a
  tight cap.

- **A long call is no longer priced at the short-call rate.** Several
  long-context models charge more past a threshold — Gemini 3.1 Pro is $2 per
  million input tokens up to 200K and $4 above it — and the pricing dataset
  carries those bands. Nothing was passing the input size in to select one, so
  the cheapest band was resolved unconditionally. That understated the preflight
  estimate for exactly the large calls it exists to catch, and, because the same
  function backs `buildTokenUsage`, it also understated the spend Cascade
  reported for those calls after the fact.

  Selecting the band means asking the pricing dataset, not the model object.
  Both the bundled catalogue and the discovery path stamp a model's price by
  resolving that dataset with no input size, which always lands on the cheapest
  band — so the stamped field is not an answer to "what will this call cost",
  and preferring it made the input size irrelevant for every model carrying a
  price, which is nearly all of them. The band is applied as a multiplier on
  whatever price the model carries rather than as a replacement, so a fresher
  rate fetched by live pricing survives instead of being silently swapped for
  the bundled one.

## 0.72.0 - 2026-08-10

### Changed
- **The 20,000-character limit on a prompt is gone.** It rejected exactly the
  inputs Cascade exists for — a pasted document, a full stack trace, a whole
  file — and it did so on every attempt, so for those messages the product
  simply did not work. `systemPrompt` loses the same cap, which a preamble
  assembled from an OpenAI-compatible request's `system`/`developer` messages
  routinely exceeds.

  A ceiling still exists, because the transport has one: socket.io is
  configured with a 2 MB frame limit. That limit fails in the worst possible
  way — an oversized frame is dropped before any handler runs, so there is no
  validation error and no acknowledgement, and the message simply never
  answers. The browser now checks the size itself, just under the boundary and
  in UTF-8 bytes rather than characters, and says how large the message is and
  what to do about it. The authoritative check runs on the encoded payload, not
  the raw text — socket.io JSON-encodes what it sends, and encoding is not
  length-preserving, so text made largely of quotes or backslashes nearly
  doubles on the wire and would otherwise sail past a raw-byte check straight
  into the silent drop.

  Spend is still bounded, but not perfectly: extended context compacts
  oversized input, and the per-run token and cost caps stop a run once they are
  exceeded. Those caps are checked after each model call returns, so a single
  very large input can carry one call past the cap before anything halts the
  run — the ceiling behaves as a stop, not as a pre-authorisation. On a priced
  large-context model a multi-megabyte prompt is the case where that gap is
  worth knowing about.

  `POST /v1/chat/completions` had its own copy of the same 20,000-character
  bound, which would have left it the one path still answering
  `context_length_exceeded` for a prompt everything else accepts. Removed; that
  route's own 4 MB body limit, with its own error, is the real bound.

### Fixed
- **A hosted run no longer fails a node for work it actually did.** Asking for
  a document could end with the run announcing a file write, producing no file
  anyone could find, and then failing the step with "Worker stalled waiting for
  artifact creation. Requesting dynamic tool generation from T2 Manager". Two
  causes, and the file usually did get written:

  Artifact verification resolved a promised filename against `process.cwd()`,
  which is the workspace only in a plain CLI run. The hosted server runs with
  its working directory at the app while the run's workspace is the tenant's
  scratch directory, and the desktop app's is the application bundle rather
  than the folder you chose. So the tool wrote `<workspace>/report.docx` and
  the check looked for `<cwd>/report.docx`, found nothing, retried, and threw.
  Verification now asks the tool registry for the root every tool was
  configured with, which is by definition where the file went.

  And `generate_document` was registered in hosted runs at all. It registers
  outside the `enabledTools` allowlist deliberately — that list guards tools
  reaching the machine, and this one only writes into the run's own workspace —
  but a hosted workspace is an ephemeral scratch directory with no route
  serving a file out of it. Its presence also made the worker *require* a file
  artifact, so a subtask naming a filename was held to a standard it could not
  meet. Hosted runs deliver files through the `file:` fence instead, which the
  browser already renders into a real .docx/.pptx/.xlsx on download.

- **A validation error now names the field it is about.** The whole message a
  user got was `String must contain at most 20000 character(s); Number must be
  less than or equal to 200000; Number must be less than or equal to 200000;
  Number must be less than or equal to 200000` — four anonymous sentences,
  three of them identical, describing constraints on none-of-them-says-which
  of about twenty fields. Zod's `issue.message` describes the constraint and
  never the path, and both the socket handler and the OpenAI-compatible
  endpoint joined messages alone. They now render the path too, so the same
  failure reads `tierParams.t1.maxTokens: Number must be less than or equal to
  200000`.

- **A per-tier token limit set too high no longer breaks every message.** The
  server caps `maxTokens` at 200,000 per tier; the Settings input was
  `min={1}` with no maximum, and the preference store accepted anything above
  zero. So a larger value saved without complaint and then failed validation
  on every single run — and because the error did not name the field, there
  was nothing connecting a chat that had stopped working to a number in a
  panel the user had no reason to suspect. The input now carries the limit and
  the store clamps to it.

  Clamping on save alone would have fixed nothing for anyone already affected:
  their value is in `localStorage` and is only ever read back, never rewritten
  unless they happen to reopen Settings and save. Redeploying the server does
  not touch it either — it is in the browser. So the value is clamped on READ
  as well, which repairs an existing one on the next page load.

- **The download buttons stop falling back to a GitHub link after a redeploy.**
  This was not a regression in the buttons; it is the designed fallback firing
  because the release lookup could not resolve. Two causes, both fixed:

  The call to GitHub's API was unauthenticated, which is limited to 60 requests
  per hour **per IP** — and a shared host's egress IP is shared with every
  other tenant on it, so the budget could be spent by traffic that has nothing
  to do with this service. A `GITHUB_API_TOKEN` (no scopes required; it reads a
  public release) raises that to 5,000/hour and makes it ours. Unset, the old
  unauthenticated behaviour is unchanged.

  And the cache was in-process only, so it could not help a process that had
  not already succeeded once. A redeploy started cold, and the 24-hour
  stale-serving window had nothing to fall back to if that first fetch failed —
  which is exactly when the fallback is most visible. The last good manifest is
  now written under `DATA_DIR` (atomically, via a temp file and rename) and
  read back at startup, so a restart begins warm. What comes off disk is
  re-validated against the same trust check a fetched manifest gets, since the
  site renders those URLs as links.

- **The handoff courier is bounded by memory, not just by record count.** The
  store capped how many pending transfers it held (5,000) but not how large
  they could be — fine while the body parser held each one under 100 KB, and no
  longer fine now that the parser accepts what the validator advertises. At the
  per-transfer ceiling that is roughly 2.5 GB retained for the full 15-minute
  expiry, on an endpoint that needs no account and whose rate limit is per-IP,
  so spreading requests across addresses walks straight past it. There is now
  an aggregate character budget alongside the record count: the two bound
  different shapes of load — many small transfers, or few enormous ones — and
  only the pair covers both.

- **Transferring a chat between devices no longer shortens it.** The handoff
  courier sliced every message at 20,000 characters — mirroring the prompt cap
  removed above — so a transferred conversation containing a pasted document
  arrived with only its opening, persisted as the whole turn, with nothing
  anywhere saying so. It now refuses a transfer it cannot carry rather than
  quietly changing what the conversation says — and both handoff routes get a
  body parser sized to what they accept, since they ran through the 100 KB
  default and would have rejected a long transfer at the middleware before any
  of that validation could speak.

- Dropped the stale `GITHUB_MODELS_TOKEN` entry from the server's
  `.env.example`, missed when the provider was removed in 0.71.0.

## 0.71.0 - 2026-08-06

### Removed
- **The GitHub Models provider is gone, because the service is.** GitHub
  [fully retired GitHub Models on 30 July 2026](https://github.blog/changelog/2026-07-01-github-models-is-being-fully-retired-on-july-30-2026/).
  `models.github.ai` no longer answers, so the provider could not list a single
  model or serve a single completion — it was an option in every provider
  picker that could only fail.

  Removed across all four surfaces: the SDK provider and its router, selector,
  TPM, live-data and profiler wiring; `cascade init`, `cascade doctor` and the
  REPL's model refresh; the desktop Settings and Onboarding pickers; and the
  cloud KeyVault, run payload schema and `GITHUB_MODELS_TOKEN` env var. Six
  named provider types remain.

  **If you pinned a tier to `github-models:<model>`, that pin now fails to
  resolve and names the provider** rather than silently falling through to
  something else — repoint it at a provider you have configured.

  **This removes nothing you can still reach.** Anything that speaks the
  OpenAI chat-completions format is still supported through the
  `openai-compatible` provider, which takes any base URL, makes the API key
  optional for local servers, and discovers models live from the endpoint's own
  `/models`. That covers hosted APIs (Groq, Together, Fireworks, DeepSeek,
  Mistral, OpenRouter, xAI, Perplexity, Cerebras…) and local runtimes
  (llama.cpp, LM Studio, vLLM, text-generation-webui) alike. The six named
  types are the ones with bespoke wire formats or bundled catalogs — not the
  limit of what Cascade can talk to.

  Several router behaviours that were introduced for this provider are
  genuinely generic and were kept, with their tests repointed at
  `openai-compatible`: a `provider:owner/model` pin keeps slashes in the model
  id intact, a live-discovered model stays out of Cascade Auto's scored pool
  while remaining reachable by an explicit pin, the TPM reservation is capped
  at the model's real `maxOutputTokens` rather than an uncapped per-call
  override, `getNextFallback()` widens past a dynamically-resolved pin, and
  `selectVisionModel()` finds a live-discovered vision model.

  **This is a minor bump, not a patch, and deliberately so.** Removing a member
  from the exported `ProviderType` and from the accepted `providers[].type`
  values breaks compilation for code that named it. Shipping that as 0.70.1
  would have handed it to everyone on `^0.70.0` automatically, which for a
  pre-1.0 package resolves to `>=0.70.0 <0.71.0`.

### Fixed
- **Upgrading no longer breaks an install that used the retired provider.**
  Narrowing a type is a build-time change; it does nothing to the values
  already saved on disk and in browsers, and every one of those stores is read
  back without validation. Left alone, the removal above would have been
  actively hostile to exactly the users who had adopted the provider:

  - **The CLI and desktop app would not start.** `ConfigManager.load()` hands
    the parsed `.cascade/config.json` straight to `validateConfig()`, which
    *throws* on an unknown provider type — so the CLI died at launch and the
    desktop app reported "Could not load Cascade config" with no route to
    repair, because the config manager Settings would repair through never
    finished constructing. Retired types are now stripped from the raw object
    *before* validation, and the cleaned file is written back so it happens
    once.
  - **The machine-global credential store would put it straight back.**
    `~/.cascade-ai/credentials.json` is merged in *after* validation and never
    passes through the schema at all, so cleaning only the workspace file would
    have fixed nothing for anyone whose key was stored globally — the entry
    would be gone from disk and back in memory a few lines later, on every
    load, in every workspace. It is now filtered and rewritten too.
  - **A tier pin would fail every request.** `models.t1` and friends store a
    plain `provider:model` string that survives any provider-list filter. A pin
    naming a retired provider is now cleared, returning that tier to Auto.
  - **The hosted web app could not chat at all.** The browser key vault is raw
    JSON in `localStorage`, read back with no validation and sent verbatim on
    every run — so the server's own provider enum rejected the whole payload
    until the user happened to open the vault and delete the row by hand.
    Account sync made it recurrent: a restore merged the decrypted provider
    array without filtering, reintroducing the dead entry into an
    already-cleaned vault. Both paths now strip retired types, the cleaned
    vault is persisted, and a one-time dismissible notice explains what was
    removed and what to use instead — a key silently disappearing reads as
    data loss.
  - **An encrypted account-sync blob would reintroduce it on CLI and desktop.**
    A sync blob is a snapshot of whatever the pushing device held, so one
    pushed before the retirement still carries the provider entry *and* the
    `provider:model` tier pins naming it — and nothing between the decrypt and
    the merge validated either. On the CLI that surfaced as a validation throw
    inside a `catch` written for a wrong passphrase, so `cascade sync pull`
    told the user to check a passphrase that was correct. On desktop the merged
    values were copied into the **live** config before persisting, reinstating
    the dead provider for the session and writing a file the next load had to
    repair. `applySyncBundle()` now sanitises the bundle — the one function all
    the native surfaces go through — and reports what it dropped, so both can
    say what was skipped instead of discarding it silently.

  Also fixed: `cascade sync pull` no longer reports every downstream failure as
  a decryption failure. The `try` scoped only to the decrypt now, so an apply
  error says what actually went wrong.

- **The migration itself no longer leaks credentials into the workspace.** It
  used to persist through the same `save()` that runs at the end of config
  load — by which point the in-memory config has been enriched with keys from
  the environment and from the machine-global credential store (kept `0600` in
  `~/.cascade-ai`). Serializing that enriched object wrote those secrets into
  `.cascade/config.json`, which may be `0644`, for a project that never had
  them: opening any workspace after upgrading would copy a global OpenAI key
  into it. The cleaned file is now written from the *raw* parsed config inside
  `loadConfig()`, before any enrichment happens.

  The hazard predates this release — the same late `save()` already ran for the
  MCP-rename migration — but a retirement fires for every upgrading user rather
  than on a rare name collision, which is what made it worth closing here.

  Four more edges in the same migration, all of which would have made an
  upgrade worse rather than better:
  - **A read-only config directory aborted startup.** The write is best-effort
    now, matching how credential syncing already treats an unwritable home: the
    in-memory config is clean, so the run proceeds and migrates again next
    launch.
  - **A pin written in another case survived.** `GitHub-Models:openai/gpt-4o`
    was a *valid* pin, because pin parsing lowercases the provider prefix. The
    migration compared raw case and stranded exactly those, leaving the router
    to reject the pin or misread the literal id as another provider's.
  - **Losing your only provider looked like a fresh install.** An emptied list
    made the config manager inject a keyless Ollama entry, which counts as
    "usable" without checking the daemon exists — so both the setup wizard and
    the headless no-providers guard were skipped and the run reached the router
    with no model at all.
  - **Cached models for the retired provider blocked discovery.** The REPL only
    re-discovers when its cache is empty or a day old, so leftover rows read as
    "populated" and the providers that replaced it showed zero models. They are
    purged on migration.

  The notice is also retained for a UI to display rather than only logged: the
  REPL clears the terminal immediately after loading, and the desktop emits
  from a process with nothing to draw on. Both desktop and browser sync now
  report what a pre-upgrade blob had removed from it, instead of saying only
  "Applied" — the CLI, desktop and web restore paths all explain it now, so
  none of them is the one place a key vanishes unannounced.

  **The desktop explains the migration whether or not setup reopens.** The
  notice was routed only into the onboarding screen, which appears solely when
  *nothing* usable is left — but the common case is a provider removed while
  others remain, where onboarding never opens and the one-shot notice was
  consumed and discarded. It now also shows as a dismissible bar in the normal
  app shell, so a vanished key or a reset tier pin is explained in the case
  that affects most people.

  **A rejected setup no longer closes anyway.** Refusing to mark onboarding
  complete happened in the Electron main process, while the wizard's own Redux
  state closed the screen 1.2 seconds later regardless — so the guard only took
  effect after an app restart and the live window walked into providerless
  chat. The completion decision is returned to the renderer and the wizard
  honours it, staying open with a reason when a choice leaves nothing usable.

  **Desktop onboarding can now save the keyless options it advertises.**
  `cascade:setConfig` only wrote a provider when an API key was present, so
  picking Ollama — described in the wizard as "no API key needed" — saved
  nothing, while the "setup finished" flag was written regardless. The wizard
  therefore claimed success for a run that changed nothing. Keyless types are
  saved without a key now, and completion is recorded only when the config can
  actually serve a run, so "Auto" (which maps to no provider at all) no longer
  closes setup over an empty list.

  **Stale cached models are cleared even when nothing was migrated.** The purge
  was gated on a migration having fired, which missed the person who had
  already deleted the provider from their config before upgrading: no
  migration, but the rows were still in the database, and the REPL treats any
  non-empty, non-stale cache as authoritative — so the providers they *did*
  have showed no models for a day. Rows for known retired types are now cleared
  on every load.

  **The desktop reopens setup when the migration leaves it with nothing.** Its
  "onboarding finished" flag recorded that setup was completed once; it said
  nothing about whether the provider chosen then still exists. So a desktop
  install whose only provider was GitHub Models opened straight into the app
  with no provider, no wizard, and no explanation. The flag is now combined
  with the same "is anything usable?" check the CLI makes, so setup reopens
  whenever there is nothing to run with — whatever emptied the list — and the
  migration notice is shown on that screen, next to the thing the user is being
  asked to redo.

  The notice now reaches the CLI as a startup message inside the REPL rather
  than a console line the screen clear erases a moment later, and a vault whose
  cleaned copy cannot be written back still returns the keys it just parsed —
  a refused `localStorage` write used to discard every provider for the
  session, which is a far worse outcome than migrating again next load.

  And the hosted server no longer fails a run outright because the client is
  older than it is. A browser tab left open across a deploy keeps sending its
  in-memory provider list until the page is reloaded, and the localStorage
  migration only runs in freshly loaded assets — so the narrowed enum rejected
  every run from that tab even when it also carried a working provider. The
  retired type is filtered out of the payload before validation instead. A
  request whose *only* provider was retired is still rejected: the filter runs
  before the "at least one" check, so "nothing left to run with" remains an
  error rather than becoming a silent empty run.

- **An Anthropic OAuth login no longer reads as "no providers configured".**
  `cascade link` stores an adopted subscription token in `authToken`, and the
  Anthropic provider accepts it as readily as an API key — but the shared "is
  anything usable?" check counted only `apiKey`. So an install whose single
  credential came from `cascade link` was treated as unconfigured everywhere
  that check is asked: `cascade run` aborted with "No providers configured. Run
  `cascade init` first", the REPL relaunched the setup wizard on every start,
  and the desktop app now reopened its full-screen wizard over a config that
  runs fine. A token counts as a credential.

- **A second config load no longer inherits the first one's migration.** The
  "what did this load migrate out?" flag was set but never reset, and two
  places read it as a statement about the load in progress. `startRepl()`
  reloads through the same config manager after its setup wizard, so the
  migration was announced a second time over a file that was already clean —
  and, worse, an empty provider list on that later load was read as "emptied by
  the retirement", which suppresses the keyless Ollama fallback. The same
  instance therefore behaved differently from a freshly constructed one on
  identical files. It is now reset on entry to every load.

- **A sync pull no longer claims it reset a tier pin it left alone.** Stripping
  a dead pin out of the incoming bundle is not the same as clearing it in the
  result: the merge is `{ ...config.models, ...bundle.models }`, so deleting an
  incoming key just lets the receiving device's own pin for that tier through.
  Keeping that local pin is right — it is still valid, and discarding it
  because a stale remote snapshot happened to name a dead provider for the same
  tier would be data loss caused by garbage input — but the CLI and desktop
  then announced "reset T1 to Auto" over a pin that was still in place and
  still in effect. The report is now derived from the merged result, and a pin
  that survives the merge still naming a retired provider is cleared there,
  since that one is dead whichever side it arrived from. Native-only: the
  browser's sync bundle carries no tier pins.

- **A reopened desktop setup no longer forgets your workspace.** The wizard
  started its directory field blank, which was right when it only ever ran on a
  first launch — but it now reopens on configured machines when a migration
  empties the provider list. Its first save fires from the key-verification
  step, *before* the workspace question is even shown, so the blank overwrote
  the stored directory and the next launch silently fell back to the home
  directory. The field is seeded from the existing workspace, and a blank value
  is no longer written over a saved one on either side of the IPC boundary.

## 0.70.0 - 2026-08-06

### Added
- **`POST /v1/chat/completions` — an OpenAI-compatible endpoint.** Anything that
  already talks to OpenAI can now talk to Cascade: point a client's `base_url`
  at a Cascade server's `/v1`, use a Cascade access token as the API key, and
  the official Python and JS SDKs work unchanged, streaming and not. `GET
  /v1/models` serves the catalog so clients can discover it.

  **`model` names a routing mode, not a model** — `cascade` (full orchestration,
  balanced), `cascade-fast` (one mid-tier model, no orchestration) and
  `cascade-quality` (orchestration biased to quality). Cascade picks a model per
  subtask; that is the product, so letting a caller name `gpt-4o` would either
  be a lie or would turn the orchestrator off. An unrecognised name returns a
  `404 model_not_found` in OpenAI's own error envelope rather than falling back
  to `auto`, because a request that asked for one thing and silently got billed
  for a full orchestration has no way to notice. Unsupported parameters (`n > 1`,
  `logprobs`, `tools`, `response_format`, …) are rejected for the same reason —
  though their **no-op defaults** (`n: 1`, `top_p: 1`, penalties at `0`) pass
  through untouched, since that is a wrapper filling in fields rather than a
  request. `temperature` and `max_tokens` do have an honest home and are mapped
  onto the per-tier generation knobs.

  **The endpoint runs unattended, and that required removing listeners rather
  than adding a flag.** The SDK's interactive gates already treat "nobody is
  listening" as "proceed": `cascade.ts` returns each gate's default the moment
  `listenerCount(...)` is zero — escalation resolves to `skip`, context approval
  and plan approval to proceed. The run pipeline attached those listeners
  unconditionally, which is exactly the wrong shape for an HTTP caller that has
  no way to answer them: an escalating run would hold the connection open for
  the full five-minute escalation timeout and then resolve as `timeout` —
  strictly worse than the `skip` it gets for free with nothing attached. Runs
  now take an `interactive` flag (default on, so the web UI's gates are
  untouched) and the HTTP path attaches no gate listener at all. It is invisible
  in normal use, since it only fires when a worker actually escalates, so a test
  asserts the listener counts directly instead of waiting to find out.

  **Provider keys are read from the environment only on a single-account
  instance.** On a self-host the operator and the caller are the same person, so
  the operator's own keys are the obvious source; the moment a second account
  exists that key would pay for someone else's runs with no per-user accounting,
  so it stops — automatically, per request, and logged at boot so the rule is
  visible rather than inferred. Multi-account instances keep the product's
  bring-your-own-key model, and any caller can pass keys per request through the
  SDK's `extra_body`. Either way the request is validated by the same Zod schema
  the socket path uses, so an API run can never build a payload a socket run
  could not.

  Streamed deltas come from the presenter tier and are **reconciled** against the
  run's authoritative output before the stream is allowed to end: identical ends
  normally, an answer that extends what streamed gets the remainder, and a stream
  that *diverged* terminates with an error rather than a `stop`. SSE cannot
  retract bytes already sent, so appending a correction after them would make a
  client assemble a mangled answer and read it as complete — a visible failure is
  the better outcome, and both official SDKs raise on it. Every reply carries a
  `cascade` block naming the tier and model that actually served it and what the
  routing saved; it rides the terminal frame, so cost is on every stream while
  the choices-less token-usage frame stays opt-in behind
  `stream_options.include_usage`, as the streaming shape defines it.

  Reusing the existing run pipeline needed one narrowing: `ChatRunDeps.socket`
  was typed `socket.io`'s `Socket`, though every use in the file is a
  fire-and-forget `emit` plus a pair of `on`/`off`. It is now a structural
  `RunSocket` that a real `Socket` satisfies unchanged, which is what lets the
  HTTP side supply an SSE-backed implementation instead of forking `runChatTurn`.

  A stateless caller's prior turns ride the run payload as `seedHistory` rather
  than being written by the route, so they are persisted **inside**
  `runChatTurn`'s admission boundary. `checkDailyLimit` and `beginRun` run first
  and deliberately touch nothing before they pass; seeding outside that boundary
  meant a request over its daily cap returned 429 having already written its
  whole transcript — repeatable at will, charged to nobody, and invisible until
  the disk filled.

### Fixed
- **Parsing an `Authorization: Bearer` header was quadratic in its length.**
  `/^Bearer\s+(.+)$/` reads as harmless, but `\s+` and `.+` both match a space,
  so for a value that ultimately fails to match the engine had to try every way
  of splitting a long run of spaces between them. Measured on the real header
  path: 10k spaces took 121 ms, 40k took 1.8 s, 120k took 15.9 s — and this runs
  on every authenticated request, including the unauthenticated attempts, so it
  is the one input a caller controls for free. The scheme and the token are now
  split on the first whitespace by index, which has no split to explore and is
  linear; the parse is otherwise unchanged, down to refusing a value carrying a
  newline. Found while adding the OpenAI-compatible endpoint above, which routes
  a second caller through the same function.

## 0.69.0 - 2026-08-06

### Added
- **`docker compose up` now self-hosts the web app.** There was no general path
  to run it: the only Dockerfile was Railway-specific (root user, no
  healthcheck, driven by `railway.json`), and there was no compose file and no
  `.env.example` at all — so running the web app yourself meant cloning the
  monorepo and reverse-engineering the environment from `env.ts`. A root
  `Dockerfile` (multi-stage, non-root, healthchecked against the real `/health`
  route), a `docker-compose.yml` with a named volume for the SQLite database and
  uploads, and an `.env.example` covering all 18 variables the server actually
  reads now make it one command.

  **The compose file publishes to `127.0.0.1` only, and the sign-in bypass ships
  commented out.** These two go together: a fresh self-host has no OAuth
  configured, so the documented way in is `CLOUD_DEV_BYPASS`, which
  authenticates anyone who can reach the port with no credential at all.
  Defaulting to `0.0.0.0` with that enabled would hand the whole local network a
  sign-in-as-anyone endpoint on the first `docker compose up`. Enabling it is
  now a deliberate, documented step, which also matches how Cascade already
  binds its CLI dashboard.

  **CI builds and boots the image on every pull request.** The rest of the
  workflow runs the build commands directly, which proves the code compiles but
  says nothing about whether the image the README tells people to run actually
  assembles and starts — a `COPY` pointing at a path that stopped existing would
  reach users rather than CI. The new job builds it, runs it, waits for
  `/health`, and asserts `GET /` returns the built SPA shell rather than a 404,
  since a build stage that silently skipped the web build would still pass a
  health check.
- **The task graph now leaves the SDK.** `tier:status` carries three new fields:
  `nodeId`, `dependsOn` and `waveId`. Until now the orchestrator compiled a
  typed dependency graph, executed it in waves, and then told every surface only
  who was working — never what anything waited for, nor what ran at the same
  time as what. `dependsOn` existed solely inside `src/core/orchestration/` and
  reached no client at all, so no surface could draw the structure even in
  principle.

  `nodeId` is a **separate id space from `tierId`**, and that distinction is the
  whole reason the fields are usable. `tierId` identifies a tier *instance*
  (`T2_a1b2c3d4`, minted per construction); `nodeId` identifies the *work*
  (`s1`), which is what dependency edges name. Sending `dependsOn` without it
  would have produced a graph whose every edge pointed at a node that never
  appears in the stream.

  Both `tier:status` payloads carry them — the terminal-status one and the
  progress-update one, which are built at different call sites with different
  shapes. A field on only one arrives intermittently, which is harder to consume
  than one that never arrives, so a test asserts both.

  Nothing renders a graph yet; this is the data becoming available. Consumers on
  all four surfaces (CLI tree, desktop store, cloud web activity, dashboard
  socket) now carry the fields through instead of dropping them, including the
  one transport that reconstructs the payload from positional arguments and
  silently discarded anything unnamed.

### Fixed
- **Work that was skipped is no longer reported as work that failed.** When a
  section fails, everything downstream of it is skipped rather than run into the
  same wall — that has been true since the dependency contracts shipped. What
  the user was *told*, though, was that those sections `FAILED`: the skip was
  recorded as a failure with the real explanation flattened into a prose string,
  so a single broken section made three more look broken too. Skipped work is
  now `BLOCKED`, a terminal state of its own that means "never attempted, cost
  nothing, says nothing about whether it would have worked".

  The cause is carried as data rather than prose, and by **title** rather than
  by internal id — the previous message read `Blocked by: s1`, naming a section
  the user has never seen, twice.

  Three surfaces were showing this wrongly, each differently:
  - The hosted web app matched status names by substring and `BLOCKED` matched
    none of them, so skipped sections fell through to the in-progress mark and
    sat there spinning for the rest of the session.
  - The desktop app kept its own copy of the status list, so blocked nodes
    rendered as grey "not started" and were never eligible for "clean up
    session" — they stayed on the graph permanently.
  - The CLI tree kept a third copy and simply drew nothing.

  All three now read the status vocabulary from one place, so the next addition
  is a compile error rather than a silent fallback. Blocked work is drawn muted
  and labelled *skipped*, deliberately not in the error colour.

- **A blocked section could be compiled into the final answer as though it were
  finished work.** The filter selecting sections to write up asked for
  `status !== 'FAILED'`, which was only accidentally right while FAILED was the
  only unproductive state. A never-attempted section passed it, so an empty
  summary was handed to the compile step as if a manager had written it — and a
  run whose first section failed stopped reporting failure at all, because the
  sections blocked behind it now looked like output. The three places that ask
  this question now share one predicate, stated positively: a new status has to
  opt *in* to counting as content.

### Added
- **The desktop app downloads from the site instead of from GitHub.** "Download
  desktop app" used to be a link to the releases page, which answers "I want the
  app" with twenty files: two `.dmg` builds that differ only by a CPU
  architecture the visitor is expected to know, two `.exe` files of which only
  one installs anything, and fourteen `.blockmap` and `latest*.yml` files that
  are the auto-updater's private business. Picking correctly required knowing
  more about the build system than about the product.

  The landing page now has a download section that names one file and offers it:
  the platform is detected, the size and version are shown, and the other builds
  are one disclosure away rather than a page away. On macOS the architecture is
  read from client hints where the browser provides them (Chromium) and
  otherwise defaults to Apple silicon with the Intel build offered directly
  beneath — a guess that is right most of the time and cheap to correct, rather
  than a detection that quietly hands half of Mac users the wrong file.
  Android, iOS and iPadOS get no primary button at all: their user-agent strings
  say "Linux" and "Mac OS X", and a confident button there would hand a phone a
  desktop installer. An iPad in desktop mode is the hard case — it sends the
  same user-agent a MacBook does, with no iPad token anywhere — so it is
  separated by touch points (0 on a Mac, 5 on an iPad) rather than by the
  string, which genuinely cannot tell them apart.

  Each build also gets a stable URL — `/download/mac-arm64`, `/download/win-x64`
  — that always means "the current build for this platform", so a link in a
  README or a message does not go stale when a release ships.

  The bytes still come from GitHub's CDN; `/download/:target` answers a 302
  rather than proxying. Streaming ~150 MB per click through the app server would
  put every download on the hosting egress bill and hold a connection open for
  the length of a large file transfer, which is a poor trade for hiding a
  hostname.

  The release is resolved through GitHub's API at most once every 15 minutes on
  the happy path, and at most once every 2 minutes while that API is failing —
  unauthenticated callers get 60 requests an hour, so asking per page view would
  exhaust it in a minute of real traffic. Both halves matter: a success-only TTL
  paces nothing during an outage, because it is exactly then that no successful
  fetch ever updates it, so every arriving request would try again and wait for
  its own doomed call before falling back. A previously resolved list keeps
  being served for a day if the API stays down, since release assets are
  append-only and a slightly stale list still points at files that exist. If it
  cannot be resolved at all, the section falls back to the same releases link it
  replaced.

### Changed
- **The landing page now cascades instead of just saying it does.** The old page
  described three tiers in a row of three equal, centred cards — the layout of
  any SaaS page with the word applied on top. Everything below the hero now hangs
  off a spine that runs down the page: the accent walks azure → sky → teal with
  the tiers, nodes light as each section arrives, and the tier cards step
  progressively rightward so the structure of the product is the structure of the
  page. On narrow screens the step collapses to a coloured left border, which
  keeps the hierarchy without the horizontal room.
- **The hero shows a run rather than asserting a number.** A compact diagram
  plays once: a prompt becomes a plan, fans out to three workers on different
  models, and lands with its real cost and saving. It freezes on the finished
  state — a permanently looping animation competes with the copy forever.
- **Added the three things other orchestrators hide.** Blocked work (skipped
  because an upstream failed, naming the cause and costing nothing), resume
  (finished sections that survive an interruption), and the routing rationale.
  These are the product's actual differentiators and the site mentioned none of
  them; it sold a graph, a timeline and logs, which every agent framework has.
- **`/docs` and the landing page are one design again.** Both hang their content
  off the same tier-coloured spine, and the docs page picked up the phone
  breakpoints it was missing. The two surfaces carry separate copies of the
  colour ramp — the docs page is self-contained inline CSS on purpose and cannot
  import from the web app — so a test now reads both and fails if they ever
  disagree.
- All new motion respects `prefers-reduced-motion`: the spine renders complete
  and static, the run diagram starts finished, and section reveals are skipped
  entirely rather than left waiting on an animation that never plays.

### Added
- **A section no longer runs after the section it depends on has failed.** The
  scheduler only ever knew "the upstream promise resolved", which is a different
  question from "the upstream worked" — and T1 deliberately catches worker
  errors into an ordinary `FAILED` result so one dead section cannot crash the
  run. That resolved value released the dependents anyway, so "run the
  integration tests" would start after "implement the API" had failed outright,
  fail in turn, and bill for the privilege.

  Dependents of a failed node are now skipped, transitively, and reported with
  the chain that blocked them, so a section two hops downstream explains its
  real cause rather than blaming its immediate parent. `PARTIAL` deliberately
  does not block: a degraded-but-real section can still feed the next one, and
  cancelling that work would cost more than letting it try. Blocked sections get
  a real result so review and compilation still account for them instead of them
  vanishing from the plan — and no tokens are spent on them.

  Failure awareness is opt-in per caller: a scheduler given no classifier
  behaves exactly as before, so T2's subtask waves are unchanged.

### Fixed
- **A breaker trip counted as a successful run.** The circuit-breaker path
  degrades rather than throwing, so it fell through to the same "reached the end
  normally" assignment as a clean finish. A breaker opening on the first
  operation completes no section and writes no replacement checkpoint, yet still
  deleted the claim it should have preserved.
- **A resumed run's checkpoint dropped everything it had inherited.** It saved
  only the sections THIS attempt finished, so a resume that completed one more
  section and was interrupted again settled the claim and discarded the earlier
  attempts' work — the third try re-did, and re-paid for, what two runs had
  already produced. Checkpoints are cumulative now, keyed by node id so a re-run
  section supersedes its inherited copy, and the original prompt travels forward
  rather than each resume nesting the last continuation inside a longer one.
- **Blocking was still ordered by provider latency.** Applying failures after
  the wave was not enough: parallel workers recorded them in completion order,
  so for two failed siblings converging on one node, whichever provider returned
  first became that node's sole recorded cause. Outcomes are now collected by id
  and processed in graph order, and a node blocked by several failures names all
  of them.
- **Blocked sections never reached a terminal state in the UI.** They were
  synthesized after the scheduler finished, bypassing the progress and
  tier-status lifecycle, so the Cockpit left them looking pending even though
  the final result accounted for them. They now go through the same hook as
  executed sections — advancing progress and emitting a terminal status —
  without constructing a manager or spending a token.
- **A rating could be credited to the wrong kind of work.** The model selections
  were snapshotted at run completion but the task type was not — it was read
  from `lastProfile` at rating time, which the next run has very likely already
  overwritten. Rating run A after run B started recorded A's models under B's
  task type, teaching the router that a coding model is good at creative writing
  from a rating that never said so. The type is now snapshotted with the
  selections and consumed as one immutable pair.
- **Three more paths could still lose a resume checkpoint.** `save()` swallowed
  filesystem errors and returned void, so a full disk looked identical to a
  successful write and the original claim was settled with no replacement on
  disk; it now reports whether the atomic rename actually landed. `runError ==
  null` was being read as "the run succeeded", but the cancellation and budget
  handlers null it deliberately and the breaker path never sets it, so an
  immediate interruption with no output deleted the claim it should have kept;
  normal completion is now tracked separately. And `resumeRun()` — the SDK and
  headless path — had no failed-start catch, while `run()` awaits `init()`
  before entering its own `finally`, so a failure there left the claim hidden
  until stale reclamation.
- **Two model selections never reached the rating snapshot.** `selectModel()`
  had early returns for vision routing and for the no-candidates fallback that
  skipped the recording step, so a vision-routed run had nothing to rate at all
  and a fallback choice was silently missing from the feedback meant to teach
  the router. Every exit records now.
- **Rating a run twice counted it twice.** An explicit rating is weighted 3x by
  recording three samples, so a double submit injected six — a stutter on the
  button counted as two opinions. The snapshot is consumed, making the second
  call a no-op that reports false.
- **A failed resume could still lose the work it was recovering.** The claim was
  settled unconditionally at the end of the run, but a resumed attempt that dies
  on its first provider call completes no section and produces no output, so no
  replacement checkpoint is written — and settling anyway deleted the original,
  which still held the finished sections. The claim is now released instead of
  settled unless the run succeeded or left its own checkpoint. `/continue` also
  hands the claim straight back if the run never starts, rather than leaving it
  unavailable for the full lease timeout.


- **Rating a run did nothing.** The run finalizer called `recordRunOutcome()`,
  which cleared the only map of which models a run had selected — and an explicit
  thumbs-up/down necessarily arrives *after* the run finishes. So every rating
  iterated an empty map, recorded nothing, and reported failure. The 3x-weighted
  user signal never reached the tracker at all. Selections are now handed to an
  immutable last-completed-run snapshot instead of being dropped.
- **The verification retest re-graded facts already settled.** After a failed
  self-test the correction path called `selfTest()` without the pending-criteria
  list, so it defaulted to the full acceptance set — handing the model back the
  criteria `stat` had already decided. That is exactly the "invite the model to
  overturn a fact" the deterministic ladder exists to prevent, reappearing on
  the retry path.
- **A resume checkpoint could be lost mid-recovery.** Claiming a checkpoint
  deleted it before the resumed run existed, so a crash in that window destroyed
  the only recovery record — in the mechanism whose whole purpose is surviving
  crashes. Claims are now leased: the file is hidden from other claimers but
  stays on disk, released if the resume fails to start, discarded only once the
  resumed run owns the work, and reclaimed automatically if the claiming process
  dies.
- **Video generation failed outright for any clip under 4 seconds.** Veo accepts
  4-8s and rejects anything else with `durationSeconds is out of bound`, but the
  clamp floor was 1 — so a model asking for a 2-second clip produced a
  guaranteed 400. Media is billed per attempt and therefore never retried, so
  the user got a hard, unrecoverable failure for a value Cascade itself chose to
  send. The clamp now matches the provider's real bounds.

## 0.68.0 - 2026-08-04

The orchestration series: a typed task graph and one scheduler, a deterministic
rung on the verification ladder, and durable resume. One release for the whole
series rather than a bump per step, since a bump on `main` publishes npm and
rebuilds all three desktop installers.

### Changed
- **Generated images and videos are no longer saved to your storage the moment
  they're made.** A hosted run's media sink used to call `checkStorageQuota` and
  create a permanent `files` row the instant `generate_image` / `generate_video`
  returned, so every picture the model produced — including ones nobody asked to
  keep — was irreversibly metered against a 10 MB free plan with no opt-out, and
  a video bigger than the whole plan cap failed the run outright. Media now gets
  the same deal every other generated artifact already had (see
  `docs/file-generation.md`): free to view and download, metered **only** when
  the user explicitly saves it.
  - **Pending media area** (`cloud/server/src/pending-media.ts`, new
    `pending_media` table): the bytes land in the tenant's `tmp-media/`
    directory with a row carrying an `expires_at`. It is invisible to
    `sumUserFileBytes`, so generation spends no quota at all. Server-held rather
    than browser-held because — unlike a `.pdf`/`.xlsx` export, which the
    browser re-renders from the model's own text — a generated image is real
    binary the browser never had a source for; it therefore survives a page
    refresh, so reloading mid-chat doesn't lose the picture.
  - **Save is the metered action.** `POST /api/files` — the exact route, helper
    and 413-at-cap behaviour the existing text/office "unsaved artifact" cards
    already save through — now also accepts `{ pendingMediaId }`, promoting the
    row into a real `files` row and running `checkStorageQuota` **at that
    moment**. Promotion keeps the id, so the `![alt](/api/files/:id)` the model
    already wrote into the transcript resolves before and after a save.
  - **One URL for both states.** `GET /api/files/:id` transparently serves saved
    files and still-pending media (owner- and expiry-scoped), so nothing that
    renders a transcript — the chat, the Files panel, the client-side
    `.pptx`/`.docx` exporters — has to know whether Save has been pressed.
    `DELETE /api/files/:id` likewise discards pending media.
  - **Expiry**: unsaved media is deleted (row *and* bytes) after
    `PENDING_MEDIA_TTL_MS` — 24 hours, the shortest window that still spans an
    overnight gap. Cleanup is opportunistic at the natural entry points (the
    convention the native-auth and MCP-OAuth stores already follow) *and*
    periodic — an hourly sweeper started in `index.ts`, because an asset nobody
    ever opens again would otherwise sit on the volume forever.
  - **A separate, larger allowance** (`PlanLimits.pendingMediaBytes`: 64 MB free
    / 512 MB Pro) caps unsaved media. Self-expiry bounds how long unmetered
    bytes live, not how fast they arrive; this is the rate ceiling, and it is
    not extra storage — saving still costs quota.

### Added
- **An interrupted run no longer throws away the work it already finished.**
  Resume state used to be a single in-memory field, set on exactly one path (the
  budget cap), so the two interruptions people actually hit — a crash and Ctrl-C
  — lost every completed section, and even a budget stop was lost the moment the
  process exited. The work was on disk; the knowledge of what had been done was
  not, so the next attempt re-planned and re-paid for all of it.

  Checkpoints are now written durably for all four ways a run can stop: the
  budget cap, cancellation, an unexpected error, and the provider circuit
  breaker. `/continue` picks them up across a restart, and the resumed run is
  told which sections are finished and what they produced, so the planner can
  skip them instead of inferring from "do not recreate the files" that something
  unspecified happened. Completed work is restored as fact; only the remainder
  is re-planned, so a run that stalled because the plan was wrong can still
  adapt.

  Checkpoints hold your prompt and partial output, so they are pruned to the
  five most recent and expire after seven days. Writes are atomic — a crash is
  one of the triggers, so a half-written checkpoint had to be impossible rather
  than unlikely — and a corrupt or unrecognised file is skipped rather than
  breaking the ones beside it. Failing to save a checkpoint never escalates a
  recoverable stop into a crash.


- **Acceptance criteria are now checked mechanically before a model is asked.**
  T1 specifies them as "checks a reviewer could verify mechanically (file exists
  / contains X)" and the planner writes them that way, but every one of them was
  graded solely by an LLM self-test — a worse judge of "does this file exist"
  than `stat` is, and one that will pass a criterion because the output *claims*
  the file was written. A new deterministic rung settles what can be settled by
  looking, escalates immediately when a promised file genuinely is not there
  (rather than paying for a grading call to be told so), and passes everything
  ambiguous through to the model untouched. Criteria it cannot parse with
  confidence — subjective wording, shell commands, negations, or several files
  at once — are deliberately left undecided, because deferring is always safe
  and deciding wrongly is not. Shell criteria are never executed: acceptance
  text is LLM-authored, and running it would turn a plan into a command channel.


- **`GET /api/pending-media`** — lists the generated media you haven't saved,
  with its size and expiry, so the UI can offer Save after a reload rather than
  relying on the socket event that announced it.
- **An unsaved-media card in chat** (`cloud/web/src/chat/Message.tsx`), the
  media twin of the existing file cards: a **Temporary** badge with
  "expires in 23h unless you save it", a free **Download**, and a **Save**
  button that flips to "Saved to your Cascade files". `file:created` now carries
  `pending: true` and `expiresAt` for unsaved media, so the client can tell a
  new saved file from something about to disappear.

### Fixed
- **Two different tasks could share a routing decision.** The task analyser
  cached its profile under `prompt.slice(0, 200)`, and long shared preambles are
  the norm rather than the exception — a repo header, a "you are working in X"
  block, a pasted stack trace. The second task silently inherited the first's
  profile, and that profile picks the tier and the model, so a trivial follow-up
  could be routed as research-grade work or the reverse. The key is now a digest
  of the whole prompt.
- **An under-sized plan was detected and then silently accepted.** `validatePlan`
  compared the section count against the complexity band inside an `if` with an
  empty body, and never looked at the upper bound at all. It now reports the
  mismatch instead of dropping it — and deliberately does NOT pad the plan to
  reach the floor, which the original comment proposed doing by duplicating a
  section: that bills the user twice for identical work and contradicts the
  planner's own instruction to use the fewest sections that cover the task.
- **A subtask's correction count was a boolean wearing a number's clothes.**
  `correctionAttempts` was ASSIGNED `1` at each correction site instead of
  incremented, so a worker that corrected for a missing artifact, then for
  acceptance, then for a failed self-test reported exactly the same "1" as one
  that corrected once. It is the only per-attempt signal downstream has for
  judging whether a tier is struggling, and it could not distinguish one round
  from three. It now counts.

- **Repairing a circular plan could silently corrupt the order of a valid one.**
  T1 (sections), T2 (subtasks) and the new orchestration compiler each detected
  cycles the same wrong way: run a topological pass, then treat everything it
  failed to reach as "the cycle". That set also contains every task DOWNSTREAM
  of a cycle, because a downstream task's in-degree can never fall to zero while
  its dependency is stuck. So breaking one cycle also cut the dependencies of
  innocent later tasks, which then started in the first wave — before the work
  they consume had produced anything. Nothing threw and nothing looked wrong:
  the plan really was acyclic afterwards, just executed in the wrong order, and
  the number of tasks affected grew with the length of the chain hanging off the
  cycle. Cycle detection now uses strongly connected components, so only tasks
  genuinely on a cycle are touched.

### Changed
- **One dependency scheduler instead of two.** T1's section dispatch now runs on
  the same `compileTaskGraph` + `DependencyScheduler` pair as T2's subtasks,
  replacing a hand-rolled Kahn implementation in each tier. Both are pinned by a
  parity harness that asserts wave-for-wave identical output against the previous
  algorithm across 600 generated graphs, so plan ordering is unchanged except for
  the cycle case above. T2 keeps its own execution loop — it adds workers
  mid-run, re-runs a wave after tool synthesis and short-circuits on the run
  breaker, none of which a fixed-DAG scheduler can express — but its graph
  building and cycle repair now come from the shared compiler.
- **The planner is no longer told two different subtask counts.** T2's system
  prompt asked for "2-5 subtasks" while the decomposition prompt it is paired
  with asked for "1-4 … the FEWEST that fully cover it", and T1's plan prompt
  said "2-5" against its own "use the FEWEST" rule. The model saw both, so its
  floor was simultaneously one and two; the cheaper reading pads every small
  section with a second worker that bills a real model call. All four now agree.


## 0.67.0 - 2026-08-03

### Fixed
- **Desktop/CLI could not produce a valid `.docx`, `.pptx` or `.xlsx` at all** —
  every generated Office file opened as "corrupted". The only file-writing tool
  a worker had was `file_write`, whose `execute()` is a plain
  `fs.writeFile(path, content, 'utf-8')` with no awareness of the target
  extension: ask for `report.docx` and the model, having nothing better to call,
  wrote literal Markdown into a file named `.docx`. A real Office file is a ZIP
  archive of OOXML parts, and there was no conversion step anywhere on
  desktop/CLI — the equivalent existed only in the browser
  (`cloud/web/src/lib/exporters.ts`).
  - **New `generate_document` tool** (`src/tools/generate-document.ts`): the
    model passes a target path plus the source — Markdown for `.docx`, Markdown
    slides (`---`-separated) for `.pptx`, CSV for `.xlsx` — and the tool renders
    the real OOXML archive in Node and writes the bytes. Registered wherever
    there is a genuine workspace (desktop, CLI, SDK, via `Cascade`'s
    constructor), and absent on a host with no filesystem, mirroring how
    `transcribe_audio` is gated on a file reader. `pdf_create` still owns PDFs.
  - `file_write` was deliberately **not** taught to reinterpret those
    extensions: a tool the model understands as "write these exact bytes" must
    keep meaning that, or writing already-valid `.docx` bytes through it would
    silently corrupt them.
  - **One renderer, two hosts.** The parsing and layout now live in
    `src/core/documents/` (`parseBlocks`, `stripInline`, `inlineRuns`,
    `sniffImage`, `splitSlides`/`parseSlide`, `parseDelimited`, and the
    `renderDocx`/`renderPptx`/`renderXlsx` renderers), imported by BOTH the new
    tool and `cloud/web` (through a `@cascade/documents` alias) instead of being
    copied. The module is DOM-free and Node-free: images arrive through an
    injected `loadImageBytes(url)` callback (browser `fetch` with the session
    cookie; `fs.readFile` on desktop), base64 feature-detects `Buffer` off
    `globalThis`, and docx packs via `Packer.toArrayBuffer` — the one packer
    needing neither a Node `Buffer` nor a DOM `Blob`. `cloud/web`'s exporter
    keeps only the browser-specific parts (the `/api/files/:id` fetch, Blob
    wrappers, the jsPDF layout). A docx image page-height fix had already
    landed in one copy with nothing keeping a second honest.
  - `verifyArtifacts()` now checks a promised `.docx`/`.pptx`/`.xlsx` really
    begins with the ZIP signature `PK\x03\x04`, so the original failure is
    caught rather than passing an "it's a non-empty file" check.
  - Added `docx`, `pptxgenjs` and `xlsx` to the SDK's dependencies (previously
    only in `cloud/web`); all three verified to work in plain Node and to
    survive tsup's CJS bundling for the embedded desktop backend.

### Added
- **Real charts in generated documents — a `chart:` block convention.** Asked to
  visualize data, a model previously had two options and both were bad: draw it
  with an image model (which cannot be trusted to get numbers, axes or labels
  right — there is a standing rule against it) or emit a flat Markdown table,
  which is not a chart. In practice it sometimes did neither and just described
  the chart in prose. Now it can write a fenced ` ```chart:bar ` block (also
  `chart:line`, `chart:pie`, `chart:doughnut`, `chart:area`, `chart:scatter`)
  whose body is CSV: an optional `title:` line, a `<category>,<series>,<series>`
  header row, then one row per category. CSV rather than JSON because models emit
  it far more reliably and it matches the existing `.xlsx` convention; decorated
  values (`$1,200`, `42%`, `(50)`) are coerced, and a block that cannot be parsed
  stays a visible code block rather than being silently dropped.
  - `.pptx` renders it as a **genuine, editable PowerPoint chart** via
    `pptxgenjs` `addChart` — the model's exact numbers land in the chart part's
    embedded workbook (`ppt/charts/chart1.xml`), not in a picture.
  - `.docx` renders a titled Word table of the same numbers. The `docx` library
    exposes no chart API whatsoever (a Word chart needs a DrawingML chart part
    plus an embedded workbook, which it does not model) — a documented gap, with
    the data preserved rather than dropped.
  - `.xlsx` puts each chart's data on its own worksheet as real numeric rows the
    user can chart in one click; SheetJS's community build writes cells, not
    chart objects.
  - `.pdf` renders title + table (jsPDF draws no charts).
  - Both `FILE_DELIVERY_GUIDANCE` (hosted) and `buildWorkerRules` (desktop/CLI)
    now teach the convention, replacing the old "fall back to a Markdown table"
    advice.

### Fixed (image reliability)
- **"Image insertion only worked once"** had two distinct causes, both addressed.
  - `generate_image` exists only when an OpenAI or Gemini key is configured
    (`multimodal/registry.ts`'s `CAPABILITIES`); with neither, the tool was
    simply absent and the model was never given a choice — so it wrote
    `[illustration of a cat]` and moved on. `buildWorkerRules` now states
    plainly, up front, when no image model is available this run, and points at
    `chart:` blocks for anything data-driven.
  - The existing "you MUST call generate_image" rule was being declined in
    practice. It is tightened (call it *before* writing the document, once per
    image, and the reference must stand **alone** on its line or it stays prose)
    and, more importantly, made checkable: the new `missingVisualEvidence()`
    check runs after the agent loop and, when the subtask asked for a visual but
    the output has no image reference, no `chart:` block and no
    `generate_image`/`generate_document` call, triggers one correction round
    with tools rather than shipping a paragraph about a picture that does not
    exist.
- `generate_document` reports each image reference it could *not* embed, by
  name, instead of quietly producing a picture-less deck.
- `run_code`'s guidance no longer competes for Office formats now that a
  dedicated tool produces them correctly.
## 0.66.2 - 2026-08-03

### Fixed
- **A video request wrote scripts and direction notes forever and never
  produced a video**, burning 30+ minutes of paid planning and generation calls
  with nothing to show. Three independent defects stacked into that one run;
  the creative pre-production the user liked is kept, and the pipeline now
  reliably ends in a real `generate_video` call that either completes or fails
  fast.
  - **The planner had zero visibility into generation capabilities.**
    `MultimodalRegistry.describe()` carried a doc comment claiming "the planner
    sees this", but it was called from nothing except its own test — neither
    `t1-administrator.ts` nor `t2-manager.ts` had ever been told that video is a
    single, slow, per-second-billed tool call. Added
    `describeGenerationForPlanner()` next to the capability table and wired it
    into both `buildT1SystemPrompt()` and `buildT2SystemPrompt()`, keyed on the
    tools actually registered for the run (the same predicate the rest of those
    prompts use) rather than on which providers are configured — a restricted
    host has the provider but not the tool, and advertising a capability no
    worker can reach is the exact situation `buildMediaTools` exists to prevent.
    It states that each generation tool is one ATOMIC call, quotes the unit
    price from the shared pricing dataset (only where every catalogue entry for
    that modality agrees — otherwise the unit alone, never an invented average),
    and adds the rule that actually fixes the run: a video plan must contain
    exactly ONE subtask whose deliverable is the `generate_video` call, it must
    be last on its path, and pre-production steps before it are expected and
    fine. `describe()` is unchanged and remains the user-facing inventory; its
    misleading comment was corrected.
  - **The T3 worker had a "you MUST call this tool" rule for images and none for
    video.** `KNOWN_TOOLS` — the list that decides whether ANY tool guidance
    renders at all — listed `generate_image` and omitted `generate_video`,
    `generate_speech` and `transcribe_audio`, so a worker whose only tools were
    media ones counted as "no tools registered" and was told nothing about using
    tools whatsoever. All four are now listed, and `buildWorkerRules()` gained a
    video rule mirroring the image one: call the tool (that call IS the
    deliverable), never substitute prose, a script, a storyboard or a
    `[video: …]` placeholder, call it exactly once, report the returned location
    verbatim, and report a failure rather than re-ordering the render. Unlike
    the image rule it is not scoped to a document format — the clip is the
    deliverable, not an illustration inside one — and the reference syntax is a
    plain link, since Markdown image syntax cannot embed a video.
  - **A timed-out render was handed to a retry mechanism built for a different
    problem.** The 8-minute Veo give-up classifies as `unknown`/non-systemic, so
    it fell past the fast-fail branch into `adaptiveFallback()` — which exists
    for a wrong or missing tool NAME, where a name-similar sibling plausibly
    does the same job for near-zero cost. For `generate_video` that meant a
    keyword-similar substitution (`generate_image` "recovering" a video
    request), a synthesized replacement tool, or an error string the agent loop
    answers by ordering the same 8-minute render again — each separately billed.
    `generate-media.ts`'s `runWithProviderFallback` had already settled this
    question with the alternatives in hand (systemic → one attempt per alternate
    provider; non-systemic → deliberately not retried); the worker now agrees
    with that reasoning instead of quietly re-opening it. Any
    `PROVIDER_BACKED_TOOLS` failure, systemic or not, now fails the subtask on
    the first attempt with the real reason intact. `adaptiveFallback` is scoped,
    not removed — ordinary tools still use it.
  - **The give-up message misattributed Cascade's own deadline to the provider.**
    `callProvider` wrapped it as "The model call failed on veo-…. Provider said:
    …", but the provider said nothing — it is still rendering. The timeout is now
    a `GenerationGaveUpError` that passes through unwrapped and leads with the
    outcome: "veo-3.1-generate-preview timed out after 8 minutes — no video was
    produced."
## 0.66.1 - 2026-07-30

### Fixed

- **Cloud web: a redeployed server could still serve an old cached bundle
  indefinitely.** `cloud/server`'s SPA static-file serving (`app.ts`) used
  Express's default cache headers for both `index.html` and every hashed
  Vite asset, which meant a browser tab left open across a redeploy had no
  reason to ever re-fetch anything — including features that shipped days
  earlier. This produced a real bug report: a generated PowerPoint
  "Download" saved raw Markdown text instead of a real `.pptx` binary,
  because the tab was still running JavaScript from before the Office-export
  feature existed, even though the server itself was already on the current
  build (confirmed via Railway's own deploy history) and a hard refresh
  fixed it immediately. Fixed by giving Vite's content-hashed assets a long,
  immutable `Cache-Control` (safe — a new deploy ships new hashes, never
  overwrites an old one) and forcing `index.html` — the one unhashed file,
  and the only thing that names the current build's hashes — to always
  revalidate (`Cache-Control: no-cache`) on every request, including
  client-side SPA routes served through the catch-all handler.

## 0.66.0 - 2026-07-30

### Added
- **GitHub Models desktop + cloud UI wiring** (PR 2 of 2 — the provider itself
  and its SDK/CLI/router support shipped in 0.65.0). Users can now add a
  GitHub Models PAT from the desktop app's onboarding flow and Settings
  panel, or from Cascade Cloud's KeyVault, with zero backend changes needed —
  every generic provider-key/settings code path (`cascade:updateSettings`,
  `cascade:getSettings`, `cascade:listModels`, KeyVault's `addKey()`) was
  already keyed by the raw provider-type string.
  - **Desktop** (`app/src/views/SettingsView.tsx`): a `githubModelsKey` field
    in the Providers tab, alongside Anthropic/OpenAI/Google; a `github-models`
    entry in `TIER_PROVIDERS` (`freeText: true`, matching azure/openai-compat
    /ollama — GitHub Models has no static catalog, only live discovery) so
    the per-tier model picker shows its real catalog once a key is set.
  - **Desktop onboarding** (`app/src/views/OnboardingView.tsx`): added as a
    first-run provider choice, and `app/electron/main.ts`'s `mapProvider()`
    (onboarding id → Cascade `ProviderType`) gained the matching case.
  - **Cloud web** (`cloud/web/src/lib/types.ts`, `cloud/web/src/keys/
    KeyVault.tsx`): added to `ProviderType`, `SELECTABLE_TYPES`, and the
    allowlist that renders the optional "Model" field (with an owner-prefixed
    placeholder — `openai/gpt-4o` — since a bare model id would be wrong for
    this provider's catalog).
  - **Cloud server** (`cloud/server/src/runs.ts`): added to `PROVIDER_TYPES`,
    the one place the run-payload's provider list is validated server-side —
    without it, a browser-held GitHub Models key was rejected at the Zod
    schema before ever reaching `buildCloudConfig` (which is otherwise fully
    generic, passing `providers` straight through).

## 0.65.0 - 2026-07-30

### Added
- **GitHub Models as a new BYOK provider** (`github-models`). Any user with a
  GitHub/Copilot account can point Cascade at `models.github.ai`'s multi-vendor
  catalog (OpenAI, Meta, DeepSeek, Mistral, …) using a personal fine-grained
  PAT with the `models: read` permission — no separate OpenAI/Anthropic/Gemini
  key needed. Wired into `cascade init`, `cascade doctor`, the REPL's model
  refresh and startup validation, tier pins (`t1: 'github-models:openai/gpt-4o'`),
  and live catalog re-discovery, alongside every other provider.
  - New `src/providers/github-models.ts`, extending the existing
    `OpenAIProvider` the same way azure/openai-compatible do — inference is
    genuinely OpenAI-compatible, so `generate()`/`generateStream()` are
    inherited unmodified. The catalog listing is a bespoke GitHub REST call
    (own `Accept`/`X-GitHub-Api-Version` headers, different shape from the
    OpenAI-compatible provider's `/models` endpoint), and the constructor
    corrects `isReasoningModel()`'s start-anchored regex for the catalog's
    owner-prefixed ids (`openai/o3-mini`) so the first request to an o-series
    model doesn't burn a wasted call against a ~10 RPM budget.
  - Pricing is a real, stated `$0` (`pricingUnknown: false`) — usage is bundled
    into the account's existing GitHub/Copilot plan, never billed per token —
    without setting `isLocal: true`, which would incorrectly route these calls
    onto Ollama's shared local request queue and its 300s local timeout.
  - Rate-limited by default to a conservative `TpmLimiter` budget (well under
    even the Free tier's ~10 RPM) since GitHub Models has no request-count
    limiter of its own; kept out of Cascade Auto's automatic scored routing
    (reachable only via explicit tier pin or last-resort fallback) so its $0
    price can't cause it to be aggressively fanned out into and exhaust that
    budget.
  - Fixed two provider-detection bugs found while wiring this in:
    `selector.ts`'s `resolveDynamicModel()` and `cli/repl/index.tsx`'s
    `inferProviderFromModelId()` each carried their own separate, undupli-
    cated `ProviderType` list; without adding the new provider to both, a
    `github-models:owner/model` tier pin or REPL model id would fall through
    to a same-string heuristic and silently misattribute itself to `openai`
    (matching on `gpt` inside the model id) instead of failing loudly or
    resolving correctly.
  - Desktop and cloud UI wiring (Settings, onboarding, KeyVault) is a
    follow-up PR — this ships the SDK/CLI/router support first.

### Fixed
Codex review round on the GitHub Models PR found six further gaps, all fixed:
- **A github-models-only (or fallback) config left every tier permanently
  empty.** Real catalog models were only ever registered by the background
  `refreshLiveData()` path, which fires fire-and-forget well after `init()`
  returns; `applyLivePricing()` (the only tier-refresh point on that path)
  refreshes a tier model that already exists but never fills one that was
  never set. Even reaching a discovered model via the selector's live
  "any available" fallback at `generate()` time wasn't enough — that path
  never calls `ensureProvider()`, so the call would throw `No provider for
  model ...`. Added a synchronous catalog discovery step in `init()` (mirroring
  the existing openai-compatible discovery) so a real model is registered, and
  a real provider bound, before the tier-fill loop runs.
- **`listModels()`'s empty-catalog fallback returned the construction seed as
  if it were a real model.** Every production caller constructs this provider
  with a non-callable placeholder id (`"github-models"`, `"dummy"`) — unlike
  the identical-looking pattern in `openai-compatible.ts`, where the seed can
  genuinely be a model the user typed in. Now returns `[]` instead.
- **A live-pricing refresh could silently start billing free GitHub Models
  calls as a paid model.** GitHub Models' catalog ids are the same
  owner/model spelling as real OpenRouter marketplace rows
  (`openai/gpt-4o` is both), and `resolvePricing()` has no
  `pricing-data.json` row for this provider by design — so
  `reconcilePrice()`'s "baseline unknown ⇒ accept the live quote" path would
  overwrite the deliberate, real `$0` with a paid price. `applyLivePricing()`
  now skips reconciliation for this provider entirely.
- **An explicit per-call `maxTokens` above GitHub's ~4K cap was sent
  unclamped** (`T1Administrator`'s final compilation step asks for 8,000),
  causing the API to reject the request instead of answering. The provider
  now clamps in a `generateStream()` override before delegating to the
  inherited implementation.
- **`config.rateLimits.providerTpm` — the documented escape hatch for raising
  GitHub Models' conservative default — was silently stripped by config
  validation.** `CascadeConfigSchema` never declared the field, so
  `validateConfig()` discarded it before the router's `TpmLimiter` could read
  it. Added to the schema and `CascadeConfig` type; the router's read is now a
  plain typed field access instead of an unsafe cast.
- **`cascade init`'s tier picker stored a bare catalog id for GitHub Models**
  (`openai/gpt-4o`, no provider prefix). Before the provider's live catalog is
  registered, that bare id has nothing to exact-match against and falls
  through `resolveDynamicModel()`'s heuristics, which reads the id's `/` as an
  openai-compatible path and misattributes the pin to that provider (or to
  Ollama) whenever either is also configured. Now stores
  `github-models:<catalog id>`.
- **A 429 on an explicitly pinned dynamic model (GitHub Models, an Azure
  deployment, an openai-compatible/Ollama id) had no fallback at all**, even
  when another configured provider could serve the tier — `getNextFallback()`
  returned `null` outright whenever the failed id wasn't in the tier's static
  priority chain, true for every dynamically-resolved pin. It now falls to any
  other usable model in that case, the same worst-case fallback
  `selectForTier()` already uses.

A second Codex review pass on the same PR found four more:
- **Every catalog request could 403 regardless of PAT validity.** `nodeHttpFetch`
  is a thin `node:http`/`https` wrapper with no default `User-Agent` — GitHub's
  REST API rejects any request without one. Added an explicit `User-Agent` to
  both the catalog headers and the inference client's `defaultHeaders`.
- **`supportsToolUse` was hardcoded `true` for every discovered model.** GitHub's
  multi-vendor catalog includes models that don't support function/tool
  calling; sending them a `tools` parameter they reject bypasses
  `t3-worker.ts`'s text-tool fallback (which only engages on an explicit
  `false`) and fails the call outright. Now derived per model from catalog
  capability metadata, defaulting to `false` — not positively advertised — when
  unconfirmed, since a wrong `false` only costs the slower text-tool path while
  a wrong `true` fails the request. The live smoke test now surfaces the real
  field names to settle the exact schema with certainty.
- **The catalog listing only ever fetched one page.** GitHub REST list
  endpoints are RFC 5988 paginated via a `Link` header; `listModels()` now
  follows `rel="next"` until exhausted (capped at 20 pages against a malformed
  or cyclic header), a no-op today and forward-compatible once the catalog
  grows past a page.
- **`selectVisionModel()` couldn't find a live-discovered vision model.** It
  only ever walked the static `VISION_MODEL_PRIORITY` list — the sole path any
  vision-required call resolves through, ahead of any tier model or explicit
  override — so a GitHub Models vision-capable model (no static catalog entry
  at all) was invisible to it even as the only vision-capable model actually
  available. Added the same "any other usable model" widening already used
  elsewhere as the worst-case fallback.

### Security
- **Pagination could exfiltrate the GitHub Models PAT to an arbitrary host.**
  `listModels()`'s new `Link: rel="next"` following (added in the pass above)
  took the next URL from the server-supplied header verbatim and requested it
  with the same `Authorization: Bearer <PAT>` header as the catalog itself —
  a malicious or misconfigured response pointing `rel="next"` at an external
  origin would have sent the token there. Every next URL is now resolved
  against the current page (per RFC 3986 — a relative Link value is relative
  to the request it came from) and its origin is required to match the
  catalog's before the request is made; a mismatch throws instead of
  following it. Visited-URL tracking was also added so a cyclic header stops
  on the second sighting rather than burning the full page cap on identical
  authenticated requests. Found by Codex review; fixed and verified via the
  same revert-confirm-restore cycle as every other fix in this release.

A fourth Codex review pass found two more, plus one acknowledged but
deliberately deferred:
- **`getNextFallback()`'s dynamic-model widening only fired when the failed
  model was NEVER in the static priority chain.** A mixed OpenAI + GitHub
  Models config where OpenAI's own `gpt-4o` hit a 429 (`recordFailure()`
  disables the whole provider) walked only the *remaining* static T1
  entries — all `openai`, all equally unusable — and returned `null`
  outright, even with a discovered GitHub Models model ready to serve the
  tier. The static-chain walk and the "any usable model" widening are now
  unified into one path: static entries are tried first when the failed id
  is in the chain, and the widening is reached either way once they're
  exhausted, not only when the id was never in the chain at all.
- **The advertised context window could be far larger than GitHub will
  accept.** GitHub enforces its own per-request INPUT token cap independent
  of the underlying model's real window — documented and corroborated at
  ~8,000 tokens for common Free/Pro-tier models (e.g. `gpt-4o-mini`, despite
  that model's real ~131K context elsewhere). Exposing the catalog's
  reported window (or the 128K fallback) let `getReferenceContextWindow()`'s
  compaction budget and `model-ranker.ts`'s candidate filter both believe
  far more input fit than GitHub would actually accept, so a compacted-to-fit
  prompt reached inference and was rejected instead of being compacted
  correctly up front. Every discovered model's `contextWindow` is now capped
  to this ceiling, the same treatment already given to `maxOutputTokens`.
- **Acknowledged, not fixed this round: `ModelSelector.addDynamicModel()`
  stores entries keyed only by bare `model.id`.** If two different
  dynamically-discovered providers ever reported the identical id string
  (e.g. a GitHub Models catalog entry and an OpenAI-compatible endpoint both
  happening to use the exact same owner-prefixed spelling), the
  later-registered one would silently overwrite the earlier one in
  `availableModels`, dropping one provider from selection. Real, but the
  fix — provider-qualified storage — touches the key contract every method
  on `ModelSelector` assumes (`getModelById`, the override lookup in
  `selectForTier`, `getCandidatesForTier`, `removeModel`, …), which is a
  larger, more invasive change than fits a review-response pass; a
  from-scratch dynamically-discovered id collision across two different
  providers is also a narrow edge case in practice. Left as a known,
  documented limitation for a deliberate follow-up rather than a rushed
  storage-key rewrite under review-response time pressure.

A fifth Codex review pass found a deeper variant of the same PAT-exfiltration
class fixed above, plus two more provider-id-collision/binding gaps:
- **A same-origin-or-external HTTP redirect could still exfiltrate the PAT,
  even after the `Link`-header origin check above.** That check only covers
  the header-driven pagination path; `nodeHttpFetch` (the shared `node:http`/
  `https` fetch shim several providers use) follows actual 3xx redirects on
  ANY request — including the initial catalog fetch — by replaying `init`
  (headers, so the `Authorization: Bearer <PAT>` too) verbatim on the
  followed URL regardless of origin. A malicious or misconfigured redirect,
  including an HTTPS→HTTP downgrade, would have sent the token wherever the
  `Location` header pointed. Added an opt-in `allowedRedirectOrigin` option
  to `nodeHttpFetch` (every existing caller omits it and keeps today's
  follow-anywhere behavior unchanged) and wired it into both of
  `github-models.ts`'s catalog calls (`listModels()` and `isAvailable()`).
  Verified with a genuinely separate second HTTP server standing in for an
  attacker origin — the regression test confirms the attacker server is
  never even hit, not just that its response is ignored.
- **A live capability refresh could silently reopen the GitHub input-token
  cap.** `applyLiveCapabilities()` had the same provider-id-collision
  exposure as `applyLivePricing()` (fixed in an earlier round) but without
  the matching guard: a GitHub Models catalog id is the same owner/model
  spelling as the real OpenRouter entry (`openai/gpt-4o` is both), so its
  capability lookup would replace the already-correct, capped `contextWindow`
  with the base model's much larger real window on every refresh after the
  one at discovery time. Added the identical `if (m.provider ===
  'github-models') return m;` guard already proven in `applyLivePricing()`.
- **A vision-required call could throw `No provider for model ...` for a
  live-discovered model.** `selectVisionModel()`'s widening fallback (added
  in an earlier round) can return a discovered model — e.g. GitHub Models,
  which has no static catalog entries at all — that was never bound to a
  `BaseProvider` instance by any other path: not the tier-fill winner (a
  different model can win the tier when two are discovered), not an explicit
  `options.model` override (skipped entirely when `requireVision` is set).
  `generate()`'s `requireVision` branch now calls the same `ensureProvider()`
  used everywhere else immediately after resolving the vision model.

A sixth Codex review pass found two more, both in the router's shared
generation path (not GitHub-Models-specific, though GitHub Models' tight
budgets are what surfaced them):
- **A rate-limited per-call model pin was retried against the SAME
  rate-limited model instead of the bound fallback.** When `options.model`
  (Cascade Auto's explicit per-subtask override) hits a 429, the catch block
  looks up a fallback via `failover.getFallbackModel()` and binds it — but
  then recursed into `generate()` with the SAME unchanged `options`, whose
  `options.model` still pointed at the failed model. Since
  `options.model ?? this.tierModels.get(tier)` resolves the pin first, the
  bound fallback was silently ignored and the retry re-hit the identical
  rate-limited model, looping indefinitely while burning quota rather than
  ever reaching the fallback. Now clears `options.model` before the retry
  when it matches the failed model's id — the exact fix already applied to
  the sibling model-not-found branch two rounds ago, just missing here.
- **An explicit per-call `maxTokens` above a model's own cap inflated the
  TPM reservation past what the call could ever actually consume.** The
  reservation was `options.maxTokens ?? model.maxOutputTokens`, so T1's
  8,000-token final-compilation request reserved 8,512 tokens even when
  routed to GitHub Models, whose `generateStream()` override (added earlier
  this release) silently clamps the actual request down to its real ~4K
  cap — invisible to this estimate. Against GitHub Models' 8,000-token
  default TPM bucket, that one call could reserve the entire budget instead
  of the intended ~4,512, exactly contradicting the approximation
  `DEFAULT_PROVIDER_TPM`'s own comment documents as the reason the bucket
  works at all. The reservation is now capped at `model.maxOutputTokens`
  (`Math.min(requestedTokens, model.maxOutputTokens) + 512`), provider-
  agnostic and consistent with every provider's own request-building code,
  which already treats `model.maxOutputTokens` as the authoritative ceiling.

A seventh Codex review pass found one more variant of the same "unresolved
GitHub Models pin gets the wrong caps" class:
- **A `github-models:<id>` pin resolved before the live catalog registered
  that exact id got the GENERIC synthesis defaults, not GitHub's real ones.**
  `resolveDynamicModel()`'s fallback synthesis (for a pin naming a model the
  selector hasn't seen yet — discovery hasn't run, the catalog fetch failed,
  or the response omitted this id) hands back a flat 128K context window and
  8K output cap for every provider, github-models included. Both are well
  above GitHub's real ~8K input / ~4K output per-request quota, so a long
  prompt built against the advertised 128K window bypassed compaction and
  was rejected at inference, and the TPM guard (even after this release's
  earlier cap fix) reserved far more than the call could ever consume.
  Pricing was wrong too: `withResolvedPricing()` has no dataset row for this
  provider by design, so the synthesized model came back `pricingUnknown:
  true` instead of a real $0. Added a `github-models`-specific branch (gated
  on the provider actually being configured, same as every other branch)
  that synthesizes with the real `GITHUB_MODELS_MAX_INPUT_TOKENS` /
  `GITHUB_MODELS_MAX_OUTPUT_TOKENS` constants (now exported from
  `github-models.ts`) and a real `$0`/`pricingUnknown: false`, matching what
  the live provider's own `listModels()` already produces once discovery
  completes.

An eighth Codex review pass found one more gap in that same synthesis
branch, plus a startup-time quota exhaustion bug in an unrelated but
Cascade-Auto-adjacent path:
- **The unresolved-pin synthesis added in the previous round left
  `supportsToolUse` undefined instead of `false`.** `t3-worker.ts`'s
  text-tool fallback only engages on a strict `=== false`; `undefined`
  sends native `tools` to an unverified multi-vendor catalog model, and any
  that don't support function calling reject the request outright. Set to
  `false`, matching the same default-to-false-when-unconfirmed policy
  `listModels()` already applies for a real (non-synthesized) catalog entry.
- **Startup model profiling could fire a burst of simultaneous requests
  against GitHub's real ~10 RPM budget before the user submits a single
  task.** `CascadeRouter.profileModels()` feeds every discovered model —
  github-models catalog entries included — into `ModelProfiler.profileAll()`,
  which runs the direct-LLM-query fallback (for any model OpenRouter has no
  description for) across the whole batch via `Promise.allSettled`, fully in
  parallel. Since that fallback (`queryModelDirectly`) always calls
  `router.generate('T3', …)` — resolving to whatever T3's *current* tier
  model is, not the specific catalog entry being profiled — registering N
  github-models entries at startup fired N simultaneous requests at the same
  rate-limited GitHub endpoint, a request-count burst the token-bucket TPM
  guard has no visibility into at all. `profileAll()` now skips the
  direct-query fallback for `github-models` models entirely (still allowed to
  use the free OpenRouter-description lookup, which costs GitHub nothing);
  they're recorded with empty specializations so profiling isn't re-attempted
  every session, matching the existing "don't re-attempt" cache behavior for
  every other unmatched model.

A ninth Codex review pass found a sharper variant of that same startup
profiling bug:
- **The github-models profiling guard keyed off the wrong model.** The
  previous round's fix skipped `queryModelDirectly()` only when the model
  BEING PROFILED (the loop variable) was itself `github-models` — but that
  function ignores which model was passed in and always calls
  `router.generate('T3', …)` with no override, so it actually probes
  whatever T3 currently resolves to. In a mixed-provider config with T3
  explicitly pinned to a github-models model, every OTHER unmatched catalog
  model (anthropic, openai, …) still passed the old guard and still fired a
  probe — which landed on the same pinned, rate-limited GitHub endpoint
  regardless. The guard is now computed once per `profileAll()` call from
  `router.getModelForTier('T3')?.provider === 'github-models'` — the model
  that actually receives every probe in the batch — rather than from each
  individual model being profiled.

## 0.64.0 - 2026-07-30

### Fixed
- **`generate_video` failed unrecoverably: `veo-3.1-generate-001` 404s on the
  Gemini Developer API.** That id is Vertex AI's — Cascade's video generation
  calls `generativelanguage.googleapis.com` (the Gemini Developer API), which
  has no non-preview Veo 3.1 id yet; there, the correct id is
  `veo-3.1-generate-preview`. Fixed the catalog entry and the matching
  pricing-data.json row (the `provider: "vertex"` row, which genuinely does
  use `-001`, was left untouched). `generate.ts`'s `generateVideo()` had no
  real test coverage before this — every other test file only mocked it —
  which is how the wrong id shipped unnoticed; added a full submit → poll →
  download test suite, including the exact reported error as a regression
  test. `scripts/refresh-pricing.mjs` (the generator that produces
  pricing-data.json from LiteLLM's catalog) had its own separate, unfixed
  reference to the old id — the next regen would have silently reintroduced
  the bug — so its lookup key and emitted model id were corrected too, and
  verified by actually running the generator against a real snapshot of
  LiteLLM's catalog and diffing the output byte-for-byte against the fixed
  file.

## 0.63.0 - 2026-07-29

### Fixed
Fourth round of Codex review findings on the same PR:
- **A fallback image provider's non-systemic failure still escalated the
  worker.** When the primary image provider failed systemically and the
  fallback then failed for an unrelated reason (a content refusal, a
  malformed prompt), the combined "every provider failed" error still
  carried the primary's systemic wording (e.g. "Model unavailable").
  `t3-worker.ts` always re-runs `classifyProviderError` on whatever
  `generate_image` throws, and that check matches the WHOLE message — so
  the leftover systemic phrasing from the primary's own failure still
  triggered a fast-fail even though the deciding failure (the fallback's)
  was never systemic. The fallback's own error now propagates unmixed
  in that case, so re-classifying it lands on the correct, non-systemic
  verdict.
- **A compound MCP tool name could hide a mutation behind a read-only leading
  verb.** `isReadOnlyMcpToolName` only inspected the FIRST verb, so names
  like `get_or_create_repository`, `read_and_delete_file`, and
  `fetch_then_update` were waved through as read-only despite performing
  the mutation named later in the compound action. Every token in the
  name is now checked against a mutating-verb set (exact-token matching,
  so "dataset" and "created"/"updated" don't false-positive on "set" and
  "create"/"update"), not only the leading one.
- **A Gemini image-generation safety refusal at the CANDIDATE level was
  misreported as a generic parse failure.** Only `promptFeedback.blockReason`
  (a prompt-level, pre-generation block) was checked; a refusal that stops
  generation AFTER the prompt was accepted reports on
  `candidates[0].finishReason` instead (e.g. `SAFETY`, `IMAGE_SAFETY`), with
  no `promptFeedback` at all. That fell through to a generic "no image data"
  error, misclassified as `unknown` instead of `content_filter`. Any
  candidate `finishReason` other than `STOP` is now treated as a block too.
- **Requested image dimensions were silently dropped for Gemini.** The tool's
  `size` parameter (`"1792x1024"`, `"1024x1792"`, etc. — the same values
  DALL·E accepts) was parsed but never forwarded on the
  `gemini-generate-content` path, so Gemini always rendered its default
  geometry regardless of what was asked for. Unlike OpenAI, Gemini has no
  free-form pixel size — only a named `imageConfig.aspectRatio` — so the
  requested `WxH` is now mapped to whichever of Gemini's ten supported
  ratios its numeric ratio is closest to.

## 0.62.0 - 2026-07-29

### Fixed
- **A systemic image-generation failure escalated the whole worker even
  when a second image provider was configured and could have served the
  request.** `classifyProviderError`'s `.systemic` verdict answers "would
  this fail again on the same provider+model?" — a dead key, a 404 model
  id, an exhausted quota — but `t3-worker.ts` was reading that as "the
  whole capability is gone" and fast-failing immediately, even with a
  second configured image provider sitting unused (e.g. Gemini's image
  endpoint 404ing said nothing about whether OpenAI's `dall-e-3` would
  work). `MultimodalRegistry` gained `rank()` — the same selection order
  `select()` already used, now exposed as a full list instead of just the
  head — and `generate_image` retries a systemic failure against the next
  configured, resolvable provider before giving up. Only systemic failures
  retry (a content-policy refusal or malformed prompt would plausibly fail
  the same way again, so it isn't retried), a cancelled run is never
  retried, and a single-provider account behaves exactly as before — the
  original error propagates untouched. When every configured provider is
  exhausted, the error names each one with its own message and carries the
  same `systemic` tag `web_search` already uses, so `t3-worker.ts`'s
  fast-fail still fires deterministically once there is truly nothing left
  to try.

## 0.61.0 - 2026-07-29

### Fixed
Third round of Codex review findings on the same PR:
- **The dead-model-persistence fix from 0.57.0 never actually ran.** That
  fix replaced `dead-models.ts`'s own dynamic `require('node:fs'/'node:path')`
  with static imports — correct, but its caller in `cascade.ts` had a
  separate, independent dynamic `require('node:path')` of its own,
  wrapped in a try/catch that silently swallowed the `Dynamic require of
  "path" is not supported` throw from esbuild's ESM `__require` shim
  before `fileDeadModelPersistence` was ever reached. The desktop/CLI
  build was still amnesiac end to end. Replaced with the static `path`
  import already in scope at the top of the file (never needed the
  dynamic form — a static import is exactly as synchronous as `require`
  in the router constructor's synchronous path). Added an
  `esm-safety.test.ts` static-analysis test that fails the suite if any
  non-test source file contains a dynamic `require(` outside the one
  legitimate exception (`tool-creator.ts`'s CJS `Worker({ eval: true })`
  harness, which really does run under a native `require`) — this bug
  class has now bitten twice from the same root cause.
- **The `generate_image` worker rule told the model a data-driven chart
  was fine to draw with an image model.** "Image, illustration, chart or
  other visual" lumped decorative visuals in with charts/graphs/diagrams
  that must show exact data — an image model has no mechanism to
  guarantee the numbers, axes, or labels it draws are correct, so a
  generated "chart" risks looking authoritative while being wrong. The
  rule now excludes charts from the `generate_image` mandate and points
  the model at a Markdown table instead for anything data-driven.
- **`toDocx`'s embedded-image scaling only capped width, not height.** A
  portrait image already fit the 6.5in body column at scale 1 with no
  further check, so a tall image could render far taller than the ~9in of
  printable page height between the default margins, overflowing or
  clipping in the exported Word document. The scale factor now also
  respects a page-height cap, so both dimensions are constrained the same
  way `DOCX_MAX_W` already constrained width.
- **Closing a stale-active tab could yank the view away from wherever the
  user had navigated via the Activity Bar.** The tab-close handler shipped
  in 0.60.0 checked only whether the closed tab was the tab strip's
  `activeTabId` before reassigning `view` — but the Activity Bar changes
  `view` without ever touching `activeTabId`, so a tab can stay nominally
  "active" long after the user switched to, say, Insights. Closing it then
  overwrote `view` back to whatever the next tab implied, discarding the
  user's actual navigation. Now also checks that `view` still matches what
  the tab being closed would itself display before touching it.

## 0.60.0 - 2026-07-29

### Fixed
Second round of Codex review findings on the same PR:
- **The read-only-MCP-tool check had a JavaScript regex gotcha that defeated
  it.** `isReadOnlyMcpToolName` combined a case-insensitive match with a
  `(?=[A-Z])` camelCase-boundary lookahead — but a character class is
  case-folded under the `i` flag even inside a lookahead
  (`/(?=[A-Z])/i.test('w')` is `true`), so it accepted ANY following letter
  as a "boundary," not only an uppercase one. `readwrite_file` — leading
  token `readwrite`, not `read` — passed as read-only, silently defeating
  the dangerous-by-default MCP protection from the previous round for any
  server exposing a compound name like it. Rewritten as an explicit,
  case-sensitive boundary check against the original (non-lowercased)
  string.
- **Closing the active browser tab left the browser visibly stuck on
  screen.** The previous round scoped rendering the desktop browser to
  `view === 'browser'` alone (the tab's own active-state no longer factors
  in). Closing a tab, however, only ever removed it from the tab strip —
  nothing updated `view` to match, so the native `WebContentsView` kept
  covering whatever the user expected to see next, with no tab left to
  explain why. The close handler now mirrors the tab-close reducer's own
  "select whichever tab is now to the left" logic and switches `view` to
  match, falling back to `chat` when no tabs remain.

## 0.59.0 - 2026-07-29

### Fixed
Codex review findings on the reliability/safety and image-embedding work above:
- **The MCP-tool danger fix from 0.57.0 didn't actually gate anything.**
  `McpToolWrapper.isDangerous()` returning `true` by default changed
  nothing on its own — `T3Worker.executeTool()` decides whether to pause
  for approval via `ToolRegistry.requiresApproval()`, which consulted only
  a fixed built-in name list (plus user config), never `isDangerous()`. A
  connected server's `create_repository`/`delete_repository` still ran
  with zero approval regardless of what `isDangerous()` reported.
  `requiresApproval()` now also gates on `isDangerous()`, closing the gap
  for MCP tools and for any future tool that sets `isDangerous()` without
  remembering to add itself to the static list — the exact failure mode
  that list's own comment already documented once before (`file_edit`/`git`
  shipped without approval for a time).
- **The desktop browser tab stayed mounted after switching away via the
  Activity Bar.** Every path that activates the browser tab already sets
  the app's `view` to `'browser'` in the same action, so gating on the
  tab's active state in addition to `view` was redundant for showing it —
  and harmful for hiding it again, since nothing cleared the tab's active
  state on an ordinary view switch. The native browser view kept covering
  whatever view was selected next until the tab was explicitly closed or
  reactivated. Now governed by `view` alone.
- **A web search that found zero results (not zero backends) escalated the
  whole worker.** The all-backends-exhausted path is reached both when
  every backend errors AND when every backend responds successfully with
  no matches for a narrow or misspelled query — only the former is
  systemic. Both were tagged `systemic: true`, so an ordinary "nothing
  found for this query" was treated the same as "search is completely
  unreachable" and escalated instead of letting the worker recover.
- **The unified provider-error classifier ran against every tool's errors,
  not just provider calls.** A plain filesystem `EACCES: permission
  denied` from `file_read` contains the literal words the classifier's
  auth-failure pattern matches, so an ordinary unreadable file escalated
  the whole worker instead of letting it try a different one. Now scoped
  to the tools that actually call an LLM/media provider API
  (`generate_image`, `generate_speech`, `generate_video`,
  `transcribe_audio`).
- **The image-generation worker instruction fired for every deliverable,
  including ones that can't embed the result.** Only the PowerPoint/Word
  exporters embed a Markdown image reference; PDF (and plain text)
  flatten it straight to caption text, same as the original placeholder
  bug — so a PDF request would still pay for `generate_image` with
  nothing to show for it. The instruction is now scoped to state that
  explicitly.

## 0.58.0 - 2026-07-29

### Added
- **Generated images now actually land in PowerPoint and Word exports.**
  Asking for a PPT with AI-generated images used to produce a text
  placeholder in the deck instead of a real picture, even with a working
  image-gen key — four separate gaps in the same chain, all fixed:
  - The worker was never told to call `generate_image` for a deliverable
    that needs one; `buildWorkerRules` now instructs it to, and to reference
    the result via Markdown image syntax (`![description](location)`)
    rather than writing a bracketed description in its place.
  - `generate_image`'s own returned text now spells out exactly how to
    reference the result, so the instruction above is concretely actionable.
  - The cloud media sink reported back a bare filename with no way for
    anything to fetch the bytes later; it now returns the file's real
    `/api/files/:id` path, reusing the same authenticated route the Files
    panel already downloads from.
  - The `.pptx`/`.docx` exporters (client-side, per this pipeline's
    existing "the content never leaves the browser" design) previously
    flattened every line — including a correctly-formed image reference —
    into caption text. They now detect a standalone Markdown image
    reference, fetch the bytes (same-origin, session-authenticated),
    sniff the real format and pixel dimensions from the file header, and
    embed it as an actual picture — falling back gracefully to a skipped
    image (never a broken export) if one reference 404s.
- **The internal browser is now reachable from the Command Palette and as a
  tab alongside chat**, not only via the sidebar's dedicated nav icon. A
  browser tab is a fixed singleton (the underlying view is a single native
  `WebContentsView`, not one per tab), so opening it from the palette
  activates the same tab every time rather than creating duplicates.

## 0.57.0 - 2026-07-29

### Fixed
- **A dead model was re-discovered on every single run instead of once.**
  `DeadModelStore` persists a dead verdict specifically so a burst of
  concurrent workers hitting the same 404 only pays for it once, ever — but
  the file-backed persistence used a dynamic `require('node:fs')` inside its
  own function bodies, reasoning that it "runs in the router's constructor
  path, which is synchronous." That reasoning doesn't hold: a static import
  is exactly as synchronous as a dynamic require, and in the ESM build (what
  `bin/cascade.js` actually runs), the global `require` identifier doesn't
  exist — esbuild's `__require` shim throws `Dynamic require of "fs" is not
  supported`, silently swallowed by the store's own "best-effort" try/catch.
  The file was never actually read or written, so every run started amnesiac
  and re-paid the whole concurrent-burst cost. Switched to static `node:fs`
  imports, which work correctly under both the CJS and ESM builds.

- **`gemini-2.5-flash-lite` scored exactly the same as full `gemini-2.5-flash`
  in Cascade Auto**, making the weaker, cheaper model look like the same
  quality as its full sibling and win "best value" picks it shouldn't have.
  The family-resolution regex `gemini-?2\.5-flash` has no word boundary after
  "flash" and matched `gemini-2.5-flash-lite` as a plain substring, before
  ever reaching the generic lite fallback — the exact ordering the 2.0
  generation already got right, just missing for 2.5. Added the matching
  `gemini-2.5-flash-lite` family entry and matcher, ordered before the bare
  `2.5-flash` rule.

- **`generate_image` failing outright, and other systemic tool errors
  looping for up to 15 iterations before ever surfacing.** Image generation
  is migrated off the deprecated Imagen `:predict` API (Google is shutting it
  down August 17, 2026) to `gemini-2.5-flash-image` via the standard
  `generateContent` endpoint. Separately, `classifyProviderError` — the
  deterministic, non-AI JSON/HTTP error classifier already used for chat-tier
  failover — is now also consulted at the point a tool call decides whether
  to fast-fail or retry, replacing a hand-rolled regex that recognized
  429/auth/forbidden but not 404/model-unavailable. A dead image model's 404
  now escalates immediately with the real reason instead of retrying through
  adaptive fallback first.

- **A worker with no real search results could produce a plausible but
  completely ungrounded — sometimes wildly off-topic — answer.**
  `web_search` returned a "search failed across all backends" STRING when
  every backend was down, which the agent loop treated as an ordinary
  successful result with nothing to signal that the worker had zero
  grounding. It now throws instead, tagged so it escalates the same way a
  systemic provider failure does. Separately, a worker's self-test — the
  check that catches this kind of ungrounded output before it's accepted as
  done — failed OPEN: if the grading call itself broke or its response
  didn't parse, all three checks were silently reported as passing. It now
  fails closed, triggering the same single bounded correction-and-retest
  pass an ordinary failed check gets.

- **An MCP-connected tool could take an irreversible action — create or
  delete a repository, push files, merge a PR — with zero human approval.**
  Every built-in tool of comparable risk (shell, git, file writes, the
  built-in GitHub tool) correctly self-reports as dangerous and requires
  approval; the generic MCP tool wrapper never overrode the base class's
  default of "safe." MCP tools now default to dangerous unless their name
  looks read-only by its leading verb (`list_`, `get_`, `search_`, `read_`,
  and similar) — fail-closed, matching this codebase's stated classification
  philosophy elsewhere, and reusing the existing approval-escalation pipeline
  end to end with no new UI needed. Paired with a worker-prompt reminder not
  to reach for a connected-service action unrelated to the current subtask.

## 0.56.0 - 2026-07-29

### Fixed
- **A Complex run could fail every section at once with "Cannot read
  properties of undefined (reading 'join')."** T1's execution plan — and,
  separately, a T2 manager's own re-decomposition of a section — comes back
  as JSON from an LLM call. `constraints` is declared a required `string[]`
  on both the section and each subtask in the TypeScript types, but that's a
  compile-time contract only: nothing validated it at runtime, and a larger
  plan (more sections, more subtasks — exactly the shape of a multi-section
  research/report task) made it more likely the model would simply omit the
  field for one or more entries. Every consumer downstream — T2Manager's own
  decomposition prompt, and T3Worker's system and initial prompts — called
  `.join('; ')` or `.map(...).join(...)` on it unguarded, so the first
  missing `constraints` crashed that section's T2 manager immediately, and
  because T1 dispatches every section from the same plan, a single omission
  by the model took the whole run down with the same error repeated once per
  section (and again on T1's automatic replan attempt).

  Fixed by normalizing `constraints` to `[]` at the two points where LLM
  JSON becomes plan data — `T1Administrator.validatePlan` (covers both a
  freshly generated plan and a boardroom-edited one) and `T2Manager`'s own
  section re-decomposition — instead of scattering null-checks across every
  place the field gets read.

## 0.55.0 - 2026-07-28

### Fixed
- **An escalated section now actually asks you.** "Section escalated — needs a
  decision" was a dead end: the status was emitted and nobody was ever asked for
  the decision, so a run that legitimately needed input just stopped there having
  spent a full orchestration. This is why MCP runs so reliably ended that way.

  You now get a prompt with three answers — **retry as-is**, **retry with
  guidance** (your instruction is folded into the section and it runs again), or
  **skip** (keep what the section did produce and move on). The retry is bounded
  to one attempt, so an escalation cannot loop.

  If nobody answers within 5 minutes the section **fails**, with the reason
  recorded. That direction is deliberate and differs from plan approval, which
  auto-proceeds on timeout: a plan is already the model's considered proposal,
  whereas an escalation exists precisely *because* a worker wasn't confident — so
  acting unattended is the option most likely to be wrong. A hosted run also
  holds server resources while it waits, so hanging indefinitely isn't free
  either. The countdown is shown, so the failure never looks arbitrary.

  This works on the **desktop** as well as the web. Sections in a Complex run
  are dispatched concurrently, so more than one can be waiting at once; each
  prompt is tracked separately and your answer goes to the section that asked.
  Pressing **Stop** unparks a waiting section immediately rather than leaving
  the run held until the timeout.

  A prompt raised while the desktop app was reconnecting used to be lost — the
  connection it was addressed to no longer existed, and nothing replays. Run
  events are now addressed to the session rather than to one connection, and a
  prompt the run is parked on is handed over as soon as a client subscribes. If
  genuinely nobody is there to answer, the section is skipped after half a
  minute instead of holding the run for the full five.

  The host side of that fix tracked one prompt per session, so a second section
  escalating in the same wave silently displaced the first — it lost its replay
  on reconnect and its own 30-second orphan check. Every waiting prompt is now
  tracked and replayed independently, addressed by its own request rather than
  by the session it belongs to.

  Two more gaps in the desktop rename migration below are also fixed here,
  since they touch the same code: a renamed server dropped out of
  `tools.mcpTrusted` (matched by exact name), so it silently stopped being
  trusted and either re-prompted or failed a headless run; and the hosted
  app's escalation prompt could be painted over by any of the other modals
  (API keys, Connectors, Memory…) or the tool-approval dialog, since they all
  shared one stacking layer and whichever mounted last won. The escalation
  prompt now sits strictly above every other overlay. The desktop app had the
  same class of bug on its own separate escalation modal: it sat below the
  command palette (⌘K) and the Help panel, so opening either while a run was
  parked waiting for an answer could cover the prompt entirely, with the
  section quietly running out its five-minute clock behind an unrelated
  window. It now sits above both.

  Choosing **skip** could also cause T1's own quality reviewer to reject the
  kept output and generate a correction plan that redid exactly the work you
  just chose to stop — the reviewer only ever sees the section's summary text,
  with nothing distinguishing "the pipeline fell short" from "the user decided
  this was good enough". A skipped section is now flagged through to that
  review, which is told to accept it as-is rather than treat it as a gap. That
  flag was reaching the reviewer for a skip nobody actually chose, too: when
  nothing is listening, autonomy is `auto`, or a run is aborted, the SDK
  itself resolves the escalation as a skip so the run doesn't hang — and that
  system-produced skip was being read as the same "the user reviewed this and
  accepted it" signal as a real answer, so a section nobody ever looked at
  could still slip past the corrective pass. The SDK now marks which skips are
  its own rather than a person's, and only a person's answer sets the flag.
  The dashboard server settles a gate itself in two more shapes nobody chose —
  a REST caller that never had anyone connect to answer, and a session you
  halted mid-escalation — and both now carry the same marker for the same
  reason.

  Two more escalation gaps: a REST-triggered run (`/api/run`) only ever learns
  its own new session id from the HTTP response it is itself in the middle of
  sending, so a check for "is anyone listening yet" done at that exact moment
  always found nobody — the interactive gate was silently never wired up for
  any freshly started session, no matter who subscribed a moment later. It's
  now always wired; a run nobody ever connects to is still settled quickly by
  the existing 30-second orphan check rather than waiting the SDK's full five
  minutes. And a **Moderate** run (a single root manager, no T1) where one
  worker finished while a sibling's escalation timed out reported the section
  failed but showed only the completed worker's output — the timeout reason
  went unrecorded on screen, so the answer looked complete when part of the
  task silently wasn't.

### Added
- **Choose exactly which MCP tools a run can use.** A connected server usually
  brings dozens of tools and most are irrelevant to any given workspace — but
  there was no way to see the list, let alone choose from it. Settings (desktop)
  and Connectors (web) now expand each connection into its live tool list with a
  checkbox per tool.

  A tool you switch off is left **unregistered**, not refused at call time: the
  model never sees it, so it cannot be proposed, it costs nothing in the tool
  list, and there is no refusal to explain. Selections are stored as a deny
  list, so tools a server adds later are available by default instead of frozen
  at the shape it had when you last looked. In the hosted app the list is
  per-account and per-server.

  Because a tool's registered name folds illegal characters, two servers whose
  names differ only in punctuation — `My Server` and `my-server` — produced the
  same tool prefix, so one server's tools silently overwrote the other's and a
  deny list could not tell them apart. New connections with a colliding name are
  now given a numeric suffix, and any pair already stored is separated the first
  time the account is upgraded.

  Selections travel with **Sync settings across devices**, and a sync bundle
  written before this release carries no selections at all. Reading that silence
  as "nothing is switched off" would re-enable a destructive connector tool on
  an ordinary pull, so the bundle is versioned: an older bundle leaves your
  selections alone, and only one that knows about them can change them.

  A per-tool selection for a **built-in** tool (not an MCP one — the browser's
  "read this page", a media tool) was also being swept into that sync bundle,
  even though the merge on the other end only ever treats an MCP server's own
  prefix as authoritative for anything it carries. Once a built-in denial like
  that reached a second device, there was no way to remove it again:
  re-enabling it and pushing again couldn't clear the copy already sitting on
  the other device, because nothing in the merge logic recognized it as
  something a push was allowed to override. Built-in tool selections are
  device-local by design and no longer leave the device at all.

  The same colliding-name problem existed on the desktop and the CLI's
  `cascade mcp connect`, which had no uniqueness check of its own — a config
  file could already contain the collision from a hand edit, an older CLI
  version, or `cascade mcp connect`. It's now checked and, if needed, fixed on
  every load, not gated behind a one-time migration. Two servers whose raw
  tool names collide within one connector are also disambiguated now, and the
  choice of which keeps its plain name no longer depends on which order the
  server happened to list them in — so a saved denial can't silently move to a
  different tool between two runs. Refreshing an expired OAuth token for a
  connector is also serialized against expanding that same connector's tool
  list in Settings, closing the same kind of race the account-wide fix above
  closes for the hosted app.

  `cascade mcp remove` also left a removed server's per-tool denials behind —
  they live in one flat list, not scoped to the connection — so reconnecting
  the same name later silently carried old denials into the new connection
  with nothing on screen explaining why. It now clears them on removal,
  matching what the desktop UI already did.

  Two more edges in the registered-name scheme: nothing bounded a name's
  length, and a connector name or a vendor tool name long enough — cloud
  alone accepts connector names up to 80 characters — could exceed OpenAI and
  Azure's 64-character limit on its own, failing every request that included
  the tool's definition. Long names are now shortened with a short hash of
  the original appended, so two different long names that happen to share a
  prefix still land on different registered names. Separately, when two
  colliding tool names needed suffixing AND a third, unrelated tool on the
  same server already happened to own the exact string a suffix would have
  produced, the suffix logic could still hand out that already-taken name —
  every possible name is now reserved up front, closing that gap.

  And the trust-list fix above missed one shape: two connections that are
  bit-for-bit the same name (from a hand edit, not merely a colliding one)
  share a single trust entry, and moving it onto the renamed one instead of
  granting it to both left the untouched original without trust. It's granted
  to both now. That fix itself had a gap when THREE rows collided in a mixed
  shape — two rows sharing one identical raw name, both renamed away because a
  third row collides with both by sanitizing: processing the renames one at a
  time let the first rename's own bookkeeping erase the shared name from the
  trust list before the second rename (for the same original name) ever got
  to look, so it silently granted trust to only one of the two renamed
  connections. Renames sharing an original name are now grouped and settled
  together in a single pass, so every renamed identity gets trust, not just
  whichever ran first.

- **The desktop browser now opens reliably on the first paint.** A fractional
  display-scaling factor makes the page's on-screen rectangle land on
  fractional pixel coordinates, which Electron's native view rejects — the
  later resize handler already rounded to whole pixels, but the very first
  open did not, so the tab could come up blank the one time nothing else on
  screen explains why.

- **The loading circle is now the Cascade mark.** Three arcs falling, widest at
  the top, lit in turn from T1 down to T3 — the wait shows the shape of what is
  actually happening rather than an anonymous rotation. The same geometry, held
  still, is the app's logo, so the brand and the busy state are one object
  instead of two things that resemble each other. It honours
  `prefers-reduced-motion` (the pulse stays, the travel goes).

- **A browser inside the desktop app.** Looking something up no longer means
  leaving Cascade and losing the thread of a run. It works in both directions:
  you browse, and Cascade can read the page you have open — ask about &ldquo;this
  page&rdquo; in Chat and it sees what&rsquo;s on screen, including pages behind a login
  and pages rendered entirely by JavaScript, neither of which a plain fetch can
  reach. The page is a real browser view, not an embedded frame, so the sites
  people actually look things up on aren&rsquo;t blank. Pages opened here run in
  their own session with **every web permission denied** — camera, microphone,
  location, notifications, USB. Reading a page needs none of them.

## 0.54.0 - 2026-07-28

### Fixed
- **A model that 404s is remembered, instead of being rediscovered every run.**
  One reported run showed **twelve identical**
  `gemini-2.0-flash -> gemini-2.5-flash (model not found)` failovers. The router
  already dropped a dead id from its pool, but only in memory and only *after*
  something paid a call to find out — and a T3 wave runs concurrently, so every
  worker in the wave hit the same dead id simultaneously, before any of them
  could record it. Verdicts now persist to `~/.cascade/dead-models.json` and are
  consulted *before* selection, so a dead model never enters the candidate pool
  again.

  Verdicts **expire after 7 days** rather than being permanent. That is
  deliberate: previews get promoted, quotas get granted, regions light up. A
  permanent blocklist would quietly shrink the routing pool over time with no
  way to see why a model stopped being chosen. A stale entry costs one call to
  rediscover; a permanent one costs the model forever.

- **Image generation on Gemini pointed at a model id that does not exist.**
  `gemini-3-pro-image` appears on Google's pricing page but returns 404 for
  `:predict` — Gemini's image models are called through `generateContent` with
  an image response modality, while `:predict` is the Imagen shape. Corrected to
  `imagen-4.0-generate-001`. A billing line item is not evidence of a callable
  endpoint, which is the assumption that put the wrong id there.

## 0.53.0 - 2026-07-28

### Fixed
- **An MCP server plus an OpenAI or Azure model no longer fails every request.**
  Cascade named MCP tools `mcp::<server>::<tool>`, but OpenAI and Azure validate
  tool names against `^[a-zA-Z0-9_-]+$` and reject the whole request when one
  doesn't match:

      400 Invalid 'tools[2].function.name': string does not match pattern
          '^[a-zA-Z0-9_-]+$'

  Colons are illegal, so with the GitHub connector enabled and Azure selected,
  every message failed — whatever it asked for. This is the same shape as the
  Gemini `x-mcp-header` bug fixed in 0.51.0: MCP metadata reaching a provider
  that validates what others ignore. Anthropic accepts colons, which is why it
  went unnoticed there.

  Names are now built provider-safe at the source (`mcp__<server>__<tool>`,
  with illegal characters folded), rather than patched per provider — there is
  one legal alphabet, and encoding to it once beats three sanitisers that can
  disagree. Execution never parses the name back, so the encoding is free to be
  lossy. A test now holds the *entire* registered tool surface to that alphabet,
  so the next tool with a colon or a space in its name fails in CI instead of in
  someone's chat.

- **The Azure base-model picker was missing every model added since gpt-5.**
  The cloud web app kept its own hand-copied list, which went stale the moment a
  family was added: gpt-5.4, gpt-5.4-mini and gpt-5.5 existed in routing and
  pricing but never appeared in the dropdown, so a deployment of any of them got
  scored and priced as whatever the stale list guessed instead.

  The list is now served from the SDK's own `AZURE_BASE_MODELS` via
  `/api/config`, and the SDK derives both that list and its deployment-name
  inference from one table — so the picker cannot drift from what routing
  actually knows. The web keeps a fallback array purely so the control still
  renders before the request lands.

## 0.52.0 - 2026-07-28

### Fixed
- **Image generation was never available in a hosted run.** Asking cascadeai.in
  for a picture got *"I cannot directly create images. My capabilities are
  limited to generating text"* — and the model was telling the truth. A cloud
  run sets `enabledTools: ['web_search','web_fetch']`, and 0.51.0 gated the new
  media tools on that same allowlist, so `generate_image` was never registered.

  That allowlist exists to keep shell/file/git genuinely absent from a hosted
  run — it is a blast-radius control for tools that touch the machine.
  Generation tools touch nothing: they call an API you already configured a key
  for. They now register outside it, the same way MCP tools already did. A new
  `tools.disabledTools` list is the explicit off-switch, and it reaches tools
  registered outside the allowlist too — previously there was no way to turn
  those off at all.

- **Generated media is stored properly in the cloud.** The default sink writes
  into the workspace, which is meaningless in a hosted run — the container is
  ephemeral and you have no filesystem to look at. Cloud runs now store the
  bytes as a real file row, quota-checked *before* writing, and emit a
  `file:created` event so the browser can show it.

### Added
- **Video generation (Veo).** Submit → poll → fetch, with progress reported
  while it runs: a silent two-minute wait is indistinguishable from a hang, and
  killing a working render is the likeliest consequence.

  Video is priced **per second** (~$0.40), which makes it roughly a thousand
  times the cost of an image per call and puts the model in charge of the bill
  by choosing a duration. So the price is stated in the tool description where
  the model reads *before* calling, duration is clamped to 8 seconds regardless
  of what is asked for, and the result reports the estimated cost. Cancelling
  the run stops the polling loop rather than paying out a clip nobody sees.

## 0.51.0 - 2026-07-28

### Fixed
- **Gemini + any MCP server no longer fails every single request.** Cascade
  passed a tool's JSON Schema straight to Gemini's `function_declarations`,
  which is not JSON Schema — it is a narrow OpenAPI subset that rejects unknown
  fields outright. Real MCP servers ship extensions: GitHub's annotates
  properties with `x-mcp-header`. The result was an immediate HTTP 400,
  repeated once per offending property, **before the model ever saw the
  message** — so every prompt failed identically, whether it asked for an image,
  a code review, or said "hi". Tool schemas are now converted rather than cast,
  through an allowlist of the fields Gemini documents, so the next extension
  nobody has met yet is dropped for free instead of causing the next outage.
  Non-string `enum` values (also rejected) are stringified rather than dropped,
  which keeps the constraint instead of silently widening the parameter.

- **A worker with no file tools is no longer failed for not writing a file.**
  The artifact check ran unconditionally, while the prompt side correctly
  skipped artifact instructions when no file-writing tool existed. A worker was
  told not to write files and then failed for not having written them. Because
  the check regex-matches filenames out of the subtask description, a research
  plan that merely mentioned `report.md` produced a requirement nothing could
  satisfy: the correction pass ran, the re-check failed again, and the subtask
  escalated with its perfectly good prose attached. That is the "successful node
  marked failed" case.

### Added
- **Image, speech and transcription generation.** Models that can't hold a text
  conversation were filtered out of the chat pool — correct, but it left
  Cascade unable to draw a picture with an image model sitting in the account
  whose key it already had. They are now a capability registry instead, and
  `generate_image`, `generate_speech` and `transcribe_audio` are registered
  **only for modalities your configured providers can actually serve**, so a
  tool never exists that cannot run.

  Selection works like tier routing: quality first where quality is genuinely
  known, unit price as the tiebreak, and the reason is stated. Where no
  defensible public ranking exists — image generation, today — Cascade says the
  choice was made on cost and does not imply a judgement nobody made. Prices
  come from the same audited dataset the chat tiers use.

  Two things it will not pretend to do: **video** (Veo is a long-running
  submit-poll-fetch operation and is listed as present-but-not-callable rather
  than wired to a tool that would fail), and **music** (no supported provider
  exposes a music API at all). Both are stated to the planner outright, so it
  cannot write a step that could never run.

- **Your ratings now influence Auto routing.** Thumbs-up/down adjust a model's
  public benchmark score by at most ±0.05, shrunk toward zero by sample size —
  one vote moves it by 0.005, twenty consistent votes by 0.033. Enough to break
  a near-tie, never enough to overturn a real capability gap. This is
  deliberately conservative: the data is tiny, self-selected (people rate bad
  answers far more readily than good ones), and trivially gamed. `/why` states
  the sample size alongside any adjustment.

### Changed
- The run breaker's failure threshold is now configurable via
  `budget.failureThreshold` (default 3, unchanged).

## 0.50.0 - 2026-07-28

### Fixed
- **A run no longer pays to rediscover the same dead model on every subtask.**
  When a tier's model was unreachable — expired key, wrong model id, exhausted
  quota — every worker failed the same way, each got its own retry, and the
  workers queued behind them were still scheduled. A six-subtask plan could
  spend twelve worker calls plus the full planning overhead to learn one thing:
  the key is dead. Then it apologised. Cascade now stops after three
  consecutive systemic failures against the same model and marks the remaining
  work skipped, with the reason attached.

  The threshold only counts failures that will repeat — rate limits, auth
  errors, missing models, exhausted quota. A safety refusal or an over-long
  prompt is a property of one subtask, so those are still retried normally, and
  anything unrecognised is treated as per-task rather than stopping the run.
  The count is per model, so one dead tier can't abort work a healthy tier is
  doing fine.

- **"The research and analysis process failed due to a series of system-level
  errors" now says what the error was.** The provider's own message was being
  discarded, leaving a final answer nobody could act on. A stopped run now
  leads with the real cause — the model, the failure kind, and the provider's
  verbatim text — plus what to do about it: lower the parallelism, check
  billing, re-check the key in Settings, or pick a different model.

- **A failed section no longer reports "Section complete".** The status text
  was emitted unconditionally, two lines after computing a status that may well
  have been FAILED, so a section whose every worker died still announced
  completion — and the Cockpit showed a failure badge beside the word
  "complete", because the badge and the text came from different variables.

### Added
- **Thumbs up / down on cloud replies.** Rate any assistant message; pressing
  the active thumb again withdraws the vote rather than casting the opposite
  one. Verdicts persist with the conversation and record which model earned
  them, captured at vote time because routing changes between runs. Only the
  verdict and the model are stored — never the message text.

  Worth being clear about what this is for: it shapes future routing, slowly.
  It cannot stop a run that is already failing from costing money — that is
  what the circuit breaker above does.

- **Memories can be marked "Always true" or "Current context".** Stable facts
  ("I write TypeScript") and in-flight ones ("migrating billing this sprint")
  want opposite handling: the first should carry indefinitely, the second is a
  snapshot that is probably already stale. Memories now render into the prompt
  as a small markdown document under those two headings, and the model is told
  to prefer what you say now over anything filed as current context. Existing
  memories back-fill as permanent.

## 0.49.0 - 2026-07-27

### Fixed
- **A model with no known price is no longer reported as free.** Cascade wrote
  `$0` whenever it couldn't find a price — for a model the provider had just
  started serving, for a `provider:model` override it didn't recognise, for a
  freshly released preview id. Nothing downstream could tell that `$0` apart
  from the real `$0` of a local Ollama model, so three things went wrong at
  once: your cost readout showed **$0.00 for calls that cost real money**; a
  per-run or session **cost cap could never fire** on those models, because
  their spend never reached the counter; and the value-based routing scored a
  free-looking model as maximally cost-efficient, so an unpriced model was
  *preferred* on cost grounds. Unknown prices are now tracked as unknown:
  they read **"cost not tracked"** instead of `$0.00`, they're counted
  separately from your spend total, and the router tells you when a cost budget
  is in play but a model's spend can't be counted toward it. Genuinely free
  local models still show as free, because for them the zero is real.

### Added
- **A real pricing dataset**, keyed by model **and** provider (and region), so
  the same model can cost what it actually costs on each. It records input and
  output rates per million tokens, cached-input rates, reasoning/thinking token
  rates, **long-context tiers**, batch discounts, and per-image / per-second /
  per-character / per-audio-minute rates for image, video, speech and
  transcription models. Every entry carries the currency, the date it was read,
  and the URL it came from.

  The tiers matter more than they sound: Gemini 3.1 Pro is $2/$12 per 1M up to
  a 200K-token prompt and $4/$18 above it, and GPT-5.4/5.5 step up at 272K. A
  single flat input/output pair — which is all Cascade could store before — is
  wrong on one side of that line no matter which number it keeps. So is
  pretending a model costs the same everywhere: gpt-4o-mini is $0.15/$0.60 per
  1M on OpenAI and $0.165/$0.66 on Azure, and gpt-5.4 costs 10% more on an
  Azure `us`/`eu` deployment than on a global one.

- **A local-vs-hosted toggle for `ollama` and `openai-compatible` providers.**
  Set `"local": true` on a provider to declare "this endpoint runs on hardware
  I already pay for, so inference is genuinely free"; set `"local": false` for
  a hosted endpoint. Unset, it's inferred sensibly: Ollama is local, and an
  OpenAI-compatible endpoint is local when its `baseUrl` points at
  localhost/your LAN (llama.cpp, LM Studio, vLLM) and hosted otherwise
  (Together, Groq, Fireworks). This is what lets Cascade say `$0` and mean it —
  a *hosted* endpoint with no known price now reports "cost not tracked".

- **The desktop status bar marks an incomplete total.** When a run used a model
  with no known price, the session cost reads `$0.0123+` rather than a bare
  figure, and hovering explains which spend is missing and why it doesn't count
  toward a cost budget. A confidently-rendered number is exactly how real spend
  came to be read as free.

- **`cascade models` reports where prices disagree.** When the live source
  (OpenRouter) quotes a different price than the bundled dataset, the live
  number is used — it's fresher by construction — but the mismatch is shown
  rather than silently swallowed, because it's the best available signal that
  the committed prices need a refresh. Run `node scripts/refresh-pricing.mjs`
  to update them.

### Changed
- **Bundled catalogue prices are now taken from the pricing dataset**, which
  corrects several that had drifted: Claude Opus 4.5/4.8 were priced at $15/$75
  per 1M against a published $5/$25 (3× too high), and GPT-4o at $5/$15 against
  a published $2.50/$10 (2× too high). Cost-based routing and every spend
  readout were skewed accordingly.

## 0.48.2 - 2026-07-27

### Changed
- **The weekly benchmark refresh is now driven by a scheduled Claude task, not
  a cron workflow** (first run 3 Aug 2026, then weekly). Public leaderboards
  each measure differently, so the refresh needs to research sources, normalize
  *within* each one, and judge what's comparable — which a fixed script can't
  do. It will cover every modality Cascade plans to orchestrate (text, vision,
  image/video/audio generation, embeddings) and open a PR for review. The
  GitHub workflow remains as a manual (`workflow_dispatch`) way to re-run the
  aggregator over the checked-in sources.

### Fixed
- **Desktop sign-in now survives a server redeploy.** The one-time loopback code
  (and the pending sign-in state) were held only in the server's memory, so a
  restart in the seconds between the browser finishing OAuth and the app
  redeeming its code threw the code away — the app failed with `invalid_grant`
  through no fault of the user, which is exactly what a deploy-on-merge cadence
  produces. Both artifacts are now written through to SQLite and restored on a
  miss, so an in-flight sign-in completes across a restart. They remain strictly
  single-use: the read-and-delete happens in one transaction, so a code can't be
  redeemed twice even if two requests race, and PKCE verification and expiry are
  unchanged. (Device-flow codes for the CLI are still memory-only — their records
  mutate in place, so that flow needs more than create/consume semantics.)

## 0.48.1 - 2026-07-27

### Fixed
- **Desktop sign-in now says what actually went wrong.** Signing in could leave
  the app on "Sign-in could not be completed. Please try again." while the
  browser showed success — because the browser half *had* succeeded and the
  failure was the app's follow-up code exchange, whose real error was thrown
  away. The message now distinguishes the cases that actually occur: the
  one-time code no longer being redeemable (it's single-use and short-lived, and
  a server restart mid-sign-in drops it, since codes are held in memory), the
  host answering but not as the Cascade API (a stale DNS record after a domain
  move), and being unable to reach the server at all.
- **Node version requirement now says the same thing everywhere.** The README
  (badge, install note, requirements table) advertised Node ≥ 20 while
  `package.json` `engines` requires ≥ 22 — new contributors hit a failed install
  after following the README. All now say **≥ 22**.

### Changed
- **The weekly benchmark refresh now runs Tuesday mornings** (05:00 IST) instead
  of Monday, so the PR is waiting for review at the start of the week. It still
  opens a PR only when the aggregated data actually changed.

### Added
- **`SECURITY.md`** — private disclosure policy: how to report a vulnerability
  (GitHub private advisories, never a public issue), response targets, what's in
  and out of scope, and supported versions.
- **`CONTRIBUTING.md`** — setup, the monorepo layout, the verify-before-push
  checklist, and when a change needs a version bump (SDK/CLI/desktop yes,
  cloud-only no).
- **Issue and pull-request templates** plus **`CODEOWNERS`** — structured bug
  reports (surface, version, provider/tier setup) and feature requests, with
  security reports routed to the private advisory form.

## 0.48.0 - 2026-07-22

### Fixed
- **Providers no longer offer models that can't hold a conversation.** Every
  provider's model list (`generativelanguage`/OpenAI `/v1/models`/Anthropic/
  Ollama/OpenAI-compatible) returns *all* of its models — including embeddings,
  text-to-speech, speech-to-text, image/video generation, moderation and
  legacy completion-only base models. One of those (e.g. Gemini's
  `gemini-2.5-pro-preview-tts`, which only emits AUDIO) could be discovered and
  routed to for a normal turn, failing the run with a 400. A new shared
  `isChatModel` filter (`src/providers/model-filter.ts`) is applied across all
  providers so only real text-chat models enter the router's candidate pool.
  Ollama's family allowlist also no longer includes the `nomic-embed` embedder.

## 0.47.1 - 2026-07-22

### Removed
- **Retired the standalone GitHub Pages landing.** The marketing page now lives
  inside the app as its logged-out home, so the separate `index.html` and its
  `static.yml` Pages-deploy workflow are gone — one landing page, one host. (Set
  the repo's Pages source to "None" to unpublish the old `github.io` site.)

## 0.47.0 - 2026-07-22

### Changed
- **One clean domain: `cascadeai.in`.** The hosted app, its landing page and the
  docs now all live under a single host — the app at `/`, the docs at `/docs` —
  with **no `app.` subdomain**. The CLI and desktop default cloud endpoint
  (`DEFAULT_CLOUD_URL`) now points at `https://cascadeai.in`, so freshly built
  clients talk to the one host (a local dev server is still targetable via
  `--server` / `CASCADE_CLOUD_URL` / the `cascade-cloud-url` override). The
  deploy guide (`cloud/DEPLOY.md`) and domain runbook (`docs/domain-move.md`)
  now describe the single-host setup, and the GitHub Pages `CNAME` is dropped so
  Pages no longer claims the apex.

## 0.46.4 - 2026-07-22

### Added
- **A real landing page** is now the logged-out home of the web app (replacing
  the bare sign-in card), so the apex `cascadeai.in` has a proper homepage:
  hero ("Agents that cascade"), the three-tier explainer, a feature grid, and
  sign-in (GitHub/Google) plus "Download desktop app" and "Docs" CTAs — all from
  the existing brand (cascade gradient + three-bar mark).
- **Public docs at `/docs`.** The cloud server now serves a self-contained,
  brand-styled documentation page (What is Cascade, quick start, providers &
  keys, tier routing, file exports, privacy) at `/docs`, registered ahead of the
  SPA catch-all. The page is hand-written user-facing content — the repo's
  `docs/*.md` are internal design specs and are deliberately not served publicly.
- **Domain-move runbook** (`docs/domain-move.md`) — the DNS / Railway /
  OAuth-console / env steps to bring `cascadeai.in` up as the single host. The
  app side is in place; the rest is config the account owner runs.

## 0.46.3 - 2026-07-22

### Added
- **Word and PowerPoint join PDF and Excel exports.** Ask for a report as a
  `.docx` or a deck as a `.pptx` and Cascade renders the real Office binary in
  the browser: Markdown becomes a Word document (headings, styled runs, bullet
  and numbered lists, code, quotes, tables, rules), and a Markdown deck — slides
  separated by `---`, each led by a heading — becomes a PowerPoint presentation.
  Like the PDF/Excel path, the `docx`/`pptxgenjs` libraries are lazy-loaded (own
  chunks, out of the base bundle) and everything renders client-side.

### Changed
- **Generated Office/PDF cards now have View and Save, not just Download.** The
  first cut shipped these cards as download-only; they now match text files:
  **View** previews the result (a real PDF inline in the viewer; Excel/Word/
  PowerPoint show the Markdown/CSV source that produces them), and **Save** keeps
  the actual rendered binary in your Cascade files (the metered store now accepts
  base64 binaries, and the Files panel previews a saved PDF inline and offers a
  clean download for Office formats). The composer hint no longer says file
  generation is "coming soon".

## 0.46.2 - 2026-07-22

### Added
- **Generate real PDF and Excel files from chat.** Ask for a report as a PDF or
  a table as a spreadsheet and Cascade now hands back a genuine `.pdf` or
  `.xlsx` — not just text. Because a run streams text, the model writes the
  *source* (Markdown for a PDF, CSV for a spreadsheet) in a `file:` block and
  the **browser renders the real binary on download**: a small Markdown→PDF
  layout engine produces selectable-text PDFs (headings, lists, tables, code,
  blockquotes, rules, with word-wrap and page breaks), and CSV is turned into a
  proper `.xlsx` workbook. The rendering libraries are lazy-loaded, so they only
  download the first time you export one of these formats and never enter the
  base bundle, and your content never leaves the browser. Office/PDF cards are
  download-only for now (inline preview and metered save of the binary are a
  follow-up); ordinary text files keep View + Download + Save. The hosted
  file-delivery guidance now tells the model how to target these formats, still
  only when you explicitly ask for a file.

## 0.46.1 - 2026-07-22

### Fixed
- **Reasoning models no longer leak `<think>…</think>` into the web answer.**
  Reasoning-tuned models (and local llama.cpp / gpt-oss GGUFs) emit their
  chain-of-thought as `<think>…</think>` inline in the content — the desktop
  app already split this into a collapsible block, but the **web** rendered it
  verbatim as part of the reply. The web message view now pulls reasoning out
  into a collapsed **"Thoughts"** section (labelled "Thinking…" with a pulse
  while it streams), shows only the clean answer, and copies just the answer —
  matching the desktop behaviour.

## 0.46.0 - 2026-07-22

### Fixed
- **An explicit per-tier model now actually sticks.** Pinning a specific model
  for a tier in Settings (e.g. T3 → a local `openai-compatible` GGUF) was
  silently ignored when Cascade Auto was on: the per-subtask router re-ranked
  and picked a different model (often Gemini) anyway. A pin is now authoritative
  — a tier the user set to a specific model always uses it; Auto only applies to
  tiers left on **Auto**.

### Changed
- **Cascade Auto now sees newly released models, not just the bundled catalog.**
  Auto ranked models only from a static priority list, so a model your provider
  reported live (a newer Gemini flash, say) was registered but never considered
  — Auto stayed stuck on older catalog entries. Live-discovered models a
  provider actually serves now compete in Auto ranking for the tiers that route
  to that provider. Newer **Gemini** models that aren't in the benchmark table
  yet are scored by their class (a `…-flash` scores like the current flash, a
  `…-pro` like the current pro) instead of a neutral default, so a better-value
  new model can win instead of being invisible until the catalog is hand-edited.

## 0.45.0 - 2026-07-22

### Changed
- **One unified Cascade identity across the CLI, desktop app, and web.** The
  brand is now a single system built on the product itself: intelligence flows
  down the tiers and the colour flows with it — **azure (T1) → sky (T2) → teal
  (T3)** — replacing the old violet/amber/cyan mix. A shared **cascade mark**
  (three tiers stepping down) is the favicon/app icon, and the CLI's start-up
  banner is now that mark in truecolour. Applied from each surface's token
  source: web Tailwind CSS variables, the desktop theme (light/dark/midnight),
  and the CLI's default `midnight`/`cascade` theme + `cascade models` tiers.
  The alternative desktop/CLI themes (Aurora, Ember, Tide, Bloom, Daybreak) are
  unchanged.

### Fixed
- **Dropdown menus were nearly unreadable.** Native `<select>` option lists are
  OS-drawn, and on some platforms rendered as faint, near-invisible text on a
  mismatched (often white) popup — the provider and skill pickers were the worst
  hit. Both the web and desktop apps now pin the popup's colour-scheme to the
  active theme **and** set explicit option colours, so the list is always
  legible in light and dark.

## 0.44.1 - 2026-07-22

### Fixed
- **The web app no longer overflows on mobile — the whole page used to scroll.**
  The app shell was sized with `h-screen` (`100vh`), which on mobile browsers
  includes the area behind the address/toolbar chrome, so the layout ran taller
  than the visible viewport and the composer sat below the fold — you had to
  scroll the entire UI to reach it. The shell now uses **`100dvh`** (dynamic
  viewport height) and the document itself is locked from scrolling
  (`overflow: hidden`, no overscroll), so only the message list scrolls and the
  composer stays pinned in view. Modals/drawers now cap at `dvh` too, so a tall
  dialog fits the visible screen and scrolls internally. Desktop is unchanged.

## 0.44.0 - 2026-07-22

### Added
- **One-click "Connect" for GitHub — no token to paste (cloud).** GitHub's
  hosted MCP server can't be reached by our automatic OAuth flow because GitHub
  has no Dynamic Client Registration (which is why picking GitHub previously
  dropped you into a "paste a Personal Access Token" form). New **connect
  broker**: the server runs the OAuth handshake with *our own* registered GitHub
  OAuth App, whose secret lives only on the server (`CONNECT_GITHUB_CLIENT_ID` /
  `CONNECT_GITHUB_CLIENT_SECRET`) and never touches the browser. Click **GitHub →
  GitHub's sign-in page → done**; the user-scoped token is stored encrypted and
  injected into runs through the existing MCP path. New routes
  `POST /api/connect/:provider/start` and `GET /api/connect/:provider/callback`.
  Fully **env-gated**: with no OAuth App configured the connector still shows the
  token-paste form exactly as before, so nothing breaks without setup. The
  already-one-click connectors (Notion, Linear, Sentry, Stripe, Atlassian) are
  unchanged — they self-register via DCR and never needed a broker. See
  `docs/connectors-broker.md`.

## 0.43.0 - 2026-07-22

### Fixed
- **Desktop installers are built again — the release version had drifted from
  the changelog.** The release workflow keys the desktop build off the root
  `package.json` version: it publishes a GitHub Release (and the native
  macOS/Windows/Linux installers) only when that version has no release yet.
  `package.json` had stalled at **0.20.3** (the last cut release) while this
  changelog raced ahead to 0.42.1, so several merges — including the desktop
  **cloud-backed sessions + branch navigation** feature — landed on `main`
  without ever bumping the release version, and their installers were never
  produced. Root and `app/package.json` are realigned to the changelog line at
  **0.43.0**, which cuts a fresh release and rebuilds the desktop app with all
  the accumulated desktop work packaged in. Going forward, changes that touch
  the desktop app or CLI must bump the root version so this build actually runs.
- **Release notes on the GitHub Release are populated again.** The notes
  extractor only matched the old `## [x.y.z]` changelog header shape; the
  current entries are written as `## x.y.z - date`, so recent releases fell back
  to a bare "Release vX" stub. The extractor now accepts both header shapes.

## 0.42.1 - 2026-07-21

### Fixed
- **GitHub connector no longer offers a "Sign in with OAuth" button that only
  errors.** GitHub was marked one-click OAuth in 0.42.0, but GitHub's OAuth has
  no Dynamic Client Registration, so our DCR-based flow can't self-register —
  clicking *Sign in with OAuth* returned *"This server doesn't offer OAuth
  sign-in."* GitHub is now correctly a **token** connector: picking it opens the
  form straight to its **Personal Access Token** field (with a link to create
  one). The OAuth button is now shown **only** for connectors that actually speak
  OAuth (Notion, Linear, Sentry, Stripe, Atlassian) or a Custom MCP server —
  token-only connectors show just the token field.

## 0.42.0 - 2026-07-21

### Added
- **A real connector directory — browse & one-click connect, like Claude.** The
  hosted Connectors panel used to ship three presets (GitHub + two "paste your
  own MCP URL" entries). It's now a searchable **directory of hosted remote MCP
  servers** with the endpoint baked in, so you never type a URL:
  **GitHub, Notion, Linear, Sentry, Jira & Confluence (Atlassian), Stripe,** and
  **Cloudflare Docs**. The OAuth ones are genuinely **one-click** — pick the
  connector → the provider's sign-in page → done, no token to paste (OAuth 2.1 +
  PKCE with discovery/DCR handled by our existing MCP-OAuth stack); public
  servers (Cloudflare Docs) add instantly with no auth at all. Brand badges, a
  "1-click" marker, and search make it scan at a glance. Slack/Google stay
  "bring your MCP URL" for now — there's no single public hosted endpoint to
  point at yet — and any service still works via **Custom MCP server**. New
  hosted endpoints are validated against our SSRF allowlist like every other
  connection.

## 0.41.3 - 2026-07-21

### Added
- **Desktop: cloud-backed sessions + branch navigation.** When signed in, the
  desktop now **mirrors each finished chat turn into a shared cloud conversation**
  (created lazily on the first turn), so a chat you run in the app also appears on
  web + CLI. Runs still execute **locally** (your keys + shell/file/git tools);
  only the resulting messages are stored. Best-effort — it never blocks or breaks
  a run — and opt-out via `localStorage['cascade.noCloudSync'] = '1'`.
- **Branch navigation in *Continue elsewhere → Cloud chats*.** Opening a shared
  cloud chat now shows its active path with a **`‹ i/n ›` version switcher** on any
  turn that has alternatives (edits/regenerations), a **delete** control that
  removes a message and its whole subtree, and a **"Bring this branch here"** to
  continue the selected branch locally. Backed by a new cloud write IPC surface
  (`createConversation`, `appendTurn`, `selectBranch`, `deleteMessage`,
  `renameConversation`, `deleteConversation`).

## 0.41.2 - 2026-07-21

### Added
- **CLI: cloud-backed sessions + branch management.** When you're signed in
  (`cascade login`), the interactive REPL now **mirrors each finished turn into a
  shared cloud conversation**, so a chat you run in the terminal also shows up on
  the web and desktop — same session, everywhere. Runs still execute **locally**
  (your own keys + shell/file/git tools); only the resulting messages are stored.
  It's best-effort (never blocks or breaks a run) and opt-out via
  `CASCADE_NO_CLOUD_SYNC=1`.
- **`cascade sessions` is now a full cloud-session manager**, with the message
  tree exposed for terminal branching:
  - `cascade sessions` — list your cloud chats.
  - `cascade sessions show <chat>` — print the active path, with `‹i/n›` markers
    on turns that have alternatives and a short `[id]` on every message to target.
  - `cascade sessions branch <chat> <message>` — switch to another branch (an
    edit's or regeneration's alternative).
  - `cascade sessions rm <chat> <message>` — delete a message and its whole subtree.
  - `cascade sessions rename <chat> <title>` and `cascade sessions delete <chat>`.

## 0.41.1 - 2026-07-21

### Added
- **Cloud write API — the foundation for shared sessions on desktop & CLI.** The
  `CloudClient` gained a write surface (`createConversation`, `appendTurn`,
  `selectBranch`, `deleteMessage`, `renameConversation`, `deleteConversation`) and
  the cloud server gained the matching native-authed routes (`POST
  /api/conversations`, `POST /api/conversations/:id/turns`). This lets a desktop
  or CLI client — which executes runs **locally** with your own keys and tools —
  persist each finished turn into the **shared cloud conversation tree**, so the
  same sessions (and message branching) can appear on web, desktop, and CLI. The
  append route applies the same branch resolution as hosted runs (normal / edit →
  sibling / regenerate → sibling) and is owner-scoped. No user-facing surface
  changes yet; the desktop and CLI wiring land next.

## 0.41.0 - 2026-07-21

### Added
- **Message branching in hosted chat (edit, regenerate, copy, delete).** A
  conversation is now a **tree** rather than a flat list, so you can explore
  alternatives without losing anything:
  - **Edit a prompt** → it forks a **new branch** and re-runs; your original
    prompt and its answer stay on disk.
  - **Regenerate a reply** → produces a **sibling** answer under the same prompt.
  - A **`< n/m >` navigator** appears on any turn that has siblings, stepping the
    view between the versions (switching descends to that branch's latest reply).
  - **Copy** any message, and **delete** a message to remove it **and its whole
    subtree** (the view then falls back to the nearest surviving turn).

  Under the hood: messages gained a `parent_id` and each conversation tracks an
  **active leaf**; run history follows that path up from the leaf, so only one
  branch is "live" at a time while every alternative is retained. A one-time
  migration back-fills existing chats into a single linear branch (nothing to do
  — your old conversations just work). Cloud web + server for now; desktop/CLI can
  adopt the same model later.

## 0.40.2 - 2026-07-21

### Fixed
- **"No model available for tier T1" with any Azure deployment.** Setting an Azure
  deployment whose name didn't happen to collide with a bundled catalog id (e.g.
  a `gpt-5.4-mini` or a custom name) could fail the run with *"No model available
  for tier T1"*. The deployment was only registered — and only made available to
  fill the tiers — if a startup availability *probe* succeeded, and that probe is
  a live network call that can fail for reasons that say nothing about the
  deployment (a cold start, a transient 429, a content-filtered "ping"). A single
  deployment the user explicitly configured (endpoint + key + deployment name) is
  now **trusted regardless of the probe** and registered directly, so one
  deployment correctly serves all three tiers; the probe result is now only
  advisory. A generate-time fallback also resolves any tier that was somehow left
  unfilled to the best available model instead of hard-failing. A genuinely
  unreachable deployment still fails with the provider's own concrete error at
  call time, which is far more actionable than a blanket "no model" at startup.
- **Large attached documents (~52 KB) no longer show a misleading "truncated /
  add an OpenAI key" notice.** The cache-vs-retrieve threshold for attached
  documents was a fixed 24 KB (~6k tokens), so an ordinary ~52 KB file (only
  ~13k tokens — trivially within any modern context window) was pushed to
  passage retrieval; users without an embeddings-capable key then saw *"Add an
  OpenAI-compatible key… used a truncated view"* even though the whole document
  was in fact injected. The threshold is now **derived from the run's real
  context window** (via the models the user configured) instead of a fixed byte
  cliff, so normal documents are injected in full and never routed to retrieval.
  Retrieval is now reserved for corpora that genuinely wouldn't fit the window,
  and the notice for that case is honest ("the full text was still included") and
  points at every provider that unlocks retrieval (OpenAI, an OpenAI-compatible
  endpoint, or a local Ollama) — not just OpenAI.

## 0.40.1 - 2026-07-21

### Fixed
- **The chat "Context" meter now means what it says — and survives a refresh.**
  It previously showed the *last run's* total token throughput (input + output
  summed across every tier) against a hard-coded 100k soft cap, so a heavy
  multi-agent run read "Context is getting full" regardless of the model's real
  window or your "Max tokens per run" / "Extended context" settings — and it
  vanished on reload because it was held in memory from the last run. It now
  estimates the **current conversation's** size (from its messages) against the
  **active model's real context window** (gpt-5 400k, Claude 200k, Gemini 1M, …),
  so it's accurate, matches expectations, and is recomputed from the loaded chat
  on refresh. The heavy-run figure is still shown, clearly labelled "Last run used
  ~N tok across all tiers."

## 0.40.0 - 2026-07-21

### Added
- **Rich rendering in hosted chat: Mermaid diagrams + LaTeX math.** Assistant
  replies already rendered markdown, GFM tables, and syntax-highlighted code; now
  they also render **```mermaid** fenced blocks as diagrams (lazy-loaded so the
  library stays out of the initial bundle, `securityLevel: 'strict'`, falls back
  to source on a parse error) and **LaTeX math** — `$inline$` and `$$block$$` — via
  KaTeX. Raw HTML in model output is still never rendered.
- **In-app file viewer for generated & saved files.** A new **View** button on
  every generated-file card and every saved file in the Files panel opens a preview
  that renders by type: markdown (full rich renderer — math, mermaid, code), CSV/TSV
  as a **table**, highlighted **code**, images, and **HTML/SVG in a sandboxed iframe**
  (scripts off by default, opt-in per view, never same-origin) with a source toggle.
  Download and Save-to-Cascade are available right from the viewer.

## 0.39.1 - 2026-07-21

### Fixed
- **Railway deploy unblocked: cloud image now builds on Node 22.** `Dockerfile.cloud`
  pinned `node:20-slim` (build + runtime) and the `engines` fields required Node ≥20 —
  Node 20 is now deprecated, which was stalling the Railway build queue. Bumped the
  cloud Docker image to `node:22-slim` and `engines.node` to `>=22.0.0` (CI already ran
  Node 22). No code changes; all deps support Node 22.

## 0.39.0 - 2026-07-21

### Fixed
- **A bare "hi" no longer spins up a full multi-agent run (or a phantom
  `report.md`).** In hosted chat the routing heuristics never saw your actual
  message — the file-delivery guidance and memories were prepended first, so even
  "hi" read as a long, "Complex" prompt and was handed to a real T3 worker that
  then echoed the guidance's example as a spurious file card. Now:
  - The run carries a separate **`routingPrompt`** (your real text) for the
    complexity decision + task analysis, while the model still gets the full
    context. Pure small talk ("hi", "who are you") takes the direct
    single-model path — no workers, no classifier (gated by `fastAnswer.autoSimple`,
    on by default).
  - The **file-delivery guidance is reworded** (no echo-able example fence, "do
    this ONLY when explicitly asked") and **only injected when the request
    actually looks file-shaped** (`wantsFileDelivery`), so ordinary chat never
    produces a file.
  - A terse option reply like **"3"** no longer gets mis-classified: a context-free
    on-device hint for it is ignored and the classifier reads the conversation.
- **The per-run cost cap is now yours to set.** Hosted runs were silently capped
  at a hidden **$0.50** server default that overrode your generous token limits.
  Add **"Per-run cost cap (USD)"** in Settings → Advanced (range $0.05–$25; blank =
  the $0.50 default). Clarified that per-tier "Max tokens" is a **per-call** output
  limit, not a whole-run budget.
- **You can delete chats.** Cloud web: the per-chat trash is always visible, plus
  **"Clear all chats"** (with `DELETE /api/conversations`). Desktop: the per-session
  trash is discoverable without hovering, and **Settings → Data → "Clear all chat
  history"** wipes every session.

### Added
- **History-preserving project knowledge (undo a bad fact).** The world-state fact
  store no longer destroys a value when it changes — the prior value is archived
  (still AES-256-GCM encrypted) on every overwrite, delete, clear, and cross-machine
  import. The desktop **Insights → Knowledge** tab gains a per-fact **history** view
  with **Restore**, so one noisy extraction can't permanently clobber a correct fact.
- **Distinct GPT-5 point releases in routing.** `gpt-5.5` ("Spud", the current
  SWE-bench leader at 88.7%), `gpt-5.4`, and `gpt-5.4-mini` now route as their **own**
  families with their own benchmark scores + pricing (Azure deployments too) instead
  of folding into `gpt-5` — so Cascade Auto stops treating a 5.4 deployment like a
  5.4-mini. The benchmark aggregator now defaults to **robust** mode (drops one low
  outlier when ≥3 sources cover a cell).
- **Remember chats as Memory (opt-in).** Off by default. When enabled, a finished
  chat is distilled into durable memories/facts your future runs will see — cloud
  (Settings → Privacy → "Remember chats in Memory") and desktop (Settings → Advanced
  → "Remember sessions"). Distilled facts are undoable from the Knowledge tab, and
  you prune cloud memories from the Memory panel as usual.

## 0.38.0 - 2026-07-21

### Added
- **Benchmark aggregator — conservative, multi-source routing scores.** The
  quality scores Cascade Auto routes on (`benchmark-data.json`) are now produced
  by aggregating **multiple benchmark sources** instead of a single hand-curated
  table. Each source in `scripts/benchmarks/sources/` (Artificial Analysis,
  LMArena/Chatbot Arena, public suite leaderboards) is **normalized onto a common
  0–100 quality scale**, then the **conservative (lowest) value per family/task**
  is taken across the sources that cover it — being strict about the
  quality-to-cost trade-off (SWE-bench 80 + Arena 77 → **77**).
  - **Normalization** handles incompatible native scales: a 0–100 index is used
    as-is, Elo maps through a fixed reference band, and a raw benchmark % is
    calibrated against a documented reference-max (SWE-bench Verified tops out
    ~75% even for frontier coders, so it isn't treated as "75/100").
  - **Modes**: `min` (default) or `robust` (drops one low outlier when ≥3 sources
    cover a cell). Cells no source covers keep the prior baseline, so partial
    coverage never blanks a score.
  - **Auditable**: `node scripts/refresh-benchmarks.mjs --explain` prints which
    source set each score and what every source reported. The snapshot now
    carries `gpt-5` / `gpt-5-mini` / `gpt-5-nano` families too.
  - The weekly refresh workflow re-aggregates the committed sources; editing a
    source file and pushing is enough to propose a data-only update. Design +
    the honesty rules for source data in
    [`docs/benchmark-aggregation.md`](docs/benchmark-aggregation.md).

## 0.37.0 - 2026-07-21

### Added
- **File generation & Cascade Files.** Hosted runs can now produce files you can
  **download for free** (your browser makes the file) or **save to Cascade**,
  metered by plan — plus data management (import chats & memories, delete chats).
  - **Delivery**: the worker returns a file's contents in a ```` ```file:name.ext ````
    fenced block; the web renders **file cards** with **Download** (client-side
    Blob, free, nothing stored) and **Save to Cascade files**.
  - **Storage**: saved files live on the per-tenant Railway volume, tracked in a
    new `files` table. Free = **10 MB**, Pro = **1 GB** (a generous metered cap,
    not "unlimited"). Over the cap → a 413 with a "delete or upgrade" message.
  - **Files panel**: a right-hand drawer lists saved files with a storage usage
    bar, per-file download + delete, and an upgrade prompt at the cap.
  - **Data management**: delete a chat (trash in the sidebar), and **import chats
    or memories** from an exported JSON bundle.
  - Endpoints: `GET/POST/DELETE /api/files`, `GET /api/files/:id`,
    `DELETE /api/conversations/:id`, `POST /api/memories/import`. Design +
    security in [`docs/file-generation.md`](docs/file-generation.md).

### Fixed
- **Hosted runs no longer waste turns on a phantom `write_file`.** A hosted run
  has no disk tools, but runtime **tool creation** was left on — the worker would
  synthesize a `write_file`/`dynamic_write_file`, call it, produce nothing, and
  the run failed ("execution failed to produce any output"). Tool creation is now
  disabled for hosted runs, and the worker is steered to deliver files via the
  `file:` fence instead.

## 0.36.0 - 2026-07-20

### Added
- **OAuth-based MCP connectors.** Connecting an MCP server can now run an
  **OAuth flow** (log in + authorize) instead of pasting a token — across
  **cloud web, desktop, and CLI**. Token-paste remains the fallback for servers
  without OAuth.
  - **Spec-complete, via the MCP SDK.** We drive the `@modelcontextprotocol/sdk`
    OAuth client (RFC 9728 resource discovery, RFC 8414 AS metadata, RFC 7591
    **Dynamic Client Registration**, PKCE, refresh) through a shared
    `McpOAuthProvider` — no client secret ships anywhere; PKCE proves the client.
  - **Cloud**: "Connect" in *Connectors* runs the flow (browser leg on our
    callback); tokens are **encrypted at rest** with a server key and
    auto-refreshed just-in-time before each run.
  - **Desktop / CLI**: loopback (RFC 8252) connect — `cascade mcp connect <url>`
    and a new *Connectors* tab in desktop Settings. Tokens are stored locally
    (`~/.cascade-ai/mcp-oauth/…`, `0600`) and **auto-refreshed at run time** via
    the provider (silent refresh; a dead refresh token surfaces as "reconnect").
  - New SDK exports: `McpOAuthProvider`, `connectMcpWithLoopbackOAuth`,
    `FileMcpOAuthStore`, and thin `beginMcpOAuth` / `completeMcpOAuth` /
    `discoverMcpAuthServer` / `refreshMcpToken` orchestration wrappers, plus an
    `oauthStore` field on MCP server config. Server: a `user_secrets`-style
    encrypted `oauth_json` column, a short-TTL pending-flow store, and
    `POST /api/mcp/oauth/start` + `GET /api/mcp/oauth/callback`.
  - Design + security documented in [`docs/mcp-oauth.md`](docs/mcp-oauth.md).

## 0.35.0 - 2026-07-20

### Added
- **Key sync — settings that follow your account.** Once signed in, your
  settings sync across **web · desktop · CLI**, end-to-end encrypted, with the
  server acting only as a **ciphertext relay it cannot read**. Replaces the
  Google Drive appData sync with an account-based one (no second Google grant;
  works for GitHub sign-ins too; reaches desktop + CLI).
  - **E2E crypto**: AES-256-GCM with a PBKDF2-SHA256 (210k) passphrase-derived
    key — the exact parameters the web KeyVault already uses, now ported to Node
    byte-for-byte so a blob written by one client decrypts on any other
    (covered by a cross-implementation interop test).
  - **Bundle**: LLM provider keys, web-search backend keys, MCP/connector
    tokens, and non-secret preferences. **Pull merges** — it adds/updates keys
    without wiping a device's local-only providers.
  - **Server**: a per-user `user_secrets` ciphertext envelope +
    `GET/PUT/DELETE /api/keysync` (session-scoped, size-capped). The passphrase
    never leaves the device; the server has nothing to decrypt with.
  - **Web**: an *Account sync* panel (Push / Pull) replaces the Drive panel for
    any signed-in user.
  - **CLI**: `cascade sync push` / `cascade sync pull` (hidden passphrase
    prompt), gathering/applying the local `.cascade` config.
  - **Desktop**: Push / Pull from the account surface in *Continue elsewhere*;
    the passphrase stays in the main process, and a pulled bundle applies to the
    live config so it takes effect without a restart.
  - Design + security documented in [`docs/key-sync.md`](docs/key-sync.md).

### Removed
- **Google Drive appData key sync** — superseded by the account-based sync
  above. Your keys live locally on each device, so nothing is lost; the account
  simply becomes the transfer channel.

## 0.34.0 - 2026-07-20

### Added
- **Native login — Phase 3 (desktop).** Optional sign-in to Cascade Cloud from
  the desktop app, so you can browse and continue the chats you started on the
  web — folded into the existing **Continue elsewhere** modal:
  - **Loopback OAuth** (RFC 8252) driven from the Electron **main process**: the
    system browser handles the Google/GitHub login, a one-time code lands on a
    one-shot `127.0.0.1` listener, and **PKCE** (not a secret) proves the
    client. No OAuth secret or provider token ever touches the desktop.
  - **Tokens encrypted at rest** with Electron `safeStorage` (OS keychain /
    DPAPI), falling back to a local AES-256-GCM key file (`0600`) on machines
    without a keyring. The renderer never sees a token — it talks to a narrow
    `cloud:*` IPC surface (`status` / `login` / `logout` / `sessions` /
    `messages`).
  - **Your cloud chats** tab lists your web conversations; "continue here"
    imports the transcript as a new local session via the backend's
    `/api/import`, mirroring the code-based handoff.
  - The account header shows who's signed in and how the session is protected,
    with a one-click sign-out (revokes the refresh token).
  - New shared SDK `CloudClient.runLoopbackLogin` (PKCE S256 + loopback listener
    + token exchange), reused by CLI and desktop; the session store is now
    pluggable so the desktop can inject its encrypted store. Covered by unit
    tests (loopback PKCE round-trip + state-tamper rejection) against a stub
    server.

## 0.33.0 - 2026-07-18

### Added
- **Native login — Phase 2 (CLI).** Sign in to Cascade Cloud from the terminal
  and browse the chats you started on the web:
  - `cascade login` — device-code flow (prints a short code + `/activate` URL,
    opens your browser, polls for approval). No OAuth secret; the CLI only ever
    holds a Cascade token.
  - `cascade logout` (revokes the refresh token), `cascade whoami`,
    `cascade sessions` (list) and `cascade sessions show <id>` (print a
    transcript; accepts an id prefix).
  - Access + rotating refresh token persist at `~/.cascade-ai/cloud-session.json`
    (0600); the access token auto-refreshes. Server URL via `--server` or
    `CASCADE_CLOUD_URL` (default `app.cascadeai.in`).
  - New SDK-internal `CloudClient` + cloud session store, covered by unit tests
    (device flow, refresh rotation, list/read, logout) against a stub server.

## 0.32.0 - 2026-07-18

### Added
- **Native login — Phase 1 (server).** The cloud server can now sign in the
  desktop app and CLI without any OAuth secret shipping in a native app: they
  authenticate against the server (which brokers the existing Google/GitHub
  flow), using **PKCE** instead of a client secret. Two flows — a **loopback**
  redirect for the desktop and a **device code** (`/activate`) for the CLI —
  both mint a short-lived access token plus a rotating, single-use, 60-day
  refresh token (hashed at rest). `sessionMiddleware` now also accepts
  `Authorization: Bearer`, so every existing route serves native clients
  unchanged. New: `/auth/native/:provider`, `/api/native/token`,
  `/api/native/device[/token|/approve]`, `/activate`, `/api/native/refresh`,
  `/api/native/logout`. Design + security are documented in
  [`docs/native-auth.md`](docs/native-auth.md).


### Added
- **Knowledge retrieval — Phase 4 (graph search over world-state).** A new SDK
  `GraphRetriever` does lightweight GraphRAG over the project knowledge graph
  (the existing `world-state` entity→relation→value facts): it seeds on entities
  the query names, then **expands a few hops** by following entity references
  inside fact values — the multi-hop traversal vector search can't do — and
  ranks the collected facts by query overlap. A `knowledge_graph_search` tool
  exposes it to workers for relational/multi-hop questions, registered at run
  init **once the workspace has learned facts** (so a fresh repo isn't handed an
  empty tool). This lights up the `graph` retrieval mode reserved in Phase 2,
  reusing the graph you already have — no Microsoft-GraphRAG indexing cost.
- New SDK exports: `GraphRetriever` and `GraphSearchTool`.

### Notes
- Phase 4 delivers the graph capability as a tool the orchestrator chooses to
  call (agentic routing). "Connected-source" RAG — condensing long MCP/connector
  tool outputs via retrieval — is a follow-up (4b), since it hooks the
  tool-execution path and warrants its own change.

## 0.30.0 - 2026-07-18

### Added
- **Knowledge retrieval — Phase 3 (workspace code index).** Cascade can now
  index a repository and search it by meaning + keywords. A new SDK
  `WorkspaceIndex` scans the workspace, chunks each file at
  definition boundaries (a dependency-free structural `chunkCode`), and embeds
  it into the Phase-1 hybrid store; a **content-hash manifest** makes refreshes
  **incremental** — only files whose contents changed are re-embedded. A
  `code_search` tool (opt-in via `codeIndex.enabled`) lets workers find code by
  concept during a run, using the user's own key for embeddings + reranking.
- **`cascade index [path]`** — build or refresh the workspace code index from
  the CLI (respects `.cascadeignore`, skips binaries and generated dirs).
- New SDK exports: `WorkspaceIndex`, `chunkCode`, `heuristicCodeChunker`,
  `buildManifest`/`diffManifest`/`hashContent`, and `CodeSearchTool`.

### Notes
- Phase 3 uses a **heuristic** (structural) code chunker — dependency-free,
  behind a `CodeChunker` interface. A tree-sitter AST chunker can drop in later
  for exact boundaries once its packaging is proven across the desktop build.
- The code index is opt-in and, unless `autoRefresh` is set, is only built by
  `cascade index` — so existing runs are unaffected.

## 0.29.0 - 2026-07-18

### Added
- **Knowledge retrieval — Phase 2 (reranking + adaptive routing).** Document
  RAG now runs a **second-stage reranker** over the fused candidates before
  injecting them — the biggest grounding-quality lever. The default
  `LLMReranker` does listwise reranking through the user's own chat model
  (`chatCompleterFromProviders`, OpenAI-compatible/Ollama), so it needs no ONNX
  runtime and no separate rerank key; it falls back to the fused order on any
  hiccup. A new pure `planRetrieval` decides **none / CAG / RAG** per run
  (with `graph`/`code` slots reserved for later phases), replacing the inline
  size check. The "searched N documents…" chat note now says when passages were
  reranked. New SDK exports: `LLMReranker`, `chatCompleterFromProviders`,
  `parseRankOrder`, `planRetrieval`, and a `reranker` argument on `Retriever`.

### Notes
- Reranking only runs when RAG actually fires (large attached docs) and a
  chat-capable key is present: candidates are capped (≤20) and the call is a
  single low-token, temperature-0 completion, so the cost/latency add is bounded.

## 0.28.0 - 2026-07-17

### Added
- **Knowledge retrieval — Phase 1 (document RAG).** New SDK retrieval core:
  an `Embedder` interface with an OpenAI-compatible `/v1/embeddings` client
  (works against OpenAI, OpenAI-compatible gateways, and Ollama), a
  heading/paragraph-aware `chunkText`, a SQLite-backed hybrid `VectorStore`
  (FTS5 BM25 ∪ brute-force cosine over normalized BLOB vectors), and a
  `Retriever` that fuses the two stages with Reciprocal Rank Fusion. Exposed
  from the SDK (`Retriever`, `SqliteVectorStore`, `OpenAICompatibleEmbedder`,
  `embedderFromProviders`, `chunkText`, `reciprocalRankFusion`).
- **Cloud document CAG-or-RAG switch.** Attached documents small enough to fit
  a token budget are still injected in full (cache-augmented). When they exceed
  it, each doc is chunked + embedded (cached per attachment + embed model, so
  re-runs don't re-embed) and only the passages most relevant to the prompt are
  injected. The chat surfaces a "searched N documents…" note; with no
  embeddings-capable key it falls back to the previous truncated injection and
  says so. Vectors are namespaced per user and stay in the tenant DB.

### Notes
- Phase 1 stores vectors as BLOBs with exact brute-force cosine (no native
  vector extension) — exact and instant at document-chunk scale, and swappable
  for an ANN index behind the `VectorStore` interface when the codebase index
  (a later phase) makes vector counts large.

## 0.27.0 - 2026-07-17

### Added
- **Live run activity.** The working indicator now reflects the *real* step —
  "Mapping the approach…", "Cascading: <subtask>…", "Working: <subtask>…" —
  built from live tier events instead of a fixed thinking/planning/executing
  cycle. Click it to expand a **run-activity drawer** showing the T1→T2→T3 tier
  tree with each tier's serving **model**, current subtask, and status.
- **Document upload.** Attach **PDF, Word (.docx), or text files** (txt, md,
  csv, json, …) in the composer. They're parsed to text on upload and injected
  as context for the run; documents show as a chip in the transcript. Up to
  10 MB each; extracted text is capped so one huge file can't blow the budget.
- **Remote MCP support (cloud).** Attach hosted **MCP servers** over Streamable
  HTTP (with SSE fallback) as tool sources for orchestrated runs — enabled
  servers apply to every run. https-only with an SSRF guard (private/loopback/
  metadata hosts blocked); auth tokens are stored server-side and never returned.
  The core `McpClient` now speaks remote transport in addition to stdio.
- **Connectors.** A curated layer over MCP: one-tap **GitHub** (GitHub's hosted
  MCP server + a Personal Access Token), plus **Slack** / **Google** and a
  **Custom MCP server** option (bring your own remote endpoint). Manage them in
  Settings → *Connectors & MCP* — toggle, add, or remove.

## 0.26.0 - 2026-07-17

### Added
- **Max tokens per run** (Settings → Advanced) — a hard ceiling on the total
  tokens a single run may spend across all tiers, so a runaway multi-agent run
  stops there. Blank = the default (200k); the per-run cost limit still applies
  independently.
- **Chat defaults** (Settings → Chat) — a **Default response bias** (Auto /
  Quality / Fast) and a **Web search by default** toggle that seed every new
  chat session (still overridable per chat). Fills out the Chat tab alongside
  the Fast-answer model.

## 0.25.0 - 2026-07-17

### Fixed
- **Model routing now tells Azure deployments apart and scores gpt-5 correctly.**
  Every Azure deployment used to get an identical hardcoded profile (same cost,
  no benchmark), so the *first one you added* always won regardless of which
  model it was, and gpt-5 models showed a neutral "50/100" because the benchmark
  table had no gpt-5 entries. Now each Azure deployment resolves its real **base
  model** — inferred from the deployment name, editable in the API-keys form —
  and inherits that model's real benchmark scores + pricing (base identity also
  drives the live price/benchmark fetch). Added gpt-5 / gpt-5-mini / gpt-5-nano
  to the catalog, benchmark table, and tier priorities. **Cross-provider cost
  comparison now works:** with the same model available via an Azure key and a
  direct-provider key, the cheaper one wins (cost is real on both sides).

### Changed
- **Settings is now tabbed** (General / Appearance / Chat / Advanced / Privacy)
  instead of one long scrolling column, so each pane is short and easy to scan.

## 0.24.0 - 2026-07-17

### Added
- **Cascade Auto learns from run outcomes (cloud).** The hosted orchestration now
  records per-model **success/failure, retries, cost, and context size** to a
  shared, anonymous dataset on the persistent volume, and routes away from models
  that fail — especially on large contexts — so routing gets better the more the
  product is used. **Free users always contribute; Pro users can opt out** in
  Settings → Privacy (enforced server-side by plan). No prompts or content are
  stored — only model id, task type, outcome, coarse size, and cost. Stats are
  written atomically so concurrent runs never corrupt the shared file.
- **Live benchmark scores for hosted routing.** Cascade Auto already fetches
  current public benchmark scores; the hosted server now caches them on the
  persistent volume, so live scores persist across requests and redeploys instead
  of being re-fetched on every run (falling back to the bundled table offline).

### Fixed
- **No more false "not a persistent volume" warning.** The boot storage check now
  recognizes a `DATA_DIR` explicitly pointed at the Railway volume's mount path
  (e.g. `DATA_DIR=/data` with the volume at `/data`) as persistent, instead of
  warning about data loss when data was actually being saved to the volume.

## 0.23.0 - 2026-07-16

### Added
- **Per-tier model parameters (Advanced).** Set max output tokens and sampling
  temperature per orchestration tier (T1/T2/T3) in **Settings → Advanced → Model
  parameters** (blank = the model's default). `maxTokens` is a ceiling (it lowers
  an over-large request, never raises a smaller one); `temperature` is applied
  only to non-deterministic calls, so internal classification/routing stays
  deterministic. Backed by the SDK's `tierLimits` (now with per-tier temperature)
  and a pure, tested `applyTierLimits`.
- **Extended context — process inputs larger than the model's window.** New
  opt-in setting (Advanced, off by default) that compacts an over-budget run to
  fit: conversation history that nears the window is folded into a rolling
  summary automatically, and a single oversized input is split into
  overlapping, structure-aware chunks, summarized in parallel (map), and
  recursively combined (reduce) — bounded by a **2× / 3× cap** past which the
  input is truncated. Because chunking spends extra model calls, the hosted app
  shows a **one-tap confirm** ("~N× the limit — process? ~N extra calls") before
  running it, and a notice once compaction happens. Runs inside the SDK right
  after routing (so the real model window is known), so desktop and cloud both
  benefit; the per-run budget cap remains the hard guardrail.

### Fixed
- **Cloud data survives Railway redeploys.** `DATA_DIR` now defaults to the
  attached Railway persistent volume (`RAILWAY_VOLUME_MOUNT_PATH`) when not set
  explicitly, so the SQLite DB and per-tenant uploads no longer sit on the
  ephemeral container filesystem that every redeploy wiped. Boot logs a storage
  diagnostic (and a loud warning if a deploy is still writing to ephemeral disk).

## 0.22.0 - 2026-07-16

### Changed
- **"Bold Console" redesign — one Cascade brand across every surface.** The
  hosted chat app (`cloud/web`) and the marketing landing page move onto the
  same design language already used by the desktop app and the runtime
  dashboard: **Cascade violet** as the primary brand/action colour, with the
  orchestration tiers as structural accents (**amber T1 / violet T2 / cyan
  T3**). No features were removed — this is a reskin.
  - **Light / dark / system themes** in the hosted app (Settings →
    Appearance), with a live OS listener and a no-flash pre-paint. Every colour
    resolves from a CSS variable, so the same components render correctly in
    both palettes.
  - **Density** (Cozy / Compact) and a **Simple / Advanced view** — Simple
    (default) keeps chat minimal; Advanced reveals the routing controls and a
    read-only plan surface.
  - **Read-only plan surfacing:** when Cascade produces a boardroom plan for a
    hosted run, the app now shows what it decided (tier split, estimated cost)
    in Advanced view. Hosted runs auto-proceed — the server forwards the plan
    then immediately approves it, which also fixes a latent 120s stall (the
    plan gate blocked whenever a listener was attached but never resolved).

## 0.21.0 - 2026-07-16

### Added
- **Fast answer — one quick model, no orchestration.** A new `⚡` button in the
  hosted composer (and a `fastAnswer` option on `cascade.run()`) answers with a
  single mid-tier model directly: it skips the T1 → T2 → T3 planning/worker
  machinery, registers no tools, and does no artifact verification — the fastest,
  cheapest path for quick questions and small asks. The reply still streams and is
  persisted like a normal turn. The routing controls (mode/tier/web) don't apply
  to a fast answer since it's a single direct call. Which model it uses is
  auto-picked from your validated mid-tier candidates, or you can pin one in
  **Settings → Chat → Fast answer model** (e.g. `gpt-4o-mini`). The full
  multi-agent Send path is unchanged.

## 0.20.4 - 2026-07-16

### Fixed
- **Provider model selection no longer picks a model your key can't serve.**
  After adding a Gemini / OpenAI / Anthropic key, routing could select a bundled
  catalog id the account doesn't actually have, 404 it, and then fail over
  through several models before landing on a working one — a slow, confusing
  first run. `init()` now validates the official cloud providers against their
  own model list (`listModels`) and the selector skips any bundled id the
  provider didn't confirm, preserving benchmark ordering. Discovery is cached
  per key (so the hosted server, which builds a fresh router per request,
  validates once), time-boxed, and fully best-effort — offline or on error it
  falls back to today's behaviour. The rare not-found fallover is now bounded.
- **Hosted chat runs no longer stall on "artifact creation."** A task phrased as
  producing a file (e.g. *"Determine Flare KOD Pump Specifications"*) made a
  worker try to write a file — but the hosted app has no file-writing tool, so
  it looped and returned `_(incomplete: … stalled waiting for artifact
  creation)_`. A worker now only *requires* a verified file artifact when a
  file-writing tool (`file_write` / `file_edit` / `shell`) is actually
  available; otherwise its answer is the deliverable. Desktop/CLI (which have
  those tools) are unchanged.

## Cascade Cloud 0.6.2 - 2026-07-16

### Fixed
- **Razorpay billing now tolerates copy-pasted whitespace and is easier to
  diagnose.** `billingConfig` trims the key id / secret / plan id / webhook
  secret, so a trailing space or newline picked up while pasting into the deploy
  env no longer reaches Razorpay verbatim — that was surfacing as "Authentication
  failed" (key) or "The ID provided is invalid or could not be found" (plan),
  indistinguishable from a genuinely wrong value.
- The server now logs a one-line **billing boot diagnostic** — `configured —
  mode=test keyId=… planId="…" (len N)` — using only non-secret fields (the
  secret and webhook secret are never logged), and subscribe failures log the
  same (non-secret) mode + plan id so a misconfigured deploy is obvious.

## Cascade Cloud 0.6.1 - 2026-07-16

### Fixed
- **Multi-turn chat lost its context on every follow-up.** In hosted (and CLI)
  runs, only the complexity *classifier* saw the conversation history — the
  execution tiers received the bare latest message, so a short reply like "1",
  "yes", or "make it shorter" was run as a standalone task with no memory of the
  prior turn (e.g. "Completed subtask 1. Result: 1."). Recent history is now
  threaded into the root task for Simple / Moderate / Complex runs alike, so a
  follow-up is resolved in the context of the conversation. No-op for a
  conversation's first message and for the desktop path (which already stitches
  context in via its own continuation prompt and passes no history here).

## Cascade Cloud 0.6.0 - 2026-07-15

### Added
- **Session continuation between web and desktop ("open-and-continue").** Pick
  up a chat where you left off on the other device. On either surface, open
  **Continue elsewhere**, choose **Send this chat** to get a short one-time code
  (`XXXX-XXXX`), then enter it on the other surface under **Bring a chat here** —
  the transcript comes across and you keep going.
  - The cloud acts only as a **short-lived courier**, never a shared source of
    truth: the snapshot lives in memory with a **15-minute TTL** and is never
    stored durably. The code is the only bearer secret (unambiguous alphabet, no
    O/0/I/1/L), so the courier endpoints are unauthenticated — which is what lets
    the keyless desktop app use them — with their own tighter rate limits, an
    open **non-credentialed** CORS policy (the session cookie never travels
    there), and a 404 that doesn't distinguish "unknown" from "expired".
  - **Web:** a new **Continue elsewhere** control in the chat top bar. Redeeming
    a code seeds a **new cloud conversation** from the transcript, owner-scoped
    and ready to continue in the cloud.
  - **Desktop:** the same handoff from the session sidebar and the ⌘/Ctrl-K
    command palette. Sending hands off the active session; redeeming imports the
    chat into the local backend as a new session to continue with your own keys.

## Cascade Cloud 0.5.1 - 2026-07-15

### Added
- **On-device complexity classification (opt-in) to cut token use.** When the
  in-browser model is enabled, the app now classifies a prompt's complexity
  (Simple / Moderate / Complex) locally before sending the run, and the server
  **skips its own classifier LLM call**, starting from that verdict instead. It's
  only ever a hint: the orchestrator still applies its heuristic complexity
  floors and mid-run escalation, so a tiny model under-rating real work can't
  strand it on a cheap tier — and a pinned tier or a cold/unsure classifier
  falls straight through to normal server-side classification. Runs entirely on
  the user's device (WebGPU); nothing about the prompt leaves the browser for
  this step. Shared engine with the auto-titler — one model download.
  - Core: `CascadeRunOptions.complexityHint` lets any SDK consumer supply a
    pre-computed verdict and skip the classifier round-trip (benefits desktop too).

### Fixed
- **Mobile alignment & responsiveness.** The conversation sidebar no longer
  overflows the phone drawer (which clipped the right edge of the usage meter);
  modals cap their height and scroll on short viewports instead of running
  off-screen; the Upgrade plan cards stack to one column on narrow screens; and
  the message / code-block action buttons (copy, regenerate) are now reachable on
  touch instead of being hover-only.

## Cascade Cloud 0.5.0 - 2026-07-14

### Added
- **Razorpay recurring subscriptions.** The Upgrade page (Settings → Upgrade)
  now offers a real **Pro** subscription: Subscribe opens Razorpay Checkout for
  a recurring plan; a **signature-verified webhook** (`/api/billing/webhook`,
  HMAC-SHA256 of the raw body) flips the user's plan on `subscription.charged` /
  `activated` and reverts it on `cancelled` / `halted`; a **Manage** section
  shows the status + renewal date and a **Cancel** (at cycle end). All secrets
  live only in env (`RAZORPAY_KEY_ID` / `KEY_SECRET` / `WEBHOOK_SECRET` /
  `PLAN_ID`) — with them unset, billing reports "not configured" and the page
  falls back to the plan comparison. The client only ever receives the public
  key id + subscription id.
- The Upgrade page states plainly that **the desktop app is free, always** —
  Cascade Cloud is the hosted convenience.

## 0.20.3 - 2026-07-14

### Fixed
- **Multiple Azure deployments are now spread across tiers automatically**
  (desktop + cloud). With no benchmark data for opaque deployment names, the
  router used to hand the same "first available" deployment to every tier. It
  now infers a rough capability score from each deployment name (size/cost
  keywords + version) and assigns **strongest → T1, cheapest → T3** — so a setup
  like `gpt-5.4` + `gpt-5-mini` uses the mini for cheap worker tasks and the
  full model up top, staying fully automatic (no per-run picking).

### Cloud
- **Only the answer streams now.** The hosted chat streamed every node's output
  (planning, decomposition, background workers) before the final result, which
  flashed intermediate text and read as a runaway. It now streams only the
  presenter tier's output (the actual answer) and keeps a status chip up while
  the other nodes work.
- Settings toggles no longer let the knob overflow the track.

## 0.20.2 - 2026-07-14

### Fixed
- **Azure gpt-5 / reasoning deployments now connect** (desktop + cloud). They
  reject the classic `max_tokens` and a custom `temperature`, and predate the
  old default API version — so their availability probe failed and the run
  surfaced as **"No model available for tier T1"**. Now: the default Azure API
  version is **`2024-12-01-preview`** (override still respected); the OpenAI/
  Azure request path picks **`max_completion_tokens`** (omitting temperature)
  for reasoning-family models (`o1`/`o3`/`o4`, `gpt-5*`) and, for any deployment,
  **learns from the API's own error** and retries with the right shape,
  remembering it for the rest of the run; and the Azure availability probe treats
  a parameter complaint as **reachable** (the deployment exists) instead of
  marking the whole provider down.

## Cascade Cloud 0.4.1 - 2026-07-14

### Added
- **Configurable web-search backend.** The API-keys vault gains a **Web search**
  section to pick **Brave**, **Tavily**, or a self-hosted **SearXNG** URL. The
  key/URL is held in the browser (like your provider keys) and travels with each
  run, so the composer's **Web** toggle returns real search results instead of
  the keyless DuckDuckGo fallback. Unconfigured → unchanged (keyless fallback).
  Threaded through as `config.webSearch`, which the core `web_search` tool
  already consumes.

## Cascade Cloud 0.4.0 - 2026-07-14

A consolidated Settings surface and an opt-in, fully on-device conversation
titler.

### Added
- **Settings modal** (click your name, bottom-left): Account (name / email /
  plan), an on-device auto-title toggle, a Reduce-motion appearance control, and
  quick links to Skills / Memory / API keys / Upgrade, plus Sign out. The four
  separate sidebar footer buttons are folded into it.
- **On-device auto-titling (opt-in, off by default).** When enabled and the chat
  sits idle, a small model (WebLLM / Qwen2.5-0.5B) runs **in your browser** to
  name untitled conversations — nothing leaves your device, and it works offline
  after a one-time model download. It's capability-gated (needs WebGPU + enough
  RAM) and the engine/weights load lazily, so the app bundle is unchanged for
  everyone who doesn't turn it on. Unsupported or declined → the current
  first-message titles stay. New `PATCH /api/conversations/:id/title`
  (owner-scoped; doesn't reorder the recency-sorted list).
- **Reduce motion** appearance toggle — minimizes animations (honored via CSS
  and Framer Motion).

### Fixed
- A sub-modal opened from Settings (Skills, Memory, …) now renders above
  Settings' briefly-exiting backdrop instead of behind it, so its controls stay
  clickable.

## Cascade Cloud 0.3.1 - 2026-07-14

Production reliability fixes for the hosted app — hosted runs were failing to
produce answers, and the real reasons were being swallowed.

### Fixed
- **Rate limiter crashed behind Railway's proxy.** Every request carries an
  `X-Forwarded-For` header, and `express-rate-limit` threw
  `ERR_ERL_UNEXPECTED_X_FORWARDED_FOR` because `trust proxy` was unset — so
  rate-limited API routes 500'd. The server now trusts exactly one proxy hop.
- **Gemini runs returned "Task failed to complete successfully."** The Gemini
  provider read response text via the SDK's `chunk.text` getter, which logs a
  "non-text parts" warning and can return **empty** when the response also
  carries thinking/`functionCall` parts (as gemini-2.5 models do). The empty
  content stranded the complexity classifier and the T3 self-test, cascading to
  a generic failure. The provider now reads answer text from the response parts
  directly (skipping private "thinking" parts) — warning-free and reliable.
- **Real failures are no longer hidden.** A failed complexity classifier now
  logs the concrete reason instead of a bare "classifier unavailable"; a run
  that produces no completed work returns the partial output plus the actual
  reason(s) instead of "Task failed to complete successfully."; provider
  availability-probe failures (e.g. a misconfigured Azure deployment) are logged
  with why; and the cloud server logs full run errors (with stack) and forwards
  SDK diagnostics to its output.
- **`MaxListenersExceededWarning` on cancelable runs.** A multi-tier run fans one
  `AbortSignal` out to many tier/provider calls; the per-signal listener ceiling
  is now raised so the expected listeners don't trip Node's warning.
- **Provider dropdown was unreadable.** The API-keys provider `<select>` rendered
  near-white option text on the OS's light native popup. Selects now use
  `color-scheme: dark`, so option lists render dark with legible text.

## Cascade Cloud 0.3.0 - 2026-07-14

Run-explorer features for the hosted chat app, in the shipped ink + coral-glass
style, plus two token-waste fixes. Desktop is unaffected (the core prompt change
is byte-identical for the full tool set); Cascade Cloud redeploys on merge.

### Added
- **T1/T2/T3 run explorer.** Each assistant reply shows the tier that answered
  (T1 green / T2 amber / T3 violet), the model that served it, and a `/why`
  panel with the decision trail, delegation savings, and per-tier cost — all
  from the SDK's own `getDecisionLog()` / router stats (`run:why` over the
  socket; persisted so it re-renders on reload). A "saved $X" chip appears in
  the top bar when delegating below the top tier saved money.
- **Routing controls in the composer.** A routing-mode selector
  (Auto / Quality / Fast) biases Cascade Auto's quality↔cost knob, a tier
  picker pins the root tier, and a web toggle enables `web_search`/`web_fetch`
  for a run.
- **Custom Skills.** Create/edit/delete your own prompt-preset skills
  (name, description, instructions) alongside the built-ins, with a "used N×"
  usage badge; `POST/PUT/DELETE /api/skills`, owner-scoped. A custom skill's
  instructions drive the run and bump its usage counter.
- **Memory categories & search.** Tag persistent facts with an optional
  category and filter them in the Memory panel.
- **Tier mix · today.** A compact sidebar bar showing how the day's runs split
  across T1/T2/T3 (`GET /api/tier-mix`).

### Fixed
- **Runaway runs can now be stopped.** The send button becomes a Stop button
  while a run is in flight; it aborts the run via the SDK's `AbortSignal`
  (the run resolves with its partial output, which is saved and marked
  "stopped"). A socket disconnect also aborts, so a closed tab never leaves a
  run spending tokens.
- **No more "tool hope" on hosted runs.** Hosted chat now defaults to pure
  conversation with no tools registered (flip the composer's Web toggle to
  opt in). When no tool is registered, the T3 worker prompt drops its generic
  "use tools" line and the T2 planner drops its `peer_message` hint — so the
  model is never told to reach for a capability it doesn't have. Byte-identical
  with the full desktop tool set.

## Cascade Cloud 0.2.0 - 2026-07-12

A flagship-quality rebuild of the hosted chat app (`cloud/web` + `cloud/server`),
plus one core-SDK fix that stops hosted runs wasting tokens. Desktop is
unaffected (no version bump); Cascade Cloud redeploys on merge.

### Added
- **Multimodal image input.** Attach images to a message — file picker, drag-and-drop,
  or paste. Uploads go to a per-tenant, owner-scoped store (`POST /api/uploads`, ≤4
  images/message, ≤5 MB each, jpeg/png/gif/webp only) and are passed to the run as
  `ImageAttachment`s, which every provider adapter (Anthropic/OpenAI/Gemini) already
  understands. Thumbnails re-render in the transcript on reload. (Agent-generated file
  **downloads** are deliberately deferred to a sandboxed phase 2 — the composer says so.)
- **Skills (prompt presets).** Pick a persona per chat — General, Code reviewer, Research
  analyst, Writing editor, Brainstorm partner. The selected skill's system prompt is
  prepended to the run and remembered on the conversation. `GET /api/skills` exposes the
  catalog (system-prompt text never leaves the server).
- **Persistent memory.** A Memory panel to add/edit/delete facts about yourself
  (`GET/POST/PUT/DELETE /api/memories`, per-user). Saved facts are injected into every run
  so replies stay consistent across conversations.
- **Context & usage meter.** The sidebar shows runs-used-today vs. your plan limit and a
  per-conversation context gauge, with graceful "daily limit reached" / "context getting
  full" states.
- **Rebuilt chat surface.** Borderless assistant messages with syntax-highlighted code
  blocks (copy button), per-message copy/regenerate and cost, live tier-status chips
  ("Planning… / Coordinating… / Executing…"), a pill composer, collapsible sidebar with a
  mobile drawer, and blurred modal transitions — all on a neutral-ink + warm-accent dark
  palette.

### Core (SDK)
- **Worker & planner prompts now describe only the tools that are actually registered.**
  `T3_SYSTEM_PROMPT`/`T1_SYSTEM_PROMPT` hard-coded guidance for `run_code`, `pdf_create`,
  `peer_message`, and "create a file in the workspace" regardless of the tool set. On the
  hosted server — which enables only `web_search`/`web_fetch` — the model kept calling
  tools that don't exist and burning turns on tool-not-found errors. The tool lines are now
  emitted per registered tool, so a restricted embed drops them. **The full desktop tool set
  renders every line exactly as before (byte-identical), so desktop behavior is unchanged.**

## [0.20.1] - 2026-07-12

### Fixed
- **Desktop release builds failed on every platform:** `⨯ .../.dockerignore must be under .../app/` during "Package & publish installer". `app/package.json` carried a vestigial `"cascade-ai": "*"` dependency that nothing in `app/` actually imports (the desktop process loads the core via a direct file path, dev or packaged, never the bare specifier) — npm workspaces resolved it by symlinking `app/node_modules/cascade-ai` straight back to the repo root (since the root package is itself named `cascade-ai`). electron-builder's ASAR packager walks into that symlink and computes each file's path relative to `app/`; once this release added a top-level `.dockerignore` for the new Cascade Cloud deploy config, that computation had a file (`.dockerignore`) it could no longer place under `app/`, and crashed. Removed the unused dependency, which removes the symlink entirely. `cloud/server`'s equivalent `"cascade-ai": "file:../.."` dependency (used so it always runs against the local build rather than a stale/unpublished registry version) is replaced with a `"#cascade-ai"` private subpath import pointing at a symlink generated inside `cloud/server/vendor/` — Node's `imports` field requires in-package targets, and keeping this off the npm dependency graph entirely means it can no longer influence any other workspace's resolution.

## [0.20.0] - 2026-07-12

Cascade Cloud — a hosted, ChatGPT/Claude.ai-style chat experience at
`app.cascadeai.in`, reachable from the landing page. Two new workspaces,
`cloud/server` and `cloud/web`, ship the first version of this.

### Added
- **Sign in with GitHub or Google.** Standard authorization-code OAuth (no
  passport dependency); a CSRF `state` cookie guards the callback. A
  `CLOUD_DEV_BYPASS` dev-only login shortcut is available for local testing
  and is refused outside a real deployment.
- **Bring-your-own-key chat, with keys we never persist.** Every
  provider (Anthropic, OpenAI, Gemini, Azure, OpenAI-compatible) can be
  configured in the browser's KeyVault (localStorage-only). A key travels
  with each run request and is used in-memory for that run only — it is never
  written to our database or logs (see `db.ts`: there is no API-key column
  anywhere) — `createCascade` (never `runCascade`, which would
  merge machine-global credentials) runs the T1/T2/T3 orchestration scoped
  to safe tools only (`web_search`/`web_fetch` — no shell/file/git exist for
  a hosted run, via the new `tools.enabledTools` core allowlist) and a
  per-tenant scratch directory, streaming `stream:token`/`tier:status`
  events back over an authenticated socket.
- **Google Drive key sync (opt-in).** For Google-signed-in users, keys can
  be encrypted client-side (WebCrypto AES-GCM, PBKDF2 over a
  user-chosen passphrase — never sent anywhere) and synced through the
  `drive.appdata` hidden folder via a client-side-only Google Identity
  Services consent flow. The server and Google Drive itself only ever see
  ciphertext.
- **Entitlements.** Per-plan daily run caps and concurrent-run limits (free:
  20/day, 1 concurrent), checked before a run ever touches the database, plus
  an "Upgrade" panel showing today's usage and a Pro plan comparison
  ("coming soon" — Razorpay Subscriptions is a fast-follow, not in this
  release).
- **Landing page CTA.** The hero gains a "Launch Cascade Web" button to
  `https://app.cascadeai.in`.

### Fixed
- **`.github/workflows/static.yml` was publishing the entire repository to
  GitHub Pages**, not just the landing page. It now stages `index.html` and
  a `cascadeai.in` CNAME only.

### Core (SDK)
- **`tools.enabledTools?: string[]` allowlist** (`ToolsConfig`) — the one
  true core change the whole hosted flow depends on. When set, only the
  listed built-in tools are registered at all (shell/file/git have no other
  off-switch — `requireApprovalFor` still just gates them behind a click).
  Undefined preserves the existing full-tool-set default for every other
  consumer.

## [0.19.1] - 2026-07-12

### Fixed
- **Explicit Azure deployment pins on reasoning-family models failed with "provider not available or unreachable."** `AzureOpenAIProvider.isAvailable()`'s health-check ping used `max_tokens`, which o1/o3/gpt-5.x-class reasoning deployments reject (they require `max_completion_tokens`) — unlike real generation calls, which already retry with the right parameter. That single ping failure marked the whole `azure` provider unavailable, so every explicit `azure:<deployment>` override errored even though the deployment itself worked fine. The ping now retries with `max_completion_tokens` on the same error the generation path already handles.
- **A model addressed as `"azure:<deployment>"` (or any `"provider:id"` override) lost its real pricing/context/tool-support metadata.** The selector's dynamic-model fallback always synthesized a fresh $0/generic placeholder for a `"provider:id"` override instead of checking whether a model already registered under the bare id (e.g. an Azure deployment from `azureModelForDeployment`, or a discovered Ollama/OpenAI-compatible model) — silently discarding real cost tracking and capability flags. It now prefers the already-registered model when one exists.

Routing and efficiency round: Azure deployments become real selectable models,
model pickers go live, benchmark routing turns on by default, plans become
spec-driven so small models execute reliably without token explosions, and
web search works again.

### Fixed
- **Azure "endpoint unreachable" in the Models tab.** Azure existed internally only as a placeholder model with the literal id `azure` — configured deployments never surfaced anywhere, and multi-deployment setups all bound to the first resource. Each configured deployment is now registered as its own selectable model (id = deployment name) bound to its own resource/endpoint/key, and the Models tab lists them.
- **Web search works on default installs.** With no keyed backend configured, `web_search` depended entirely on scraping DuckDuckGo Lite with a regex that only matched double-quoted attributes (DDG emits single quotes), never unwrapped DDG's `uddg` redirect URLs, and sent a bot-like User-Agent. The parser is now quote/order-tolerant, unwraps redirects, uses a browser UA, and tries `html.duckduckgo.com` before Lite. Settings → Providers gains fields for SearXNG / Brave / Tavily backends (`tools.webSearch`).
- **Small builds no longer explode into the full hierarchy.** The v0.13.2 complexity floor sent ANY "build/create X" prompt with one scale-ish noun to Complex (3-5 managers × workers) — the main reason small tasks burned 2M+ tokens. The floor is now two-stage: multi-system builds still floor to Complex; a single-deliverable build floors Simple→Moderate only (one manager).
- **Tool results are bounded in worker context.** A worker re-sends its whole accumulated context on every loop iteration (up to 15), so one unbounded file read or chatty command multiplied into a token bomb. Tool results are now capped (head+tail, explicit elision marker) before entering context.

### Added
- **Spec-driven planning (openspec-style).** T1/T2 plans now give every subtask a self-contained spec slice: `files` (the exact paths it owns), `acceptance` (1-3 mechanically checkable done-criteria), and `contextBrief` (the ONLY background the worker sees). Workers execute from their slice alone — small/local models get unambiguous, minimal-context assignments; artifact verification uses the declared files deterministically instead of regex guesses; the self-test gate checks the acceptance criteria; and planners are instructed to RIGHT-SIZE (fewest sections/workers that cover the task).
- **Benchmark-value routing ON by default.** `cascadeAuto` (live benchmark scores × live pricing, per-task model selection) was documented as the headline feature but shipped off — "Auto" was just a static priority list. Now on by default; explicit per-tier pins are unaffected, and Settings → Advanced can disable it.
- **Live model lists for every provider.** The desktop Models tab previously used live discovery only for local endpoints; Google/Anthropic/OpenAI were stuck on a hardcoded set. All providers now list their discovered models (cloud catalogs via live listing, Azure deployments, local tags) with the curated list as fallback and a Custom… option.
- **Model-per-task visibility.** Every agent node now carries the model that actually served it (including Cascade Auto per-subtask overrides): shown in the Cockpit node detail panel, plus a "Models used" section in the Why panel.

## [0.18.0] - 2026-07-08

Fixes for the three problems reported from the v0.17.0 Linux AppImage, plus
the project knowledge graph surfaced in the desktop.

### Fixed
- **API keys and Azure deployments survive app restarts — permanently.** Credentials used to live only in the per-workspace `.cascade/config.json`, so pointing the app (or CLI) at a different folder silently "forgot" every key — the AppImage "forgets everything" report. Provider credentials (keys, Azure deployments, custom endpoints) now also live in a machine-global `~/.cascade-ai/credentials.json` (chmod 600, like Claude Code's `~/.claude/.credentials.json`): saved there on every settings save (desktop Settings, onboarding, CLI wizard, web dashboard), merged into whatever workspace config loads, shared by the desktop app AND the `cascade` CLI. A workspace config that carries its own key still wins (per-project override), and removing a provider removes it globally too.
- **Insights no longer shows "Invalid or expired token".** The desktop's embedded backend runs with auth disabled, but the auth middleware still verified any Bearer token it was handed — and the renderer always sends its Electron session token (random hex, not a JWT), so every desktop REST call 401'd. With auth disabled, an unverifiable token is now treated as anonymous. This also un-breaks session-transcript loads, export, rollback, and the diff review — all silently failing before.
- **Settings panel no longer grows past the screen.** Adding Azure deployments expanded the modal unbounded (no height cap, no scrolling) until the Save button was off-screen. The panel is now capped at 86% of the window height with a scrollable content area; header, tabs, and footer stay pinned.

### Added
- **Knowledge tab (Insights).** The project knowledge graph — the world-state facts workers learn and T1 folds into planning — is now visible: a searchable entity · relation · value table with provenance, per-fact delete, and a confirm-gated clear-all, so users can see and prune what the AI remembers about their project. Endpoints: `GET /api/knowledge`, `DELETE /api/knowledge/fact`, `DELETE /api/knowledge`.

## [0.17.0] - 2026-07-08

Eight desktop features in one round — run control, insight surfaces, and
workflow speed — plus a professional landing-page download.

### Added
- **Boardroom plan review in the desktop.** The `planApproval` setting existed in desktop Settings, but no desktop UI ever rendered the paused plan — the gate silently auto-approved because the embedded server never listened for `plan:approval-required`. Runs now pause in a proper boardroom modal: T1's proposed sections (with worker counts and descriptions), the reviewer critique, complexity, and estimated cost — approve, reject, drop individual sections, or send a steering note that makes T1 re-plan and re-ask. Unanswered plans still auto-approve after 2 minutes, so a closed window can't hang a run.
- **"Why?" run inspector.** Desktop parity for the CLI's `/why`: a slide-over panel (status-bar button or palette) with the run's decision trail — complexity verdict and classifier reasoning, model per tier, failovers, escalations — plus the delegation-savings receipt and a per-tier cost split. Live via the new `run:why` broadcast, with `GET /api/sessions/:id/why` covering panels opened after the fact.
- **Diff review with per-file revert.** A new changes modal (session row or palette) lists every file a session's runs touched as before/after Monaco diffs — "before" is the same pre-run snapshot `/rollback` uses — with a one-click **revert this file**, finer-grained than the all-or-nothing session rollback. Endpoints: `GET /api/sessions/:id/changes`, `POST /api/sessions/:id/revert-file` (restorable paths are limited to the session's own snapshots).
- **Live comms feed.** Desktop `/comms`: the bottom panel is now tabbed (Terminal · Comms), with a live ticker of PeerBus traffic — peer messages, broadcasts, file locks, barrier syncs — plus your `/steer` injections, timestamped with from → to routing.
- **Insights view (new activity-bar section)** with three tabs:
  - **Costs** — spend/tokens/sessions/runs stat tiles, a 30-day spend-per-day chart (with table toggle), most-expensive-sessions list, and a today-vs-daily-budget meter, aggregated by the new `GET /api/costs`. Desktop runs now also fold their usage into session metadata — previously only CLI runs recorded cost, so app sessions showed $0 forever.
  - **Schedules** — create/pause/delete cron-scheduled prompts (`GET/POST/PUT/DELETE /api/schedules`, cron-validated) with presets; the embedded server now runs a `TaskScheduler`, so schedules actually fire while the app is open and their runs stream into the Cockpit like any other.
  - **Audit log** — browse the encrypted, hash-chained audit trail (`GET /api/audit-chain`) with expandable payloads and a one-click **Verify integrity** that walks the whole chain (`GET /api/audit/verify`).
- **Command palette (Ctrl/Cmd+K).** Fuzzy jump (fuse.js) to any view or action — new chat, settings, terminal, comms, why-panel, diff review — and to any past session, which opens in Chat with its transcript loaded.
- **Smart landing-page download.** The hero's "download the desktop app →" GitHub redirect is now a proper download button: it queries the latest release once, detects the visitor's OS (and Mac architecture), and the click directly starts the right installer — with an all-platforms menu (dmg arm64/x64, exe installer/portable, AppImage/deb/rpm/pacman) and a graceful fallback to the releases page when the API is unreachable.

## [0.16.0] - 2026-07-04

A batch of real orchestration/desktop bugs found by using the app, plus the
landing-page redesign and Azure multi-deployment desktop support.

### Fixed
- **`t3Execution: 'sequential'` didn't actually serialize multi-section plans.** It was only consulted inside a single T2 section's T3 wave (`t2-manager.ts`) — the cross-section dispatcher in `t1-administrator.ts` always ran independent sections' T2 managers (and their T3 workers) in parallel via `Promise.all`, regardless of the setting. It now branches the same way, running sections one at a time when sequential mode is set.
- **Approval prompts reappeared after a T3 worker retry, even with autonomy on.** The retry path built a bare `T3Worker` and never wired it to the run's `PermissionEscalator` (unlike the normal first-attempt path) — so a retried worker always fell back to the escalator-less legacy approval flow, which has no concept of autonomous mode. Retries are now wired identically to first attempts.
- **A user's "Always" grant didn't cover sibling workers under a different T2 section.** Grants were cached keyed by `${parentT2Id}:${toolName}`, so only a worker under the *same* T2 manager benefited. USER- and T1-level "Always" decisions are now cached task-wide, covering every section in the run — matching what the permission model always intended.
- **T1's corrective replan could re-spawn already-completed sections.** After a failed review, the correction-plan prompt carried only the reviewer's one-line critique — no record of what actually finished — so a fresh `T2Manager`/`T3Worker` set had no way to know a section was already done beyond an unverified "don't repeat successful sections" instruction. The correction prompt now includes a structured summary of every completed/partial section's title and result.
- **`cascade` kept re-launching the setup wizard after it was already configured.** The "needs setup" check only exempted `ollama` from needing an API key, but the wizard itself treats `openai-compatible` (local servers) as key-optional too — so anyone using a local-only setup got re-prompted on every run. Also hardened the wizard to reject a blank submission on a field it labels "required" instead of silently saving an incomplete, unusable provider entry.
- **Files landed in the parent of whatever folder was open in Code view.** Opening a folder there only updated the file tree/terminal — task execution stayed pinned to whatever workspace the app was onboarded with, since nothing told the running backend a different folder was now open. Opening a folder in Code view now rebinds the backend's actual execution root immediately (no restart needed).
- **Switching chats while a run was in flight could corrupt the wrong session's transcript.** The global stream/completion handlers applied every event to "whatever's currently on screen" without checking which session the event actually belonged to — so a background run finishing (or still streaming) could overwrite an unrelated session's messages and Stop-button state. Events are now matched against the session/run actually being displayed or tracked before being applied.
- **The Cockpit graph showed nodes from every past run, in every chat.** Agent nodes were a single unscoped list, never cleared. Nodes are now tagged with their session, so a new chat starts with a clean graph and a resumed chat shows only its own history — plus a **"Clean up session"** button to hide (not delete) finished nodes.

### Added
- **Azure multi-deployment desktop Settings.** The Providers tab previously exposed one Azure key + one endpoint, unlike the CLI wizard which already supported multiple deployments. Settings now has a repeating deployment editor (label, endpoint, key, deployment name, API version) — each entry is its own Azure resource, matching what `.cascade/config.json` already supported.
- **Landing page redesign.** New visual identity: the product's real T1/T2/T3 tier colors are used as structural wayfinding (a "cascade spine" for how-it-works, category-colored feature groups), a `$ ls further-capabilities/` manifest replaces the old 20-card feature grid, and the page commits to a single considered dark theme.

## [0.15.2] - 2026-07-04

### Fixed
- **Windows desktop build actually works now (v0.15.1 didn't fully fix it).** v0.15.1 removed the explicit `isolated-vm` rebuild call, but the Windows job still failed the same way — because the CI script's `-w`/`--which-module` flag doesn't restrict what `@electron/rebuild` touches. It maps to `extraModules` ("also make sure to rebuild these"), while the module walker still scans and rebuilds **every** `prod`+`optional` native dependency it finds by default — and `isolated-vm` is an optionalDependency at the repo root, so the `better-sqlite3` rebuild step walked into it and tried (and failed) to link it against Electron's V8 regardless. Switched to `-o`/`--only`, the flag that actually sets `onlyModules` and filters the rebuild list — the only one that truly scopes it. Verified by reading `@electron/rebuild`'s own module-walker source, not just retrying.

## [0.15.1] - 2026-07-04

### Fixed
- **Windows desktop build works again.** The v0.15.0 release published npm and the macOS/Linux installers, but the Windows job failed rebuilding `isolated-vm` for Electron — a structural impossibility (isolated-vm cannot link against Electron's V8 on Windows, and Electron ABIs never match its Node prebuilds), and the step's `|| echo` guard was swallowed by a Windows/Git-Bash exit-code quirk. The desktop app now **deliberately neither rebuilds nor ships isolated-vm**: inside Electron, dynamic tools use the worker sandbox (the designed, tested fallback), while CLI/npm users on plain Node keep the hard V8 isolate via prebuilds. This returns the Windows build to its known-good path permanently.

## [0.15.0] - 2026-07-03

Release-pipeline repair plus a desktop bug round and four features.

### Fixed
- **The release workflow builds again (and desktop installers with it).** v0.14.0's `import type ... from 'isolated-vm'` made COMPILATION require the optional native module; on the Node 20 publish job it didn't install (no prebuild for that ABI), the DTS build failed with TS2307, and the dependent desktop-build matrix never ran — so v0.14.0 shipped with no npm package and no installers. The addon's surface is now declared locally (structural types + a non-literal dynamic import) so the build never needs the module present — proven by building with `node_modules/isolated-vm` removed — and the publish job runs Node 22. *(Note: the empty v0.14.0 GitHub release can be deleted; v0.15.0 supersedes it.)*
- **The Stop button survives switching views.** It was gated on component-local state inside the chat panel; views unmount on section switch, so leaving Chat/Code mid-run destroyed the only way to stop the AI. Run state now lives in the store, a persistent **STOP control appears in the status bar** from any view while a run is active, Cockpit-started runs now carry a sessionId (previously they couldn't be halted at all), and a run finishing off-view no longer leaves the transcript stuck "streaming".
- **Landing page: "View on GitHub" no longer overflows narrow phones.** The nav pill shrinks below 480px and goes icon-only below 380px; `overflow-x: clip` hardens the page against horizontal panning.

### Added
- **Tool-less models are handled efficiently.** Models without native tool-calling used to get the full per-parameter tool contract re-sent on every one of up to 15 agent-loop turns; now the full contract goes out once (re-sent only if the tool list changes) and later turns get a one-line reminder. Cascade Auto also steers tool-heavy subtasks toward tool-capable models.
- **Model capability details fetcher.** The OpenRouter catalog the router already downloads for pricing now also yields **context window, native tool support, and modalities** per model; Ollama models are asked directly via `/api/show` (replacing a hardcoded family allowlist); and unknown local models (custom .gguf on llama.cpp / LM Studio) get a **one-time cached tool-call probe**. Capabilities feed the text-tool gate, the ranker, and Cascade Auto — and show as badges (TOOLS/TXT/VIS/context size) in the desktop model picker.
- **Export / import chats and memories.** Export any chat from the session sidebar, or everything (optionally with *memories* = the project knowledge graph + identities) from **Settings → Data**, as a portable JSON bundle; import merges safely — chats come in as new sessions, newer facts win, existing identities are kept, API keys are never included. Bundles are plaintext; knowledge re-encrypts with the local key on import. REST: `GET /api/export`, `POST /api/import`.
- **Settings → Advanced.** Autonomy, plan approval, approval timeout, T3 execution mode, local concurrency, inference timeouts, reflection, Cascade Auto master toggle, force-tier, live benchmarks, dynamic-tool sandbox, facts extraction, tool creation/persistence, and telemetry — each written (allowlisted + validated) to the same `.cascade/config.json` the CLI uses. Budget tab gains daily/session caps, max tokens per run, and warn-at-%.

## [0.14.0] - 2026-07-03

Two deferred v0.13 designs land: a hard sandbox for generated tools, and a
queryable project knowledge graph.

### Added
- **Hard V8 isolate sandbox for dynamic tools.** LLM-authored dynamic tools ran in a `node:worker_threads` Worker — a robustness boundary (kill timeout, memory cap) but not a security one: the generated code still saw Node globals (`process`, `require`, `process.binding`). They now run in an `isolated-vm` hard V8 isolate whose global has **no Node built-ins at all**, reaching the host only through the same escalator-gated `callTool` and SSRF-guarded `fetch` bridges. Configurable via `tools.dynamicToolSandbox` (`isolate` | `worker` | `auto`, default `auto`). `isolated-vm` is an **optional** native dependency: if it's absent or can't build on a platform, tools transparently fall back to the worker sandbox — nothing breaks. The desktop app ships it rebuilt for the Electron ABI alongside `better-sqlite3`.
- **Project knowledge graph (world-state v2).** `WorldStateDB` gains a queryable `facts(entity, relation, value, source, timestamp)` store with **upsert-and-supersede** semantics (a newer observation replaces the old one rather than appending). A cheap, best-effort extraction pass distills each worker's output into facts (gated by `knowledge.factsExtraction`, default on; respects a subtask's local-only privacy tier). T1 now folds **relevant, deduped facts** into its planning prompt instead of replaying the entire linear log — falling back to the log only when no facts have been extracted yet. The existing encrypted linear log and key handling are unchanged.

## [0.13.2] - 2026-07-03

Desktop bugfix round — the app is usable again.

### Fixed
- **The chat reply streams live again.** After v0.12.23 the transcript only rendered tokens tagged `T1`, but a Simple run has no T1 (its root is a T3) and a Moderate run's root is a T2 — so on the common local-model routes nothing streamed and the answer only appeared at the very end. The run's actual root tier is now tagged `primary` and that stream renders, whichever tier it is (T3 for Simple, T2 for Moderate, T1 for Complex). The Moderate root T2 now streams its synthesis too.
- **Tool approvals actually prompt — and files actually get created.** The dashboard ran tasks with **no approval callback**, so the escalator instantly denied every dangerous tool (file writes, shell) and a "create a file" chat request silently produced nothing. The desktop/web app now shows an **approval modal** for `permission:user-required` (tool, target, and the escalation trail), and the backend parks the blocked run until you answer over the socket. Approve → the tool runs; Deny/timeout → it doesn't, with a clear line instead of silence.
- **Sessions load on connect.** The sidebar was empty until a run finished; the app now fetches the session list on connect and on `runtime:refresh`.
- **Genuinely complex tasks reach T1.** A small local classifier that under-rates a big multi-step build (returning Moderate or a garbled verdict) no longer strands it at T2 — an explicit build+scale signal floors the route to Complex so the full T1→T2→T3 hierarchy engages. Conservative on purpose; short/ambiguous prompts stay cheap.
- **Long model names no longer overflow the dropdown.** The model picker and settings tier selectors clip long ids/`.gguf` paths with an ellipsis and stay inside the viewport/modal instead of blowing the panel out.
- **"Check for updates" is calm during a release build.** While a new desktop build is still publishing, the Updates tab showed the raw electron-updater error (missing `latest.yml`/404). It now shows a plain "You're on the latest version, or a new release is still being published — check back shortly."
- **Landing page fits phones.** A decorative hero glow (600px, centred) pushed the page ~113px past a 375px viewport; it's now clamped so there's no horizontal overflow at any phone width.

### Added
- **Dangerous tools always reach you.** T2 and T1 no longer final-approve a dangerous tool on a small model's say-so — they attach an advisory verdict (approve/deny/unsure + reason) to the request's **escalation trail** and pass it up, so the topmost engaged tier surfaces it to you. Safe/read-only tools still auto-handle; autonomous mode still gates dangerous tools.
- **Manual tier override.** A tier selector in the Cockpit (Auto / T1 / T2 / T3), backed by `routing.forceTier` in config, pins a run's root tier and skips the classifier when set.
- **Per-node monitoring.** Click a node in the Cockpit to open a detail panel showing that tier's role, status, current action, live stream, and recent peer messages.
- **Peer-communication visualization.** When two workers coordinate (`peer:message`), the AgentGraph draws a transient animated edge between them (broadcasts pulse the source outward).

## [0.13.1] - 2026-07-02

### Fixed
- **v0.13.0 now compiles and its tests pass.** The architecture drop landed with 9 TypeScript errors (a duplicate `GenerateOptions` declared in the router while also imported from types; `featureTag` missing from the real `GenerateOptions`; `costByFeature` missing from `getStats()`/`resetStats()`; an invalid cast in the model-performance tracker; a `string | Record` passed to `RedactionLayer.redact`) and 4 failing tier tests (tiers called `router.getWorldStateDB()` unconditionally, crashing any router built without one — now optional calls). Also fixed `WorldStateDB.getFormattedState()` joining entries with a literal `\n` instead of newlines.
- **The T2-critic no longer spawns an entire manager hierarchy per critique.** Reflection previously created a full `T2Manager` (which decomposed the critique into its own T3 subtasks — costing more than the work under review), and those critic-spawned workers hit the reflection step themselves: unbounded recursion whenever `reflection.enabled` was on. The critic is now a single independent call routed to the T2-tier model — a different model than the worker it grades — keeping the verdict→revise loop, capped by `maxRounds`.

### Added
- **Per-path privacy tiers.** `privacy.paths` config (gitignore syntax): a subtask touching a `local-only` pattern is forced onto private models — Ollama, or an OpenAI-compatible endpoint on a loopback/private host — with a hard error rather than a silent cloud fallback, and its raw output is withheld from T2/T1 (they see only a success/fail status line).
- **Tamper-evident audit log.** The encrypted audit DB now hash-chains every entry to its predecessor; any edited, deleted, or reordered row breaks the chain. Verify with the new `/audit` CLI command or `GET /api/audit/verify`.
- **Live steering.** `/steer <text>` (CLI), a Steer bar in the desktop Cockpit during active runs, and `POST /api/inject` (previously a dead-end broadcast nothing consumed) now deliver corrections into running T3 workers, applied at their next agent-loop step and recorded in the audit log.
- **Session rollback in the desktop.** A rollback button on each session row (with confirmation) restores every file the session's runs touched to its pre-run snapshot via the new `POST /api/sessions/:id/rollback` — desktop parity with the CLI's `/rollback`.
- **Cost-per-feature surfaced end-to-end.** `CascadeRunResult.costByFeature` is now populated and shown in the desktop chat after each run (top features by spend), alongside the CLI cost panel wiring from v0.13.0.
- **Roadmap.** `docs/ROADMAP.md` captures the deferred designs: WASM/isolate sandboxing, knowledge-graph world state, IDE extensions, multi-plan branching.

## [0.13.0] - 2026-07-02

### Added
- **v0.13 architecture drop** (merged via #103): encrypted `AuditLogger` and `WorldStateDB` (`.cascade/audit_log.db`, `.cascade/world_state.db`), `RedactionLayer` applied at the T3→T2 boundary, feature-tag cost tracking in the router + CLI cost panel, T1 planning fed by the project world state, and a desktop Stop button (`session:halt`). Stabilized in 0.13.1.

## [0.12.23] - 2026-07-02

### Fixed
- **Multi-tier runs no longer garble the chat reply.** Every tier streams tokens (T1's final answer, plus each T2/T3 worker's raw output — `<think>` blocks included), and the app appended them all into the one visible assistant message, interleaving parallel tiers into nested/duplicated thinking tags and scrambled text. The transcript now only renders T1's stream; T2/T3 models still reason internally (nothing is disabled), and their progress stays visible through the AgentGraph's live action labels.
- **Markdown tables now render.** `react-markdown` v9 needs the `remark-gfm` plugin for pipe-tables; it was never installed, so `| a | b |` showed as plain text — in chat *and* in the docs viewer, which already had table styling that could never trigger. Both now parse GFM.
- **New chats become sessions again (and desktop sessions survive restarts).** Runs started from the desktop app were never written to the store — only the CLI persisted sessions — so the sidebar only ever showed CLI runs, and deleting those left it empty forever. Both desktop run paths (socket and REST) now persist the session, its messages, and its runtime status, broadcasting the update live.
- **File-explorer New File / New Folder / Rename actually work.** They used `window.prompt()`, which Electron silently no-ops — the dialog never appeared and the action died with it. All explorer inputs now use an in-app dialog, and Delete's confirm matches. Right-clicking *empty* explorer space (previously dead) now opens a root-scoped menu.

### Added
- **Mermaid diagrams.** ```mermaid fences in chat render as live diagrams (theme-aware, lazy-loaded), falling back to a highlighted code block while streaming or on a parse error.
- **Resume a past session.** Selecting a session (sidebar, or the new picker in the Code view's chat panel) loads its stored transcript and continues the conversation — the backend folds recent history into the next run's context.
- **Open Terminal Here.** Right-click a folder (or empty explorer space) to open the integrated terminal in that directory.
- **Collapsible session list.** The sidebar collapses to a slim rail (and auto-collapses when you pick a session); the Code view drops the full sidebar entirely in favor of the chat panel's session picker.

## [0.12.22] - 2026-07-01

### Fixed
- **Chat responses through a local (OpenAI-compatible) endpoint showed every word doubled.** `src/dashboard/server.ts` delivered `stream:token`/`tier:status` to the requesting client through two overlapping paths at once — `emitToSocket(socketId, ...)` *and* `broadcast(...)` (which is `io.emit(...)`, already reaching every connected socket including that one) in the chat-UI path, and `broadcast(...)` *and* `broadcastToRoom(...)` in the REST `/api/run` path. The single client-side listener appended both deliveries, so every streamed token — and therefore every word, and a model's `<think>` tags — appeared twice. Each event is now delivered exactly once, matching the sibling handlers (`session:complete`, `session:error`, `permission:user-required`) that were already correct.
- **Chat/Code responses were never rendered as markdown.** `ChatView`'s message bubble printed `message.content` as plain text; `react-markdown` and `react-syntax-highlighter` were already installed and used in the docs viewer but never wired into chat. Assistant messages now render through `ReactMarkdown` (bold, lists, tables, syntax-highlighted code fences).
- **A model's `<think>...</think>` reasoning was shown raw and inline with the answer.** Reasoning-tuned local models (and the synthetic `<think>` wrapping already used for Anthropic/OpenAI thinking deltas) had no frontend handling at all. It's now parsed out of the message and shown in a collapsed "Thinking" toggle, separate from the answer, with a live indicator while still streaming.

### Added
- **A chat panel in the Code view.** The Code tab had no way to chat at all. A resizable panel (drag its left edge) can now be toggled from the Code view's header, showing the same conversation/session as the Chat tab — reusing a new shared `ChatPanel` component instead of a second, divergent chat implementation.

## [0.12.21] - 2026-07-01

### Fixed
- **OpenAI-compatible endpoints with no API key configured were never discovered, no matter the base URL.** Local servers (llama.cpp / LM Studio / vLLM run without `--api-key`) need no key, so the OpenAI-Compatible provider's `apiKey` is legitimately left unset — but `OpenAICompatibleProvider`'s constructor called `super(config, model)` before applying its "not-required" fallback, and the underlying `openai` SDK throws in its own constructor whenever `apiKey` is undefined and `OPENAI_API_KEY` isn't set in the environment (which it never is on a desktop install). That exception was silently swallowed everywhere the provider gets constructed — the availability check and the real model discovery — so the Models tab showed the bare "endpoint unreachable?" placeholder with no further detail, even while a direct diagnostic probe (and `curl`/a browser) reached the very same endpoint successfully. This reproduced identically for `localhost`, a LAN IP, or a hostname, since the failure had nothing to do with the network target. The constructor now passes the same fallback key into `super()` so construction never throws. Model discovery for a configured OpenAI-compatible endpoint no longer depends on a separate, redundant reachability probe succeeding first, and the Models tab now surfaces a concrete reachable-but-not-yet-listed message instead of staying silent when a probe succeeds but no models were discovered.

## [0.12.19] - 2026-06-30

### Fixed
- **OpenAI-compatible endpoints no longer read as “unreachable” when they redirect or compress `/v1/models`.** Discovery reaches local endpoints through a Node `http`/`https` fetch shim that issued a single raw request — it did not follow redirects or decompress responses. So a healthy endpoint (e.g. `http://localhost:8900/v1`) whose `/v1/models` answered with a `307`/`308` redirect (trailing-slash canonicalisation, reverse proxy, http→https) made the availability check see a non-2xx status and skip discovery entirely, and a gzip/deflate/br response body made the JSON parse throw — either way the model dropdown stayed empty and showed “endpoint unreachable?”, even though a browser/curl reached the same URL fine. The fetch shim now follows redirects (IPv4-preferring, method/body preserved for 307/308) and transparently decompresses gzip/deflate/br (SSE chat completions still stream). The Settings → Models picker now surfaces the concrete probe reason (HTTP status / 0 models / error) instead of a generic “unreachable?” when discovery comes up empty.

## [0.12.18] - 2026-06-30

### Fixed
- **OpenAI-compatible endpoints now reached via Node'''s http stack.** Live debugging showed the endpoint returns 200 to the renderer and to a child Node process (no proxy set), yet the Electron main process could not discover it through global fetch (undici) or Chromium'''s net.fetch. The OpenAI-compatible provider now performs discovery and generation over Node'''s lower-level http/https modules (a streaming-capable fetch shim), which reaches loopback servers reliably from the main process. Reverted the earlier net.fetch routing. `listModels` also returns a direct endpoint probe (status + model count) so any remaining failure is concrete.

## [0.12.17] - 2026-06-30

### Fixed
- **Local model endpoints unreachable from the app despite working in a browser.** With a system proxy or VPN present, Chromium auto-bypasses `localhost`/`127.0.0.1` but the Electron backend'''s Node `fetch` does not — so llama.cpp / Ollama / vLLM / LM Studio endpoints read as “unreachable” (empty model dropdown) even though the same URL returns 200 in a browser. The backend now routes plain-HTTP (loopback / LAN) requests through Chromium'''s network stack (`net.fetch`) — the same path the renderer uses; HTTPS cloud APIs are unchanged. (Confirmed live: `listModels` returned cloud models but no OpenAI-compatible ones, while a renderer fetch to `/v1/models` returned 200.)

## [0.12.16] - 2026-06-30

### Fixed
- **OpenAI-Compatible endpoints a browser could reach but the app couldn'''t.** Discovery now probes `/v1/models` with a tolerant direct fetch instead of the OpenAI SDK'''s typed `models.list()`, which threw on non-standard local-server payloads (llama.cpp / LM Studio return an extra `models` array and filesystem-path model ids) and surfaced as a misleading “endpoint unreachable.” The model dropdown now populates from these servers.
- **Models dropdown could never fill when a tier was pinned to a not-yet-discovered model.** `listModels` no longer aborts when a pinned tier override can'''t resolve — it returns the discovered models anyway. The real discovery error is now logged instead of swallowed.

## [0.12.15] - 2026-06-27

### Fixed
- **Local endpoints over `localhost` no longer read as “unreachable.”** Node prefers IPv6 (`::1`) for `localhost`, but local model servers (llama.cpp / Ollama / vLLM / LM Studio) bind IPv4 (`127.0.0.1`) by default — so an endpoint your browser and curl reach appeared offline from the app (empty model dropdown, “endpoint unreachable”). Cascade now forces IPv4 resolution process-wide and rewrites a literal `localhost` host to `127.0.0.1` for the OpenAI-Compatible and Ollama providers.

### Changed
- **Richer Code empty state.** With no folder open, the Code tab shows an illustrated prompt with a prominent **Open Folder** button and a **Recent folders** list instead of a single line of text.

## [0.12.14] - 2026-06-27

### Fixed
- **OpenAI-Compatible / Ollama model picker now lists the endpoint’s real models.** In Settings → Models, choosing an OpenAI-Compatible (vLLM / llama.cpp / LM Studio) or Ollama tier auto-fetches the endpoint’s `/v1/models` and offers them as a dropdown instead of requiring a hand-typed id. Picking the exact id the server reports fixes the “could not connect” caused by a typed id (e.g. a `.gguf` filename) not matching what the endpoint serves. A refresh button re-discovers on demand, a “Custom…” option keeps manual entry, and the list refreshes after Save — no backend restart needed (discovery already runs per run).

## [0.12.13] - 2026-06-27

### Added
- **Usable code editor.** The Code tab is now a working editor: **Open Folder** (browse any folder, not only a Cascade run), **Save** with `Ctrl`/`Cmd`+`S` (writes to disk, with a dirty-dot indicator), **tabs** for multiple open files, a right-click **context menu** in the file tree (new file, new folder, rename, delete-to-trash), and **search across files** (a workspace-wide text search whose results jump to the matching line). Backed by an expanded file bridge (`writeFile`, `mkdir`, `createFile`, `rename`, `delete` via OS trash, `search`).

## [0.12.12] - 2026-06-27

### Added
- **Midnight theme.** A new selectable appearance preference (Settings → Appearance) applying the deep-navy + violet "Cascade design" palette. System / Light / Dark are unchanged; Midnight is a renderer-only palette (native window chrome follows Dark) and persists across launches like the other preferences.

## [0.12.11] - 2026-06-26

### Added
- **Providers settings tab with editable endpoints.** The Settings → Providers tab now exposes an **OpenAI-Compatible** entry (API key + **Base URL**, e.g. `http://localhost:8000/v1`) so you can point Cascade at vLLM / llama.cpp / LM Studio / any OpenAI-compatible server, and an editable **Ollama endpoint** (default `http://localhost:11434`). Endpoints persist to the provider config via the `getSettings`/`updateSettings` IPC and are picked up live by the backend.

## [0.12.10] - 2026-06-26

### Fixed
- **Terminal crashed the view with "process is not defined."** `TerminalPanel` called `process.cwd()` in the renderer, where `process` doesn't exist. It now passes a safe default cwd to the PTY.
- **Chat responses showed only the latest word.** Streamed tokens are deltas, but the store *replaced* the message on each token (and both App and Chat listened, which would double an append). The store now appends, and only the global handler streams — so replies accumulate correctly.

### Changed
- **Chat model is decoupled from the tiers.** The Chat model picker now uses its own selection (`activeModel.chat`) instead of overwriting the T1 tier, so picking a chat model no longer changes your T1/T2/T3 configuration or the status bar.
- **Cockpit prompts are no longer invisible.** Sending from the cockpit now records the prompt in the shared transcript — shown inline in the cockpit and mirrored into the Chat view (with the streamed reply) — instead of clearing with no trace.

## [0.12.9] - 2026-06-26

### Fixed
- **Cockpit/chat prompts vanished silently on failure.** A run that errored before any tier spawned disappeared with no feedback because the app handled `tier:status` but not `session:error`. The app now surfaces run failures in a dismissible banner (and clears it on success), so you see *why* a run failed instead of the prompt just clearing.
- **"Check for Updates" reported the updater as unavailable in the installed app.** `electron-builder` excluded all of `node_modules` except `node-pty`, so `electron-updater` was never packaged and `require('electron-updater')` threw. The packaging now includes every production dependency (excluding only the `cascade-ai` workspace package, shipped separately as `cascade-core`).
- **Ollama was absent from the model picker** when no local models were discovered. The picker now always offers Ollama quick-picks (plus the existing free-text model id / `.gguf` field), and still prefers the live-discovered list when Ollama is running.
- **CLI/desktop didn't show model "thinking".** The Anthropic provider rendered `<think>…</think>` from `thinking_delta` events but never requested extended thinking. It now enables extended thinking for the 4.x reasoning models (Opus 4 / Sonnet 4) with the required `temperature = 1` and a safe `budget_tokens`; other models are unchanged.

## [0.12.8] - 2026-06-23

### Fixed
- **Packaged desktop app was permanently "offline" (and Settings/save/model lists all failed).** The embedded backend kept every dependency external but only `better-sqlite3` was shipped, so it crashed at the first `require('glob')` during config load and never started. The desktop now embeds a self-contained `desktop-core` bundle (all JS deps inlined; only native/optional modules stay external), so the backend actually starts. The npm CLI build is unchanged.
- **OpenAI-compatible (llama.cpp / LM Studio / vLLM) endpoints were never usable.** They have no fixed model catalog, so the provider was never detected as "available", its models couldn't be selected, and a configured local model couldn't resolve to it. The router now synthesizes a seed so these endpoint-configured providers are detected and their models discovered.
- **Local `.gguf` model mislabeled as Ollama.** With both `ollama` and `openai-compatible` configured, a configured model id with no provider prefix (e.g. `gemma-4-12b-it-Q4_K_M.gguf`, including a full `C:\…\model.gguf` path) was attributed to Ollama. Now the OpenAI-compatible endpoint's models are discovered at init for exact-id resolution, and the heuristic recognizes a `.gguf` / filesystem-path id (POSIX or Windows) as OpenAI-compatible. Ollama `family:tag` ids still resolve to Ollama. Added regression tests.
- **Trivial prompts (e.g. "who are you") triggered the full multi-agent build.** Self-identity/capability questions weren't treated as conversational, and the complexity classifier parsed only the first token of the reply — so a chatty local model's preamble fell through to `Complex`. Now such prompts short-circuit to Simple, and an unparseable classifier reply defaults to the cheap route, never `Complex`.
- **OpenAI-compatible API key was labeled "required".** Local servers need no key; the CLI setup now marks it optional (empty was already accepted).
- **Download page linked the wrong Windows file.** It surfaced whichever `.exe` came first (the portable app); it now lists the installer (recommended) and the portable separately.
- **Linux `deb`/`rpm`/`pacman` packaging failed** with "Please specify project homepage". Added the `homepage` + `license` metadata fpm requires, so the release now builds all Linux installers (and Arch `pacman`) alongside the AppImage.

### Added
- **Desktop chat model picker shows your real models.** It now lists the actual discovered models (Ollama tags, OpenAI-compatible/llama.cpp models, cloud catalog) grouped by provider, with a free-text entry to type any model id or `.gguf` path — works even when the live backend is unavailable.

## [0.12.7] - 2026-06-23

### Fixed
- **Desktop app stuck "offline" / could not chat.** The desktop Socket.IO client used the default parser while the embedded dashboard server encodes packets with `socket.io-msgpack-parser`, so the handshake never completed. The client now uses the matching parser (as the web dashboard already did).
- **Desktop Settings "Save" did nothing when the backend failed to start.** The shared Cascade config now loads independently of (and before) the dashboard server, so API keys, per-tier models, and budget always persist — even when the socket backend is unavailable. The status bar shows a tri-state (connected / reconnecting / offline · retry) with one-click backend restart.
- **Help/tour panel could not be closed.** It was anchored to the viewport and overlapped the draggable title bar, which swallowed the close click. It is now anchored to the content area and also closes via Escape or click-outside.

### Added
- **System-aware light/dark theming (desktop).** A JetBrains Fleet / Xcode-inspired palette with `System` / `Light` / `Dark` preference (follows the OS by default), persisted and applied across the app, Monaco editor, and terminal. Choose it in Settings → Appearance.
- **In-app self-update (desktop).** Settings → Updates shows the current version, a Check for Updates button, live download progress, and Restart & Install. Background auto-update on launch is retained.

### Changed
- **Cross-platform desktop installers.** The release now builds macOS `dmg` + `zip` (x64/arm64), Windows `nsis` + `portable`, Linux `AppImage` + `deb` + `rpm`, and Arch Linux `pacman`, with auto-update manifests.

## [0.12.6] - 2026-06-21

### Fixed
- **Cost & savings always showed $0.00.** Configured per-tier model overrides (and any current model id missing from the bundled catalogue, e.g. `claude-sonnet-4-6` / `claude-opus-4-8`) resolved to zero pricing, so total cost and "saved vs all-T1" both read $0. The catalogue now includes the current Claude model ids, and cost calculation falls back to catalogue pricing by model id whenever a `ModelInfo` arrives without it. Local models stay $0 as intended.
- **Workers ran sequentially even when independent.** T1 flagged two sections as "overlapping" if they shared even one keyword and then chained *all* flagged sections into a single sequential line — collapsing parallelism for tasks where most sections mention common words ("code", "test"). Overlap now only injects a duplication warning for soft overlap; it serializes a *single pair* only on strong overlap (≥3 shared keywords and ≥60% of the smaller set).
- **Dependency deadlocks.** When a worker's dependency failed or timed out it returned ESCALATED without publishing a terminal status, so each dependent then waited out the full 120s peer timeout — stacking into an apparent deadlock. Workers now publish a terminal status on dependency-wait early returns (dependents unblock immediately), and the dependency wait is bounded to 60s.

### Changed
- Added regression tests for catalogue-pricing fallback and the section-overlap heuristic.

## [0.12.5] - 2026-06-21

### Fixed
- **Desktop: API keys could not be saved from Settings.** The Settings panel saved only over the Socket.IO backend and silently no-op'd whenever that backend was offline. Saving now goes through a backend-independent Electron IPC path (`cascade:updateSettings` / `cascade:getSettings`), surfaces errors instead of failing silently, and refreshes the per-provider "key set" indicators after saving.
- **Desktop: onboarding dropped the OpenAI-compatible / Azure Base URL.** It was collected during onboarding but never persisted; it is now threaded through `setConfig`.
- **CLI: wrong `--version` and a spurious "Stale build" warning on every run.** `CASCADE_VERSION` was a hardcoded literal that had drifted from `package.json`; it is now injected from `package.json` at build time, so the compiled bundle's version can no longer drift.

### Changed
- **Build: externalize optional native modules.** `tsup` now marks `keytar` and `node-notifier` as `external`, so the bundle (also shipped as the desktop `cascade-core`) builds even when those optional native binaries are absent.

## [0.12.4] - 2026-06-21

### Added
- **Per-tier provider + model selection (CLI & desktop).** Each tier (T1/T2/T3) can now bind to a specific provider *and* model, with `Auto` letting routing pick. The desktop Settings → Models tab gained a provider dropdown beside each tier's model picker, and the CLI gained `cascade models set <tier> <provider:model|auto>` / `cascade models unset <tier>`. Both write to the same workspace config, so the choices are shared. Routing already understood the `provider:model` override syntax; `auto` is now treated as "no override" everywhere.
- **In-app animated tour.** The Help panel's *Watch* tab no longer shows a "Tutorial video coming soon" placeholder — it plays a self-contained, auto-advancing animated walkthrough (`AnimatedTour`) driven by each context's existing tour steps, with play/pause, prev/next, restart, and a progress bar. A rendered HyperFrames video still takes precedence once a `VIDEO_ID` is populated.

### Fixed
- **Chat could not send in the packaged app.** The desktop `main.ts` constructed `DashboardServer` with the wrong arguments (`{ port, token }` instead of `(config, store, workspacePath)`), so the backend threw on startup, the Socket.IO connection was never established, and the send button stayed permanently disabled. The backend is now wired correctly through `ConfigManager`/`MemoryStore` on a private loopback port.
- **Packaged backend missing its database engine.** `better-sqlite3` (kept external by tsup, as native modules can't be bundled) was never shipped, so the backend crashed on launch. It's now copied into the core's resource `node_modules` (with `bindings`/`file-uri-to-path`) and rebuilt for the Electron ABI in CI.
- **Onboarding re-appeared on every launch.** `electron-store` was never installed/bundled, so `require('electron-store')` always threw and fell back to an in-memory map wiped on each launch — `onboarding_done` never persisted. Replaced it with a dependency-free JSON file in `userData`.
- **Settings → Save did nothing.** The backend mutated config only in memory and never wrote it back; the modal also never pre-loaded existing values. `config:update` now persists to the workspace config file, and the panel pre-fills current per-tier models, budget, and which providers already have a key (keys are never echoed back).
- **Provider keys never reached the backend.** Onboarding/Settings keys were written to the system keychain (also unbundled) while the backend read the Cascade config — a dead end. Keys now flow into the shared workspace config the backend actually uses, with `google → gemini` and `groq → openai-compatible` mapped correctly.

## [0.12.3] - 2026-06-21

### Fixed
- **Windows desktop build failure (VS 18 / 2026).** The `windows-latest` GitHub Actions runner now resolves to the `win25-vs2026` image which ships Visual Studio 18 (2026). Both `node-gyp` and `@electron/node-gyp` only recognise VS major versions 15–17 (2017–2022); VS 18 returns `versionYear: undefined` and the build aborts with "could not find VS 2017 or newer". Pinned the Windows matrix entry to `windows-2022` which ships VS 17 (2022) and is fully supported by all current node-gyp/node-pty toolchains.

## [0.12.2] - 2026-06-21

### Fixed
- **Windows desktop build failure.** The `node-pty` rebuild failed because `@electron/rebuild@3.6.x` (and electron-builder's bundled copy) depend on `node-gyp@9.4.1`, which can no longer detect Visual Studio 2022 on the CI runner ("Could not find any Visual Studio installation to use"). Upgraded `@electron/rebuild` to `^3.7.2`, which uses the Electron-maintained `@electron/node-gyp` fork with current VS 2022 detection, and set `npmRebuild: false` in `electron-builder.yml` so packaging reuses the binary from the explicit rebuild step instead of recompiling it with electron-builder's older bundled `node-gyp`.

## [0.12.1] - 2026-06-21

### Fixed
- **node-pty crash in packaged app.** Moved `node-pty` from `devDependencies` to `dependencies`, added `asarUnpack` for `**/*.node` and `node_modules/node-pty/**` in `electron-builder.yml`, and added an `@electron/rebuild` step in the `build-desktop` CI job so the native binary is compiled for the target Electron ABI before packaging.
- **Chat view gets no response.** The frontend emitted `cascade:run` over Socket.IO but the backend had no listener. Added `onCascadeRun` + `emitToSocket` to `DashboardSocket` and wired a full Cascade run in `DashboardServer` that streams tokens back to the originating socket and emits `session:complete`.
- **ModelPicker dropdown clips above the window.** Changed `bottom: '100%'` → `top: '100%'` so the list opens downward from the header. Added `maxHeight: 280` + `overflow-y: auto` so all models are reachable. Fixed `ChatView` which was passing `tier="t1"` (non-existent prop) instead of the correct `value` / `onChange` pair; added `setActiveModelT1` Redux action so model selection persists to the store.
- **Expanded provider + model lists.** Onboarding now shows 7 providers: Auto (Smart Routing), OpenAI, Anthropic, Google Gemini, Groq, OpenAI-Compatible (Azure / Mistral / LM Studio / Together…), and Ollama. Auto and Ollama skip the API key step; OpenAI-Compatible shows a Base URL field; the provider list is scrollable so the card never overflows. `ModelPicker` gained Auto, GPT o1/o3-mini, Llama 3.3 70B (Groq), and Mixtral 8×7B (Groq) entries.

## [0.12.0] - 2026-06-20

### Added
- **Session sidebar.** A 240px panel between the activity bar and main content shows the live session history pulled from the backend via the `runtime:update` Socket.IO event. Each row displays a status dot (green for ACTIVE), session title, latest prompt preview, and a relative timestamp. Clicking a row emits `leave:session` + `join:session` to switch context; hovering reveals a delete button that calls `DELETE /api/sessions/:id`.
- **Tab bar.** A 35px strip above the main content tracks open files (Code view) and active sessions as typed tabs. Tabs have type-specific icons (`FileCode` for files, `Cpu` for sessions), a dirty-state indicator (•), and a close button (×). Clicking switches the active tab; the view routes accordingly.
- **First-run onboarding.** When no provider API key is configured (`cascade:getConfig` returns `onboardingDone: false`), the app renders a full-screen onboarding flow: welcome / provider selection (OpenAI · Anthropic · Google · Groq · Ollama) / API key entry with visibility toggle / workspace directory picker / done animation. Keys are written to the system keychain via `keytar`; the workspace is persisted in `electron-store`. A new `cascade:setConfig` IPC handler + `selectDirectory` dialog are added to `main.ts` and `preload.ts`.
- **◈ logo mark.** The title bar brand mark changed from a solid "C" square to the ◈ (U+25C8) symbol, matching the Claude Design reference.

### Changed
- **Catppuccin Macchiato-inspired palette.** All design tokens shifted to a deeper, bluer palette: `--bg-base #06080f`, `--bg-surface #0f1117`, `--bg-raised #131520`, borders `#1a1d2e`, text `#cdd6f4` (lavender), accent violet `#7c6af7`, T2 lightened to `#b87fff`, T3 deepened to `#00d4e8`, success green `#22d47a`. All 31 components read `var(--…)`, so the palette propagates automatically.
- **Title bar** height 40px → 38px; background updated to `--bg-surface`; Windows titleBarOverlay updated to match.
- **Activity bar** width 52px → 48px; active indicator rail 3px → 2px; button chip 40×40px → 32×28px; inactive icon color dimmed to `--text-dim`.
- **Status bar** height 24px → 22px; background `#0b0d15`; connection dot uses new `--success` color.
- **Cockpit.** Agent graph background replaced with a CSS dot-grid (`radial-gradient` at 22px spacing); header shrunk to 35px; task input bar height set to 50px with `#0f1117` background.
- **Agent graph** tier colors updated: T2 `#b87fff`, T3 `#00d4e8`; node fill `#131520`; edge and progress bar colors updated accordingly.

## [0.11.1] - 2026-06-20

### Added
- **Branded app icon.** Replaced the placeholder with a 1024×1024 "cascade-C" monogram — five stacked bars cascading violet (`#8b7cf9`) → cyan (`#3ec9d6`) on a deep charcoal (`#0a0a0d`) background, matching the app's design tokens. The icon is generated deterministically by `app/build-icon.cjs` (pure Node, no deps) via `npm run gen:icon -w app`, and `electron-builder.yml` now sets explicit `mac.icon` / `win.icon` (alongside `linux.icon`) so every platform installer carries the mark.
- **Custom title bar.** The window is now frameless (`titleBarStyle: hidden` / `hiddenInset`) with a themed, draggable title strip drawn in the renderer (`TitleBar.tsx`) carrying the Cascade brand mark, name, and a live connection dot. Native window controls are themed to the dark palette via `titleBarOverlay` on Windows/Linux and inset traffic lights on macOS.

### Fixed
- **Removed the unstyled native menu bar.** The default OS `File / Edit / View / Window / Help` menu bar clashed with the dark UI. It's now hidden (`autoHideMenuBar`), with a role-based application menu kept only so standard keyboard shortcuts (copy/paste/undo, reload, devtools, zoom, quit) keep working.
- **No more endless "Reconnecting to Cascade backend…" banner.** When the embedded backend fails to start in a packaged build, `main.ts` left `backendPort` set, so the renderer retried a dead port forever. It now resets `backendPort`/`authToken` so the app shows a clean offline state. The `extraResources` filter also now includes `**/*.node`, so the bundled `keytar` native addon ships in the installer — a likely cause of the backend failing to load.

## [0.11.0] - 2026-06-20

### Changed
- **Desktop app deep redesign.** Reworked the Electron app's visual identity around an evolved, dark-mode-first design-token system in `app/index.html` — a cooler layered neutral ramp, a primary violet + secondary cyan accent, per-tier identity colors (T1 amber · T2 violet · T3 cyan), semantic success/warn/danger/info tokens, an elevation + radius scale, and refined focus, selection, and scrollbar styling. Every view reads these tokens, so the new palette propagates consistently across Cockpit, Chat, Code, Settings, and the help panel.
- **View-by-view polish.** Tier-colored agent graph nodes with live status dots and progress bars, a tier legend and richer empty states in the Cockpit, refined chat message bubbles with a streaming cursor, gradient send/save actions with hover affordances, an explorer header in the Code view, a blurred settings modal, and lucide-icon thumbs for session rating. No orchestration, socket, IPC, or routing logic changed — presentation only.

### Fixed
- **Landing page now scales on mobile.** The marketing `index.html` no longer overflows on phones: the 4-column complexity table scrolls horizontally inside a wrapper instead of crushing, a new sub-480px breakpoint stacks the hero/CTA/download buttons full-width, reduces hero padding and headline sizes, reflows the T3 worker grid to two columns, and tightens card and table padding. Hero eyebrow version string refreshed to the current release.

## [0.10.4] - 2026-06-20

### Fixed
- **Desktop installers now attach to the GitHub Release.** The `build-desktop` job built the DMG/EXE/AppImage correctly on every runner, but each upload was skipped with `existing type not compatible with publishing type (existingType=release publishingType=draft)`. The release job publishes a non-draft GitHub Release, while `electron-builder` defaults to `releaseType: draft` and refuses to publish into a mismatched existing release. Setting `releaseType: release` in `app/electron-builder.yml` makes the installers and `latest*.yml` auto-update metadata attach to the release as intended.

## [0.10.3] - 2026-06-20

### Fixed
- **Release pipeline lockfile.** `electron-updater` was added to `app/package.json` in v0.10.2 but `package-lock.json` was not regenerated, causing `npm ci` to fail in CI. Lockfile updated so `npm ci` resolves all transitive deps cleanly.

## [0.10.2] - 2026-06-20

### Added
- **Adaptive learned routing.** Cascade Auto now tracks which models perform best per task type in `~/.cascade/model-perf.json` — a file that survives updates and grows over time. Explicit user ratings via `/rate good|bad` CLI command (or thumbs-up/down in the desktop app) carry 3× weight vs. auto-detected outcomes, letting the routing graph learn fast from real feedback.
- **`cascade stats` command.** Prints a per-task-type model ranking table from accumulated routing history. Shows success rate, sample count, and average cost so you can see exactly what the router has learned.
- **Desktop auto-updater.** The Electron app now checks for new GitHub releases on startup via `electron-updater` and shows a system notification when an update is available or downloaded.
- **Settings panel.** Gear icon in the activity bar opens a modal with three tabs: API Keys (Anthropic / OpenAI / Google), Model Defaults (T1/T2/T3 per-tier dropdowns), and Budget & Bias (max cost per run, routing bias radio).
- **Reconnection status banner.** An amber strip appears at the top of the main area when the desktop app loses its backend connection, replacing silent failures with a clear visual cue.
- **React error boundary.** Uncaught render errors now show a recovery screen with the error message and a Reload button instead of a blank white page.

## [0.10.1] - 2026-06-20

### Fixed
- **Desktop-app release pipeline.** The 0.10.0 release workflow failed at `npm ci` because the
  new `app` workspace pulled in `react-joyride`, whose React 15–18 peer range conflicts with
  React 19. Replaced `react-joyride` with a built-in, dependency-free walkthrough overlay
  (removing the React 19 `findDOMNode` runtime risk at the same time), regenerated the lockfile
  to include the `app` workspace, and wired `electron-builder` into the `build-desktop` job with
  auto-generated app icons so the macOS/Windows/Linux installers (and auto-update metadata) attach
  to the GitHub Release correctly.

## [0.10.0] - 2026-06-20

### Added
- **Cascade AI Desktop App.** Purpose-built Electron application with three switchable
  view modes: Cockpit (live agent orchestration graph + task input), Chat (conversational
  multi-agent interface with streaming), and Code (file tree + Monaco editor + agent diffs).
  Includes a built-in terminal (xterm.js + node-pty), system tray, desktop notifications
  for escalations and completions, and auto-updater via GitHub Releases.
- **Contextual help system.** Every UI surface has a `?` button that opens a slide-in panel
  with three tabs: Watch (HyperFrames video tutorials), Tour (interactive walkthrough),
  and Docs (searchable markdown reference with syntax highlighting).
- **Desktop installer CI.** Release workflow now builds and attaches macOS (.dmg),
  Windows (.exe), and Linux (.AppImage) installers to every GitHub Release automatically.

## [0.9.7] - 2026-06-20

### Added
- **Cascade Auto per-T2-manager model routing.** When `cascadeAuto` is enabled, each T2 manager
  now independently selects the benchmark-best model for its section type (coding, writing,
  analysis, …) — matching the per-subtask routing T3 workers already had. Concurrent T2 managers
  handling different section types will automatically use different models.

## [0.9.6] - 2026-06-16

Tool-sandbox hardening for runtime tool generation. LLM-authored tool code is now treated as
untrusted end-to-end: isolated execution, mandatory approval, and re-validated persistence.

### Security
- **Generated tools now run in a worker thread, not `node:vm`.** `node:vm` was never a security
  boundary (its `timeout` can't stop async runaway, code shared the main heap, and a throw could take
  down the TUI). Execution moved to `node:worker_threads` (built-in — no native dependency), giving an
  **enforceable kill timeout** (`worker.terminate()`, verified terminating an infinite loop in ~600 ms),
  a memory cap (`resourceLimits`), and crash containment. Cascade's privileged objects (registry,
  router, the permission escalator) stay on the main thread; the worker reaches them only through a
  message bridge whose `callTool` path is escalator-gated and whose `fetch` path stays SSRF-guarded by
  `safeFetch`. Timeout is tunable via `CASCADE_DYNAMIC_TOOL_TIMEOUT_MS`.
- **Dangerous tool calls now default-deny.** A generated tool that calls a dangerous tool (`shell`,
  `file_write`, `file_delete`, …) when no approver is wired is now **denied** instead of executing
  unguarded. The escalator is resolved **lazily at call time**, so tools registered before the per-run
  escalator exists (persisted at init, received from a peer) are still gated.
- **Persisted/peer tools load as untrusted and re-validated.** `.cascade/dynamic-tools.json` entries
  (and peer-broadcast specs) are re-checked on load and marked **untrusted**, so any dangerous action
  always **re-escalates** to you (`forceReprompt` bypasses the session approval cache) — a tool authored
  in a prior, possibly prompt-injected, run can no longer silently re-arm. New `persistDynamicTools`
  config (default `true`) disables persistence entirely when set to `false`.

### Tests
- `src/tools/tool-creator.test.ts` grows to 16 cases — worker compute, infinite-loop kill, default-deny
  with the dangerous op confirmed not to run, lazy-escalator gating, trusted vs untrusted `forceReprompt`,
  persisted re-validation + untrusted marking, the disable flag, and the escalator cache-bypass. Suite
  236 → 244.

## [0.9.5] - 2026-06-16

Dependency-hardening pass (safe + tested bumps only) plus a tool-generation correctness fix
surfaced while auditing the tool system.

### Fixed
- **Runtime tool generation was broken for any tool that did I/O.** `ToolCreator` validates
  generated code with a syntax check before registering it, but compiled it as a *synchronous*
  function while the runtime executes it inside an `async` IIFE. Every generated tool that used
  `await callTool(...)` or `await fetch(...)` — i.e. essentially all useful tools, including the
  generator prompt's own `file_read` example — was rejected as "await is only valid in async
  functions" and silently discarded. The check now validates with `AsyncFunction` semantics.

### Security / Dependencies
- **Cleared the `ws` DoS advisory (GHSA-96hv-2xvq-fx4p) on the server side.** Added an
  `overrides` pin of `ws` to `^8.21.0` (patched), unifying the socket.io server chain on the
  fixed release. This removes the 3 high-severity server-side findings; the only residual `ws`
  node is the **browser** socket.io-client, where the Node `ws` library is never executed
  (browsers use the native `WebSocket`), so it is not exploitable in the shipped dashboard.
- **Removed the unused `uuid` dependency.** Cascade generates IDs with `node:crypto.randomUUID`
  and never imported the `uuid` package — it was a vestigial direct dependency.
- **Safe in-range refreshes** (semver-compatible, full suite + build verified): `better-sqlite3`
  → 12.11.1, `undici` → 6.27.0, `playwright` → 1.61.0, `@tanstack/react-virtual` → 3.14.3.
- **Deferred (intentionally not forced):** the remaining audit findings all require *breaking*
  major upgrades and are tracked for a dedicated pass — runtime: `@anthropic-ai/sdk`, `node-cron`,
  `node-notifier`, transitive `uuid` (via the two former); dev/build-only and never shipped to
  npm consumers: `vitest`/`vite`/`esbuild`/`tsup`/`vite-node`. Production-only `npm audit` is down
  to 8 (from a chain of ws-driven highs), and none of the residual highs are reachable at runtime.

### Tests
- Added `src/tools/tool-creator.test.ts` (8 cases) — the tool-generation capability previously had
  **no coverage**, which is how the async-syntax-check regression shipped. Covers schema
  normalization, pure-compute generation, `await callTool()` (regression guard), the SSRF guard on
  the sandboxed `fetch`, syntax-error rejection, capability dedup, and dangerous-tool escalation.

## [0.9.4] - 2026-06-16

### Fixed
- **Cancellation is now near-instant.** The run's abort signal is threaded into the provider
  calls themselves (anthropic / openai / azure / gemini / ollama), so Ctrl+C/ESC aborts the
  **in-flight** request instead of only stopping between LLM calls — a real run cancelled in
  **~31 ms** vs. ~38 s before. Provider `AbortError` is converted to a graceful cancel (partial
  output preserved, no error surfaced), and a rapid double-press can no longer be dropped (the
  cancel-armed flag is read from a ref, not stale React state). A `⊘ Cancelling…` indicator shows
  immediately.
- **Cascade Auto no longer overrides an explicitly-configured model.** Auto only routes tiers
  left on `auto`, and its per-task picks are restored after each run — so `/why`, the status bar,
  and the next run reflect your configured models (the missing `restoreTierModels`).
- **Slash commands show immediate feedback.** A command is echoed the moment you press Enter, and
  a `⠋ Running command…` indicator shows while async ones (e.g. `/plan`) work.
- **Slash commands are excluded from up-arrow history** — recalling prompts no longer gets stuck
  on the last `/command` or triggers scroll.

## [0.9.3] - 2026-06-16

### Security
- **Dropped axios entirely.** The pinned axios 1.13.6 carried ~24 HIGH advisories (SSRF,
  prototype-pollution credential theft, proxy-auth leakage). Rather than upgrade it (which
  conflicts with the project's long-standing axios pin), the **4 runtime call sites were
  migrated to native `fetch`** — the Ollama provider (streaming via the async-iterable
  response body), the GitHub/GitLab tool (status-aware error handling preserved), webhook
  notifications, and `cascade doctor` — and **`posthog-node` was bumped to v5**, which no
  longer depends on axios. `axios` is now absent from the dependency tree (`npm ls axios` is
  empty), and the shipped CLI is axios-free.

### Notes
- The remaining `npm audit` findings are pre-existing transitive / dev-only dependencies that
  each need a breaking major bump, so they're deferred (out of scope for the axios pass) to
  avoid a breaking-change cascade pre-1.0: **esbuild** (build/dev-server only — not shipped to
  CLI users), **ws** and **uuid** (transitive via socket.io / node-cron / @google/genai / ink),
  and **@anthropic-ai/sdk** / **diff**.

## [0.9.2] - 2026-06-16

### Added
- **Ctrl+C / ESC now cancel the running task** instead of only quitting. While a task is in
  progress: the first Ctrl+C warns ("press again to cancel the task"), the second **cancels the
  run** and keeps Cascade open; **ESC cancels outright**. When idle, Ctrl+C keeps its old
  double-press **quit** behavior. The run's partial output is preserved (a `⊘ Task cancelled`
  note is shown). Wires the REPL to the existing `AbortSignal` cancellation path
  (`cascade.run({ signal })` → `run:cancelled`).

## [0.9.1] - 2026-06-15

### Added
- **T3→T2 reinforcement request** (`reinforcements.enabled`, off by default) — a worker that
  discovers its subtask should fan out can call a new **`request_workers`** tool to have its
  **manager spawn bounded sibling workers** for the new pieces. No 4th tier: the new workers are
  ordinary siblings under the same T2 (so they honor `t3Execution`), bounded by
  `reinforcements.maxPerSection` (default 4) and **depth-1** (reinforcement workers can't request
  more). This is the lighter replacement for sub-agent spawning — the T1/T2/T3 tiers are already
  an agent hierarchy, so a recursive 4th tier was redundant and risked local-Ollama contention.

### Docs
- Refreshed the landing page (`index.html`) and `README.md`.

## [0.9.0] - 2026-06-15

Resumability, reflection, and smarter local execution.

### Added
- **Run resumability** + **`/continue [tokens]`** — when a task stops at the budget cap, resume
  it with a raised budget instead of redoing it. Files already created persist on disk (via
  snapshots), so only the remaining work runs. `Cascade.resumeRun()` for SDK use.
- **Reflection / self-critique** (`reflection.enabled`, off by default) — after a worker's
  pass/fail self-test, an optional **goal-alignment** critique revises the output once if it
  falls short of the intent (distinct from, and on top of, the self-test).
- **`t3Execution`** (`'auto'` default · `'parallel'` · `'sequential'`) — T3 waves now run
  **sequentially for a local (Ollama) tier** (a single GPU serializes anyway, so parallel just
  thrashed the queue and risked slot-wait timeouts) and **parallel for cloud**. Force either if
  you prefer.

### Notes
- New config: `reflection`, `t3Execution`. Sub-agent spawning was re-scoped to a lighter
  "T3→T2 reinforcement request" for a later release (the T1/T2/T3 tiers are already an agent
  hierarchy, so a 4th tier was redundant and brought local-deadlock risk).

## [0.8.0] - 2026-06-14

Agentic controls — autonomy, smarter re-planning, and new slash commands (sub-agent
spawning follows in v0.9.0).

### Added
- **Autonomous mode** + **`/auto [on|off|status]`** — hands-off runs: the plan gate
  auto-approves and **non-dangerous** tools run without prompts, while **dangerous** tools
  still escalate and budget caps remain the hard stop. Config: `autonomy: 'manual' | 'auto'`.
- **Dynamic re-planning with early-stop** — T1's reviewer loop now **stops early when a
  corrective pass makes no net progress**, returning the best partial result instead of
  burning passes (and tokens) toward the budget cap. Config: `maxReplanPasses` (default 2).
- **`/plan <prompt>`** — preview T1's decomposition **without executing it** (the command
  deferred from v0.7.0).
- **`/replan [guidance]`** — re-run the last task with a corrective/steering framing.

### Notes
- New config: `autonomy`, `maxReplanPasses`. All slash commands registered in `/help`.
- Motivated by a real run that burned ~115 min before the budget cap stopped it; early-stop
  cuts that short when work isn't converging.

## [0.7.0] - 2026-06-14

Plan-review upgrade — the boardroom gate becomes a real review loop (the agentic
features — dynamic re-planning, autonomous mode, sub-agent spawning — follow in v0.8.0).

### Added
- **Iterative plan revision** — a steering note now re-plans **and re-asks**, so the
  board can refine T1's plan across multiple rounds (capped by `planReview.maxRevisionRounds`,
  default 5) instead of a single take-it-or-leave-it pass.
- **Automated plan reviewer** — with `planReview.autoReviewer`, a reviewer model critiques
  the plan (risks, gaps, over-/under-decomposition) and the critique is shown in the approval
  dialog before you decide.
- **Editable plan** — drop sections inline in the approval dialog (↑/↓ to move, `x` to drop,
  `m` to add a steering note); the edited plan runs directly without a re-decompose.
- **Wider gate** — `planApproval` gains `'complex'` and `'all'` (`'always'` kept as an alias);
  `'all'` also gates **Moderate** runs, pausing to review the worker decomposition before any
  worker spawns. (`planReview.editable` toggles inline editing.)

### Notes
- `planApproval` accepts `'never' | 'complex' | 'all' | 'always'`; new `planReview` config block.
- An on-demand `/plan` preview command is planned for a follow-up.

## [0.6.0] - 2026-06-14

### Added
- **Live benchmark-aware Cascade Auto** — when a tier is set to Auto, each task is
  routed to the model that is the best *value* (quality × cost-efficiency) for its
  type, using **current** public data. Quality scores come from a hybrid source
  (live GitHub-raw snapshot → on-disk cache → bundled table); per-token prices come
  live from OpenRouter (free, no key). All fetching is background and time-boxed —
  fully offline-safe.
- **Live model discovery** — each configured provider's live model list is queried
  on startup so newly released models are usable and stale catalog ids are caught.
- **`autoBias` config** (`balanced` default · `quality` · `cost`) to tune the
  cost/quality trade-off, plus a `benchmarks` config block (live toggle, refresh
  interval, custom source URL, pricing toggle).
- **Routing transparency** — `cascade models` shows each tier's benchmark score and
  the data source (live/cached/bundled) + pricing origin; `/why` reports the score,
  price, and data source behind each Cascade Auto pick.
- **Scheduled benchmark refresh** — a weekly workflow regenerates the bundled
  snapshot and opens a data-only PR (no version bump, so it never triggers a release).

### Fixed
- **Gemini `404 … is not found` on Auto** — the catalog mapped `gemini-2.5-flash`/
  `gemini-2.5-pro` to retired `-preview-*` ids; updated to the GA ids. The router now
  also **self-heals**: a "model not found" error drops the dead model and fails over
  to the next candidate instead of surfacing the raw error.
- **Pasting an API key inserted it twice with `[200~` markers** — Ink 6's native
  bracketed-paste handling raced our raw-stdin handler. Paste is now owned by a single
  handler, and bare (ESC-less) `[200~`/`[201~` markers are stripped as a safety net.
- **Runs could freeze with no output** — a stalled cloud stream (TCP open, no terminal
  chunk) or an unanswered tool-approval prompt awaited forever. Cloud LLM calls are now
  time-boxed (`cloudInferenceTimeoutMs`, default 2 min) and approval waits deny on timeout
  (`approvalTimeoutMs`, default 10 min), so one stuck call can no longer hang the whole run.

## [0.5.7] - 2026-06-13

The first tagged release since v0.5.5 — it rolls up the v0.5.6/v0.5.7 work plus
two feature/fix tracks that landed on top of it.

### Added
- **Delegation savings counter** — live `saved $X (Y%) vs. all-T1` in the StatusBar
  and `/cost`, plus a per-run receipt.
- **Agent comms feed (`/comms`)** — live ticker of PeerBus traffic (peer messages,
  broadcasts, file locks, barrier syncs).
- **`/why`** — per-run decision trail: complexity verdict + reason, models per tier,
  provider failovers, and permission escalations.
- **Boardroom plan gate** (`planApproval: "always"`) — approve the org chart before
  any T2 spawns (opt-in; default unchanged).
- **`--alt-screen`** — opt-in vim-style alternate screen with in-app PgUp/PgDn history.
- **`/copy [n]`** — copy a response via native clipboard tools with an OSC 52 fallback.
- **`cascade link`** — reuse credentials from Claude Code / Codex / Gemini CLI /
  Copilot (API keys adopt directly; subscription OAuth tokens only with `--accept-risk`).
- **Benchmark-aware model routing** — selecting "Auto" now enables Cascade Auto and a
  curated public-benchmark table routes each subtask to the model strongest at its
  type (per-subtask, cross-provider; local-only tiers pick the best local model).
- **Per-task budget ceiling** (`budget.maxTokensPerRun`, default 200k) stops runaway
  spend with a graceful partial result.
- **Runtime tool persistence & sharing** — created tools are saved to
  `.cascade/dynamic-tools.json` (reloaded next run), deduped by capability, and
  broadcast over the peer bus.

### Changed
- **Ink 5 → 6.8, React 18 → 19** (both workspaces); Node engines floor raised to **20**.
- **Flicker-free rendering** — `computeLiveAreaBudget()` shrinks panels before Ink
  redraws the whole screen; height-capped panels; terminal resize handling.
- Installs are now deterministic — `package-lock.json` and `web/package-lock.json`
  are committed (fixes the `ERESOLVE` seen when upgrading an existing checkout).
- Read-only inquiries ("read/explain/analyze this file") classify as **Simple**
  (single agent) instead of fanning out into the full hierarchy; the classifier
  error-path defaults to Moderate, not Complex.
- The text-tool fallback for non-native models carries full schema (enums, required)
  and parses tool calls far more tolerantly; tool-call arguments are validated first.

### Fixed
- **Security hardening** — dashboard network exposure, `web_fetch` SSRF, approval
  gaps, and code-interpreter injection; plus 10 issues from the ORACLE audit.
- **Slash-command popup** no longer corrupts while scrolling (constant row count,
  full-width rows).
- A trivial "read the README" task could fan out and **hang ~5 min / burn 655K
  tokens** — fixed via the classification change, the per-task cap, and gating
  file-lock coordination to write tasks with a timeout.
- **Tool creation** surfaces failures instead of swallowing them and wraps generated
  schemas into valid JSON Schema so created tools work across providers.
- Startup now warns on a stale build (compiled bundle version ≠ source), and
  `bin/cascade.js` prints a friendly "run `npm install && npm run build`" on a
  missing `dist/`.

## [0.5.6] - 2026-05-24

### Changed
- TUI visual redesign.

### Fixed
- Azure setup-wizard flow.
- StatusBar background-strip rendering.

## [0.5.5] - 2026-05-23

### Fixed
- Init wizard tier-model picker scrolls (`limit={8}`) instead of overflowing.
- Chat scrolling restored — stopped enabling mouse-reporting on mount (a v0.5.4
  regression) so the terminal's native scrollback works again.
- Slash-command suggestion panel — `wrap="truncate"` on descriptions + one extra
  row of fixed height so long entries don't squish onto one line.

## [0.5.4] - 2026-05-23

### Added
- `--alt-screen` precursor work: `<Static>`-based conversation rendering so completed
  messages go to native scrollback and only the live area re-renders.
- Auto-clear of the agent tree 8 s after a task completes.

### Changed
- `tier:status` throttled to 100 ms; `React.memo` on `AgentTree` / `StatusBar` / `HintBar`.

### Fixed
- Maximized-terminal flicker on cmd / PowerShell.
- Orchestrator resilience: new `CriticalToolError` (stops the agent loop on
  rate-limit/auth errors instead of retrying 15×) and `WorkerStallError` (carries
  partial output); T1 now surfaces the real root cause when all sections fail.

## [0.5.3] - 2026-05-23

### Added
- Headless `cascade run` / `-p` — bypasses the Ink REPL in non-TTY contexts
  (CI, pipes, scripts); progress to stderr, answer to stdout.

### Fixed
- `cascade models` column layout; `/clear` also resets cost maps; richer `/config`
  output with an undefined-`dashboard` guard.

## [0.5.2] - 2026-05-22

### Added
- Redesigned first-run setup wizard (welcome header, phased step tabs, field boxes).
- New tools — `glob`, `grep`, `web-fetch` — plus a model-performance tracker.

### Fixed
- Removed an accidental `cascade-ai` self-dependency; corrected `/tree` and
  `/sessions` descriptions; fixed stale T2/T3 test mocks.

---

Older releases (v0.1.1 – v0.4.0): see the
[GitHub Releases](https://github.com/Varun-SV/Cascade-AI/releases) page.

[0.5.7]: https://github.com/Varun-SV/Cascade-AI/releases/tag/v0.5.7
[0.5.6]: https://github.com/Varun-SV/Cascade-AI/releases/tag/v0.5.6
[0.5.5]: https://github.com/Varun-SV/Cascade-AI/releases/tag/v0.5.5
[0.5.4]: https://github.com/Varun-SV/Cascade-AI/releases/tag/v0.5.4
[0.5.3]: https://github.com/Varun-SV/Cascade-AI/releases/tag/v0.5.3
[0.5.2]: https://github.com/Varun-SV/Cascade-AI/releases/tag/v0.5.2
