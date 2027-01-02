# ◈ Cascade AI

> **One prompt becomes an organization of AI agents that plan, delegate and work in parallel,** with a model chosen for each step. Every run shows what it cost, tier by tier.

[![npm](https://img.shields.io/badge/npm-cascade--ai-aaff00.svg?logo=npm&logoColor=white)](https://www.npmjs.com/package/cascade-ai)
[![DOI](https://zenodo.org/badge/1199633168.svg)](https://doi.org/10.5281/zenodo.23427428)
[![license](https://img.shields.io/badge/license-MIT-aaff00.svg)](LICENSE)
[![node](https://img.shields.io/badge/node-%E2%89%A522.22.2-5AB4E8.svg)](#install-and-quick-start)
[![providers](https://img.shields.io/badge/providers-6-a78bff.svg)](#providers-and-your-own-keys)
[![PRs welcome](https://img.shields.io/badge/PRs-welcome-f5a623.svg)](CONTRIBUTING.md)

> [!NOTE]
> **Status: 1.0.** Cascade is a hobby open-source project, now stable for everyday use. What it does, measured against the same model working alone, is in [How Cascade compares with a model on its own](#how-cascade-compares-with-a-model-on-its-own), including where it is slower or costs more.

<p align="center">
  <img src="assets/readme/cascade-reel.webp" width="100%" alt="Cascade AI in 36 seconds: one prompt becomes an organization of AI agents. T1 plans, T2 managers delegate, T3 workers execute in parallel, with web, browser, media, document and code tools, from the CLI, desktop app, cloud, self-host or API.">
</p>

Cascade runs your request through a three-tier team of agents: **T1 plans, T2 manages, T3 does the work**. It sizes the team to the task, picks a model for each agent, runs tools (shell, files, git, web, browser, documents, images), checks the results and hands you one finished answer. Think Claude Code or Gemini CLI, but built around **orchestration**: you can see the team work, steer it, and see what each step cost.

```bash
npm install -g cascade-ai
cascade "Refactor the auth module to use JWT, add tests, and open a PR"
```

**A computer for any model, with nothing to install.** In the web app a run can work in a real Linux machine **inside your browser tab**: bash, Python 3, files. There is no VM to install, none rented on someone's cloud, and no Docker. It works with any model you bring, including ones with no tool support of their own. [How it works, and what stays private](#a-computer-for-any-model-in-your-browser-tab)

**Links:** [cascadeai.in](https://cascadeai.in) (web app) · [Docs](https://cascadeai.in/docs) · [Download the desktop app](https://cascadeai.in/download) · [npm](https://www.npmjs.com/package/cascade-ai) · [Changelog](CHANGELOG.md) · [Contributing](CONTRIBUTING.md)

### What's new in 1.4

- **Runs put their own work right.** When an answer doesn't pass its check, the instructions are rewritten and the same worker goes on with a stronger model. You are asked only for what nobody else has.
- **On the web:** scheduled tasks that run with your computer off, chats shared by link, projects with their own instructions, and notifications when a run is done.
- **Speak and listen.** Dictation on your own device (web, desktop and terminal), and answers read aloud (web and desktop).
- **Hooks:** your own commands around tools and tasks, in the CLI, the desktop app and the SDK.
- **A cloned project can't act for you.** What its old `.cascade/` folder brings can't start programs, skip questions or choose where your keys go without your yes.

### What's new in 1.0

- **Thorough runs check their own work.** Before building, the planner writes down the rules a careful engineer would follow but the request never states. It starts from built-in checklists for money, approvals, accounts, dates, input, stored data and web APIs. It also writes acceptance tests that a last step runs, fixing the code until they pass.
- **Better plans for less.** A cheaper model drafts a Thorough plan and the strongest one reviews it. Every manager and worker sees your whole request, so details stated once are not lost between them.
- **Depth: Quick, Standard, Thorough or Auto**, in place of picking a tier.
- **Images reach the work.** Pasted images and image links go to the workers, which can look closer at any part with `view_image`: zoom, a labelled grid and contrast enhancement.
- **Fewer tokens per turn.** Each worker gets only the tools its subtask needs, and OpenAI's prompt cache is used per worker.
- **Security.** No high or critical advisories left in production dependencies: simple-git 4, sharp 0.35, zod 4, the OpenAI SDK 6, and a built-in spreadsheet writer in place of SheetJS.

### Earlier in 0.99

- **Workspaces.** A Cascade Cloud run can now work in a **folder on your own computer**, through the desktop app. Its models stay on the server; its shell, file and git calls run on your machine, after you say yes there. The folder's path never leaves your computer. [Details](#workspaces-a-cloud-run-in-your-own-folder)
- **Choose where a chat works** from the message box in the web app, and see "Files changed in your workspace" with diffs.
- **Thinking levels.** Pick Auto, Off, Low, Medium or High per run in the web and desktop apps (`thinking` in config for the CLI and SDK).
- **Shared run memory.** Workers on one run share a board of facts about your machine and reuse each other's read-only command results, and a worker is told when a file it read has changed.
- **Real pictures in reports.** `find_image` and `annotate_image` are free and used before generated images.
- **Auto mode that asks only about what can't be undone**, and a checkpoint for every run so `/undo` can take it back.
- **Memories and skills built from your chats**, a **live model leaderboard**, **free web search with no key**, **your own Chrome as the agent's browser**, an **OpenAI-compatible `/v1` API**, and **one-command self-hosting**.

[CHANGELOG.md](CHANGELOG.md) has every release.

---

## Table of contents

- [Surfaces: where you can use it](#surfaces-where-you-can-use-it)
- [How it works](#how-it-works)
- [How Cascade compares with a model on its own](#how-cascade-compares-with-a-model-on-its-own)
- [Install and quick start](#install-and-quick-start)
- [Features in depth](#features-in-depth)
  - [Providers and your own keys](#providers-and-your-own-keys)
  - [Local models](#local-models-ollama-and-openai-compatible-endpoints)
  - [Web search](#web-search)
  - [Dictation](#dictation)
  - [Projects, sharing, scheduled tasks and notifications](#projects-sharing-scheduled-tasks-and-notifications)
  - [Attachments](#attachments)
  - [File generation](#file-generation)
  - [Images](#images)
  - [Memories](#memories)
  - [Skills](#skills)
  - [Connectors and MCP](#connectors-and-mcp)
  - [Spend tracking and budgets](#spend-tracking-and-budgets)
  - [Conversation branches](#conversation-branches)
  - [The live model leaderboard](#the-live-model-leaderboard)
  - [A computer for any model, in your browser tab](#a-computer-for-any-model-in-your-browser-tab)
  - [Workspaces](#workspaces-a-cloud-run-in-your-own-folder)
  - [Browser relay](#browser-relay-your-own-chrome)
  - [Checkpoints, `/undo` and `/checkpoints`](#checkpoints-undo-and-checkpoints)
  - [Auto mode and approvals](#auto-mode-and-approvals)
  - [Privacy paths and the process jail](#privacy-paths-and-the-process-jail)
  - [The desktop app](#the-desktop-app)
  - [Tools reference](#tools-reference)
- [OpenAI-compatible API](#openai-compatible-api)
- [CLI quick reference](#cli-quick-reference)
- [Configuration](#configuration)
- [SDK](#sdk)
- [Self-hosting](#self-hosting)
- [Privacy and security](#privacy-and-security)
- [Development](#development)
- [License](#license)

---

## Surfaces: where you can use it

All surfaces share one Cascade account. Settings can follow you between them through opt-in, end-to-end-encrypted sync (see [Providers](#providers-and-your-own-keys)).

| Surface | What it is | Get it | Docs |
|---|---|---|---|
| **Web app** | Hosted chat at [cascadeai.in](https://cascadeai.in): bring your own keys, files, memories, skills, connectors, spend report, your own Chrome as a browser, workspaces. | Sign in with GitHub or Google | [docs](https://cascadeai.in/docs) |
| **Desktop app** | Chats by project with the **agents at work beside them**, a code editor with terminal, an in-app browser, and the bridge that lets cloud runs use your folders and browser. | [cascadeai.in/download](https://cascadeai.in/download) | [docs](https://cascadeai.in/docs) |
| **VS Code extension** (preview) | Ask about the open project in the sidebar: the agents search and read it, and you see them at work. On cascadeai.in, or on your computer with your ChatGPT plan. | [Marketplace](https://marketplace.visualstudio.com/items?itemName=varunsv.cascade-ai-vscode), or the `.vsix` of a [release](https://github.com/Varun-SV/Cascade-AI/releases) from 1.7.2 on | [readme](vscode/README.md) |
| **CLI** | Interactive REPL and one-shot runs in your terminal. | `npm install -g cascade-ai` | [docs](https://cascadeai.in/docs/cli) |
| **SDK** | `runCascade()`, `createCascade()`, `streamCascade()` from Node. | `import … from 'cascade-ai'` | [SDK](#sdk) |
| **OpenAI-compatible API** | `POST /v1/chat/completions` and `GET /v1/models` so any OpenAI SDK can call Cascade. | Your Cascade server | [below](#openai-compatible-api) |
| **Self-host** | The web app and API on your own machine or server. | `docker compose up` | [Self-hosting](#self-hosting) |

Which one should I use? The **web app** is the quickest start. The **desktop app** adds your own files and tools on your own machine. The **CLI** is for terminal work and scripts. **Self-host** if you want to run the server yourself.

---

## How it works

Every prompt is graded for complexity first (cheap rules first, then a classifier). Only the tiers the work needs are started.

```mermaid
flowchart TD
    U([Your prompt]) --> C{Complexity?}
    C -->|Simple| W0[One T3 worker answers]
    C -->|Moderate| M0[One T2 manager] --> W1[T3 workers]
    C -->|Complex or highly complex| T1
    subgraph T1["T1 Administrator"]
      direction TB
      A1[Analyzes the task] --> A2[Picks models for the tiers] --> A3[Splits it into sections]
    end
    A3 --> M1[T2 Manager: section 1]
    A3 --> M2[T2 Manager: section 2]
    A3 --> M3[T2 Manager: section 3]
    M1 --> X1[T3 workers run tools]
    M2 --> X2[T3 workers run tools]
    M3 --> X3[T3 workers run tools]
    X1 --> R[T1 compiles one answer]
    X2 --> R
    X3 --> R
    R --> U2([Result and cost])
```

| Complexity | Tiers in play | Shape |
|---|---|---|
| Simple | T3 | One worker answers directly. Small talk gets a direct answer with no worker at all. |
| Moderate | T2 → T3 | One manager and its workers, no planner. |
| Complex | T1 → T2 → T3 | T1 plans 3–5 sections, one T2 manager each. |
| Highly complex | T1 → T2 → T3 | 5 or more sections. |

- **T1 Administrator** plans, chooses models and writes the final answer. It uses a frontier-class model.
- **A second look.** When a run has made a program or data that can be tried, another worker goes over it before you get it. It has not seen what the makers say about their work. First it writes down every rule the work has to keep, also those your request leaves unsaid because anyone in that field takes them for granted. Then it tries each one on the real thing, puts right what does not hold, and tells you under the answer what that was. Not at the **Quick** depth, and for a few lines only in a Thorough run, where it also takes the place of the final review by reading. Off with `secondLook: false`.
- **Check by running, where there is no second look.** With that switched off, T1 writes acceptance tests from your request and the plan before anyone starts (`.cascade/acceptance/`). Workers make their part pass them, a last step runs them and fixes the code until they pass, and the final review reads the test output. Off with `acceptanceChecks: false`.
- **Unstated requirements.** Before planning, T1 lists up to 10 rules a careful engineer would follow though the request doesn't state them (input to refuse, who may do what, exact money, data that must not be lost). The plan is made from them, every manager and worker sees them with your request, and the final review checks the work against them. One extra planner call; skipped when it would take more than a tenth of a capped run's work budget. Turn off with `impliedRequirements: false`.
- **Every manager and worker sees your request** next to its own slice of the plan, so a detail the plan left out (a status code, a field's exact name) still reaches the worker writing that code.
- **T2 Manager** owns one section, breaks it into subtasks, spawns workers and checks their work. It uses a mid-size model.
- **T3 Worker** runs the tools and tests its own output. It uses small, fast (often local) models. A worker can ask its manager for bounded sibling workers when work fans out. Each worker is offered only the tools its subtask needs (file, search, shell, code and git always; image, video, document, audio, web and GitHub tools when the subtask calls for them), since every tool definition is resent on every call. `tools.fitToSubtask: false` offers every tool.
- **Permission escalation.** A worker that needs more than it has asks up the chain: T3 → T2 → T1 → you.

### Routing: choosing a model for each step

Set a tier to **Auto** (the default) and Cascade picks within that tier's class of model for each task. It combines live public benchmark scores for the task type with live pricing, then learns from how each model actually did. `autoBias` (`balanced`, `quality` or `cost`) sets the trade-off. Newly released models compete as soon as a provider lists them. You can pin any tier to a model instead. If a model fails, **failover** treats a rate limit, an exhausted quota, a model your key can't use and a dead account differently.

`cascade stats` shows what the router has learned, and `/rate good|bad` teaches it.

### "Why?" and cost

Every run can explain itself: the complexity verdict and the classifier's reasoning, which model served each tier, any failovers and escalations. Use `/why` in the CLI, the **Why** panel in the desktop app, or **Why** from the web app's top bar.

Every run also shows its cost per tier, next to a comparison: the same token counts priced at the T1 model's rate. That comparison is an estimate, not a measured saving, because a run done entirely on T1 would not use the same tokens. Where a model has no published price, Cascade says "cost not tracked" instead of showing $0, and shows no comparison.

### Thinking levels

Choose how much each model thinks: **Auto**, **Off**, **Low**, **Medium** or **High**. Each provider gets the setting in the form its models take (Claude adaptive thinking and effort, OpenAI reasoning effort, Gemini thinking level or budget). Azure deployments, Ollama and OpenAI-compatible endpoints are never sent it. Where a model can't turn thinking off, "Off" means the least it does. Set it in the composer in the web and desktop apps, or with `thinking` in config.

### Shared run memory and the board

Workers on one run share a board so they don't each pay to find out the same thing:

- **Facts about your machine** learned from commands that ran and failed (not a git repository here, a command that isn't installed) are passed to every worker before its next model call, and kept in the project's knowledge so the next run starts out knowing them. A fact that stops being true is taken back out.
- **A read-only command run again** in the same folder reuses the earlier answer (for a minute at most, or until something changes). Commands whose answer moves by itself (`date`, `ps`) and all `git` commands are never reused.
- **A worker is told when a file it read has changed** (by another worker, a command or you), and reads it again instead of trusting an old copy. Only paths are shared, never contents.
- Only short facts in Cascade's own words are kept, never what a tool printed, and subtasks under `privacy.paths` local-only rules neither add to the board nor read from it. Turn fact keeping off with `knowledge.factsExtraction`.

### Other ways to steer a run

- **Boardroom plan review** (`planApproval: "always"`): Complex runs pause so you can approve or edit T1's sections, worker counts and estimated cost before anything spawns.
- **Ask for progress.** Type “What’s happening right now?” or “What are the managers and workers doing?” in web chat, the desktop app or the terminal. Cascade answers from the latest activity reports. These questions take no model call, leave the work alone and stay out of the queue.
- **Change the work or queue another task.** A small model sorts other messages, including less familiar ways of asking for progress. A change goes to the managers whose part it touches, who adjust their workers, and to T1, so the final check counts it as part of the request. A new task waits and is sent by itself afterwards. In the terminal, use `/steer` for a change and `/next` for a new task.
- **Resume** (`/continue`): pick a run back up after a token budget stop, a crash or Ctrl-C. Finished sections are restored and only the rest is re-planned.
- **Work that falls short is put right by the run itself.** When an answer doesn't pass its check, the worker is told what was found; if that isn't enough, its manager rewrites the instructions and it goes on with a stronger model, twice at most. If it still falls short, the work is kept and the answer says what is missing.
- **Paused sections** are the exception: a run stops for you only when it needs something nobody else has, such as a file or a choice that is yours, or when it has nothing at all to show. One card, with the question: answer it, Retry or Skip. With no answer in five minutes the run carries on with what it has.
- **Asks instead of guessing** (web and self-hosted web): when a request is genuinely ambiguous, Cascade asks one structured question.
- **Verification**: acceptance criteria that can be checked mechanically ("file exists", "contains X") are settled by looking, before a model is asked to grade them.
- **Cancellation**: stop any run mid-flight; every tier halts at the next safe checkpoint and the partial output is kept.

---

## How Cascade compares with a model on its own

A team of agents takes longer and costs more than one model. It is only worth it if the work comes out better. So we gave seven everyday jobs to Cascade and to the same model on its own, three times each, and checked every result against a list neither had seen.

| | Cascade | Model alone |
|---|---|---|
| **Runs with nothing missed** | 16 of 21 | 14 of 21 |
| Checks missed, of 537 | 6 | 9 |
| Cost of a run, on average | $0.58 | $0.10 |
| Time of a run, on average | 6 min | 1.5 min |

Checks missed in each of the three runs, where 0 is a run with nothing missed:

| Job | Checks | Cascade | Model alone |
|---|---|---|---|
| School library: loans, renewals and a waiting list | 27 | 0, 0, 0 | 0, 0, 1 |
| Theatre: selling 120 numbered seats, online and at the box office | 28 | 1, 0, 0 | 1, 1, 1 |
| Housing co-op: written votes | 27 | 0, 0, 0 | 0, 0, 0 |
| Roofing company: working hours and wages | 27 | 0, 0, 0 | 1, 2, 2 |
| Museum: short links for posters, as a web service | 23 | 0, 0, 0 | 0, 0, 0 |
| Sports club: who has paid the yearly fee, from a member list and a bank statement | 25 | 0, 0, 1 | 0, 0, 0 |
| School class: a three-day trip with budget, rooms, programme and a letter to the parents | 22 | 2, 1, 1 | 0, 0, 0 |

**How it was measured**

- GPT-6.2 Sol on both sides, on 25 and 26 December 2026. Cascade ran at commit `19f69415` and **Auto** depth, with that model for every agent. The model alone had three tools (shell, read a file, write a file) in a plain loop, and was told to check its work.
- Everything is in [`benchmarks/2026-12`](benchmarks/2026-12/README.md): the jobs, the checks, how both sides were run, and a record of each run.
- We wrote the jobs ourselves, in the words of the people who would ask for them. Neither side saw the checks: a program that uses the result, and looks for what was asked and for what any careful person would think of, such as no wages for hours that lie in the future.
- Cascade was tuned on other jobs, never on these. We had seen what the model alone missed in them before we were done.
- Three checks turned out to be unfair and were corrected before Cascade had run any of these jobs. Three runs of the model alone were replaced, as we had not told it which folder its files belong in.
- Five more checks turned out to be unfair when all runs were done and we read every miss ourselves: they went by wording. Most of that had counted against the model alone, which had 8 runs with nothing missed before and has 14 now. Cascade had 16 and still has. [What was corrected](benchmarks/2026-12/README.md#what-was-corrected) has each of them.
- Costs are at the model's list price.

**What this shows**

- **The two are close.** Cascade missed a little less in these jobs. That is too little, and too few jobs, to say that it is better in general.
- **Cascade was ahead where rules go without saying:** the roofer who is at work twice at the same time, hours that lie in the future, a show in the past. In the theatre and the roofing company it missed nothing in 5 of 6 runs, the model alone in none.
- **The model alone was ahead with documents.** All three of its letters about the class trip tell the parents what the price covers. None of Cascade's do.
- **It takes about four times as long and costs five to six times as much** on jobs like these. For a quick answer, choose **Quick** depth.
- **Job by job,** Cascade had more runs with nothing missed in three of the seven, as many in two, and fewer in two. These are repeats of only seven jobs, chosen by us, on one model.

### One bug, described exactly

[SWE-bench Verified](https://www.swebench.com) gives a model one known bug in an open-source project, and hidden tests decide. We took 45 of its tasks at random, once each, with the same model and the same Cascade. Three were left out before either side ran, as the official solution doesn't pass on our machine.

| 42 tasks | Cascade | Model alone |
|---|---|---|
| **Bugs fixed** | 34 | **36** |
| Cost of a task, on average | $0.13 | $0.04 |
| Time of a task, on average | 1.3 min | 0.6 min |

Cascade fixed no bug that the model alone didn't, and failed on two that it did. Where the request says exactly what is wrong and tests decide, a strong model alone is the better choice. **Quick** depth comes closest to it: one agent, and no second look.

Every result and both sides' fixes are in [`benchmarks/2026-12/swe-bench`](benchmarks/2026-12/swe-bench). Measurements from earlier versions are in [docs/benchmarks.md](docs/benchmarks.md).

## Install and quick start

```bash
npm install -g cascade-ai       # needs Node.js 22.22.2 or newer
cd my-project
cascade init                    # creates CASCADE.md and config
export ANTHROPIC_API_KEY=sk-ant-...   # or OPENAI_API_KEY, GOOGLE_API_KEY, or use Ollama
cascade doctor                  # checks keys, Ollama and config
cascade                         # interactive REPL
cascade run "explain the auth module in this repo"   # one-shot
```

Already use Claude Code, Codex, Gemini CLI or Copilot CLI? `cascade link` shows which credentials Cascade can reuse (see [Configuration](#configuration)).

Prefer no install? Open [cascadeai.in](https://cascadeai.in), or [download the desktop app](https://cascadeai.in/download).

---

## Features in depth

### Providers and your own keys

Cascade is **bring your own keys**: it never resells model access.

| Provider | Notes |
|---|---|
| Anthropic (Claude) | Also gateways reached through `ANTHROPIC_BASE_URL` |
| OpenAI (GPT) | |
| Google Gemini | |
| Azure OpenAI | Any number of deployments, across resources |
| **Hugging Face** | [Sign in from Connections](docs/connections.md) to use live inference models with tools. Usage may be billed to your account. |
| **OpenRouter** | Many makers' models behind one account, some of them **free: 50 requests a day, no card**. No key to copy: **Sign in with OpenRouter** on the web and in the desktop app, or `cascade openrouter signin`. |
| OpenAI-compatible endpoints | Groq, DeepSeek, xAI, Mistral, Together, Fireworks, llama.cpp, vLLM, LM Studio and more |
| Ollama | Local models |
| **ChatGPT plan** (CLI, desktop and VS Code, not the web app) | Your paid ChatGPT plan through OpenAI's Sign in with ChatGPT: no API key, and calls show as $0 (tokens are still counted). `cascade chatgpt signin`, or **Continue with ChatGPT** in Settings. |
| **GitHub Copilot** | The models of your own Copilot plan, no API key. Calls show as $0 and count against your plan. `cascade copilot signin`, or **Continue with GitHub Copilot** in the settings of the desktop app and under API keys on the web. |

Models are discovered from each provider, so new releases compete in routing without a Cascade update.

**CLI provider setup** is available in `/settings` → **Models & keys**. Enter keys in the masked fields so they stay out of your chat history.

- `/settings azure` opens **Azure OpenAI**. Enter the resource URL, deployment name, optional API version and API key. Repeat for another deployment.
- `/settings openai-compatible` opens **OpenAI-compatible**. Enter the base URL including the API path, such as `http://localhost:8080/v1`. A local service can use a blank key. To update an existing key, enter the same address and the new key. The panel supports one compatible address and keeps its key tied to that address.

**Your OpenRouter account (everywhere).** You allow Cascade there, and it gets a key of its own: your browser fetches it on the web, your computer in the terminal and the desktop app. While you have never bought credits, Cascade uses free models only and nothing is ever billed. With credits it prefers the same models as with the makers' own keys. What you ask goes to OpenRouter and on to whoever runs the model; those who run free models may keep it and train on it, as far as [your privacy settings there](https://openrouter.ai/settings/privacy) let them.

**Your ChatGPT plan (CLI, desktop, and VS Code [on this computer](vscode/README.md#run-on-this-computer)).** With a paid ChatGPT plan you can run eligible requests on it instead of an API key. `cascade chatgpt signin` opens your browser (OpenAI's own sign-in; Cascade registers its own client and never reads another tool's login). Before it does, Cascade says what the sign-in gives it and where that stays ([privacy notice](PRIVACY.md)). `cascade chatgpt status` shows the account and when its token expires, `accounts` switches between several, and `signout` revokes the session. On a machine with no browser, sign in on that machine: connect with `ssh -L 1455:127.0.0.1:1455 <host>`, run `cascade chatgpt signin` there and open the printed link in your own browser. A sign-in is never copied between machines. The models are the ones your account offers. Plus has a five-hour limit shared with every app you use your plan in; when you reach a limit Cascade tells you and links to *Manage usage* (chatgpt.com/settings/usage), and never switches to another billing path by itself. **Not available in the web app**: OpenAI's Sign in with ChatGPT terms require the tokens to stay on the user's own machine and the requests to come from a runtime only that user controls, which a hosted server is not. Cascade never makes background requests on your plan. Tokens live in `~/.cascade-ai/chatgpt-accounts.json` (mode 0600), not in the keys file and not in sync.

**Your GitHub Copilot plan (everywhere).** In the terminal and the desktop app you type a code in at github.com; on the web you go through GitHub's own page. Cascade uses GitHub's official kit ([`@microsoft/copilot-sdk`](https://www.npmjs.com/package/@microsoft/copilot-sdk), about 110 MB), which it fetches once when you connect, in a fixed version whose checksums it knows. The kit is only the way to the model: planning, workers, tools and permission questions stay Cascade's. Pick a `copilot:<model>` for a tier, or leave the tiers on Auto. On Copilot Free and Student, GitHub offers only its own choice of model, which Cascade then uses; these plans include few chats a month, and a run with several agents takes many.

- **What you ask goes to GitHub and counts against your plan.** On a plan of your own (not one from a company), [GitHub may use it to train its models](https://docs.github.com/en/site-policy/github-terms/github-terms-of-service#j-ai-features-training-and-your-data) unless you [switch that off](https://github.com/settings/copilot).
- **When the plan is used up, Cascade says so** and never goes on with a provider that costs you money. If your Copilot settings allow extra usage, GitHub bills you for that itself: `cascade copilot status` shows what is left.
- **The sign-in** stays in `~/.cascade-ai/copilot-account.json` (mode 0600) on your computer. On the web the server keeps it, encrypted and tied to your account, for the runs you start yourself: not for scheduled tasks or connected apps. `cascade copilot signout`, or **Disconnect**, removes it.

**Where keys live**

- **Web app:** keys are kept in your browser (the Key Vault) and travel with each run request.
- **CLI and desktop:** keys are stored once per machine in `~/.cascade-ai/credentials.json` (readable only by you) and shared by every project.
- **Self-host:** the operator's `.env` keys serve the OpenAI-compatible API on a single-account instance.

**Encrypted key sync.** Provider keys, web-search keys, MCP servers and preferences can follow you between web, desktop and CLI. You **push and pull by hand** with a passphrase (`cascade sync push|pull`, `/sync` in the REPL, Account sync in the web and desktop apps). The bundle is encrypted on your device (AES-256-GCM, PBKDF2-derived key). The server stores one opaque envelope and cannot read it. The web app carries provider keys and web-search settings only. Details: [docs/key-sync.md](docs/key-sync.md).

### Local models (Ollama and OpenAI-compatible endpoints)

Step-by-step setup for Ollama, LM Studio, llama.cpp and vLLM is in the docs: [Local models](https://cascadeai.in/docs/local-models).

```bash
ollama pull llama3.2:3b         # a good T3 worker
cascade doctor                  # Cascade finds Ollama at localhost:11434
```

- Local models are used when they are all you have, when you pin them, or when a `privacy.paths` rule keeps a folder local-only.
- For an OpenAI-compatible endpoint set `local: true` for your own hardware (calls cost $0) or `local: false` for a hosted one (priced from Cascade's pricing data; a model it can't price shows "cost not tracked"). Unset, Ollama and localhost or LAN endpoints count as local.
- **Text-tool fallback.** A model with no native tool calling, or one whose chat template can't render tools, switches to a text tool format that Cascade parses itself. The switch is remembered for Ollama and OpenAI-compatible servers.
- **Azure:** set `region` in the provider config to select the right price sheet.

```jsonc
{ "providers": [{ "type": "openai-compatible", "baseUrl": "https://api.groq.com/openai/v1",
                  "apiKey": "...", "model": "llama-3.1-70b-versatile", "local": false }] }
```

### Web search

`web_search` and an SSRF-guarded `web_fetch` are built in. With **no key at all**, **Open Web** searches several free sources at once and merges the results, and it recognises bot checks and empty pages rather than reporting "nothing found". For better results add a backend: **SearXNG** (`SEARXNG_URL`), **Brave** (`BRAVE_SEARCH_API_KEY`) or **Tavily** (`TAVILY_API_KEY`); in the web and desktop apps add them in Settings. `web_search` with `read: true` searches and reads in one call, and `web_fetch` returns a page's main content the way a reader would. Turn it on per chat from the composer's Web toggle.

### Dictation

Press the microphone in the message box (web and desktop), or Ctrl+T in the terminal, and speak instead of typing: the words appear as you say them (a phrase at a time on a computer without WebGPU). Your voice is turned into text on your own device by Parakeet Ultra, on the GPU where there is one, and is never uploaded. The model (about 500 MB) is downloaded once, after asking. It understands English and 24 other European languages. A server you host needs `https://` or `localhost`, because browsers allow no microphone otherwise. On macOS and Linux the terminal records through SoX, `arecord`, `parecord` or ffmpeg, whichever is installed; Windows needs nothing.

Answers can be read aloud too, on the web and the desktop, with the voices already on your device: with the button under each, or by themselves after a message you dictated.

More: [Docs: dictation](https://cascadeai.in/docs/dictation)

### Projects, sharing, scheduled tasks and notifications

All in the web app, hosted or self-hosted:

- **[On your phone](https://cascadeai.in/docs/on-your-phone)** it has pages of its own, opens from your home screen like an app, and keeps the answers that came while you were away in an inbox.
- **[Projects](https://cascadeai.in/docs/projects)** group chats, with instructions every run in them follows.
- **[Share a chat](https://cascadeai.in/docs/sharing)** by a link anyone can read, as it was when you shared it, with or without a receipt of which models answered and for how much. End it at any time.
- **[Scheduled tasks](https://cascadeai.in/docs/scheduled-tasks)** run every hour, day, weekday, week or month with your computer off, and keep their answers in one chat. They use model keys you choose to save on the server, and your connectors only where you allow it.
- **[Notifications](https://cascadeai.in/docs/notifications)** when a longer run is done or needs you, also with the tab closed. Encrypted for your browser, and never with the answer in them.

### Attachments

Attach files to a message in the web app (picker, drag and drop, or paste):

- **Images:** JPEG, PNG, GIF or WebP, up to 5 MB each. Vision-capable models see them; T1 reads them as part of your request, and a T3 worker reads them when image work is the subtask.
- **Documents:** PDF, Word (`.docx`) or text files (txt, md, csv, json and so on). They are turned into text on upload and added to the run's context. The size limit depends on your plan (5 MB on Free, 10 MB on Pro).
- The desktop chat takes images and documents too.

### File generation

Cascade produces **real files**, not text saved under the wrong extension.

- `generate_document` renders genuine `.docx`, `.pptx` and `.xlsx` files from Markdown or CSV, with embedded images and real, editable PowerPoint charts from a fenced ` ```chart:bar ` block (body: CSV). Decks can animate. `pdf_create` renders PDFs.
- In the web app, a reply can include **file cards** (` ```file:name.ext ` blocks). **Download** is free (your browser makes the file); **Save to Cascade files** stores it in your account, metered by plan.
- Mermaid diagrams and maths in replies are rendered.

More: [docs/file-generation.md](docs/file-generation.md).

### Images

Reports prefer **real pictures** over generated ones, and the real-picture tools are free:

- **`find_image`** finds a real picture of a real thing (a product, a place, a person) from the page itself or Wikimedia Commons. It is saved with a caption naming its source (site, author, licence), and the report keeps the caption.
- **`annotate_image`** circles, boxes, points to, highlights, labels, numbers or blurs parts of a screenshot or picture and saves a marked copy. On a screenshot, a control can be marked by its ref (`e14`).
- **`browser_control` `capture`** saves a screenshot (or one control) for a report.
- **`generate_image`** (also `generate_speech` and `generate_video`) is for things that don't exist yet, and needs a provider key that supports it.
- `image_analyze` describes images, and `transcribe_audio` turns audio into text.

If a requested picture can't be made, you still get the answer plus a plain note about the missing picture.

### Memories

The web app keeps **memories about you** and brings them into every chat. Open the Memory panel: they are grouped as About you, Preferences, Projects & work, Goals, Instructions and Facts.

- **Add one yourself** under a category. Mark it "True for now" if it will change, such as a current project.
- **Build from my chats** reads chats you choose, with your own providers, after showing the model and an estimated cost. It suggests memories, each backed by a quote of your own words, and **nothing is saved until you keep it**. A suggestion matching a memory you have adds to it instead of duplicating, and earlier wordings are kept in its history. Its cost shows in your spend report, and you can stop it any time.
- Import chats and memories from elsewhere, and delete them whenever you like.

### Skills

A skill is a reusable set of instructions (a persona or way of working) for a chat. A new chat starts with **Automatic skill**: one small call decides which of them a request calls for, often none, and each goes to the agent whose part of the work it is for. The agents view shows who used which, and you can pick one yourself for the whole chat. The web app ships a few presets (such as Code reviewer and Research analyst), and you can create, edit and delete your own. With your own model's help, in the Skills panel:

- **Write it with AI:** describe what it is for and the name, description and instructions are drafted for you to edit.
- **Improve with AI:** say what should change; the proposal appears beside the current text and nothing changes until you accept.
- **Suggest from my chats:** see the cost first; skills are suggested only from tasks that appear in at least two of the chats you choose.

### Connectors and MCP

[Connections](docs/connections.md) brings model accounts and apps together. Search **Settings → Connections**, run `cascade connections list` or use **Cascade AI → Connections** in VS Code. Start with read-only GitLab, Linear, Notion, Sentry or Atlassian. The app’s results can be sent to the models used by a run.

Cascade is an MCP ([Model Context Protocol](https://modelcontextprotocol.io)) client. Connected servers' tools become available to workers.

- **Web app:** a **Connections** directory of hosted servers (GitHub, Notion, Linear, Sentry, Atlassian, Stripe and Cloudflare Docs), plus **Custom MCP server** for any remote endpoint. Servers that support **OAuth** sign in with one click (OAuth 2.1 with PKCE; tokens are encrypted at rest and refreshed before runs). GitHub uses a personal access token. Remote servers are https-only with an SSRF guard.
- **CLI:** `cascade mcp connect <url>` runs the OAuth login in your browser; `cascade mcp list`, `cascade mcp remove <name>`. Tokens are stored locally (mode 0600) and refreshed at run time.
- **Desktop:** a Connections tab in Settings.
- **Local (stdio) servers** go in config under `tools.mcpServers`, and each must also be named in `tools.mcpTrusted`, or approved when Cascade asks: in the terminal as it starts, in the desktop app under Settings → Connections → **Show tools**.

More: [docs/mcp-oauth.md](docs/mcp-oauth.md), [docs/connectors-broker.md](docs/connectors-broker.md).

### Spend tracking and budgets

- **Spend & savings report** (web app): what your runs cost, with the all-T1 comparison, by day and period (today, 7 days, 30 days, all time), with a per-tier and per-model breakdown. Only numbers are stored, never prompts or replies. Memory building and skill suggestions show up there too.
- **Live cost** in every surface: tokens, USD and the all-T1 comparison per run (`/cost` in the CLI).
- **Per-run caps:** *Max tokens per run* (default 200k) and a *per-run cost cap*. A run plans within its cap, and at 80% starts no new work and writes the answer from what is done, so you still get one.
- **Session and daily caps:** `budget.sessionBudgetUsd` for a session or chat (`/budget set <$>`, `/budget clear` in the CLI), `budget.dailyBudgetUsd` for all that is spent on this computer from midnight to midnight, in the CLI and the desktop app together. It holds the runs of the project it is set in; a model without a known price can't be counted. With a warning at `budget.warnAtPct` (default 80). `/continue` resumes a run that hit its token cap.
- **Plan limits** on Cascade Cloud: Free is 20 runs a day, Pro 200 (resets at midnight UTC), plus a daily allowance of hosted browser sessions where a deployment offers them.

### Conversation branches

A chat is a **tree**, so you can explore without losing anything. **Edit** a prompt to fork a new branch, **regenerate** a reply to get a sibling answer, and switch between versions with the `‹ n/m ›` navigator. Delete a message with its subtree. Cloud chats are shared across surfaces: signed in, the CLI and desktop app mirror each finished turn into a cloud conversation (opt out with `CASCADE_NO_CLOUD_SYNC=1` in the CLI), and you can manage them from the terminal:

```bash
cascade sessions                              # list your cloud chats
cascade sessions show <id>                    # transcript with branch markers
cascade sessions branch <chat> <message>      # switch to another branch
```

In the REPL, `/branch` forks the local session.

### The live model leaderboard

How each model has actually done on each kind of task across Cascade's runs is public on the landing page ([cascadeai.in](https://cascadeai.in)) and at `GET /api/leaderboard` on a server. It is built from counts in the shared learning pool only, never what a run said or whose it was. The same pool drives Auto routing.

### A computer for any model, in your browser tab

Agents that can run commands usually need a machine: one you install, or one on somebody's cloud. Cascade's web app starts one in your browser tab instead. Pick it under **Environment** next to the message box:

- **Linux VM:** a small Alpine Linux in a virtual machine (v86, in WebAssembly), with real bash, the usual command-line tools and Python 3.
- **Python sandbox:** Python 3 with numpy, pandas, matplotlib and more, and a small shell. Lighter, and it works on most devices.

Any model you bring can use it: one from a provider, or one behind any OpenAI-compatible address. A model that has no tool support of its own gets the tools described in text, and Cascade runs what it writes. The files it makes appear under the answer for you to download.

**What stays private, exactly**

| | Where it is | Can whoever runs the server read it? |
|---|---|---|
| The machine and its files | In your tab only. Gone when you close it | Only what a command prints or the model reads, as it passes |
| Commands and their output | The model's loop runs on the server, so they pass through it and go to the model provider you chose | Not kept and not logged. They could be seen in passing by a server changed to do so |
| Your messages, the answers, and the steps and thinking shown under them | Saved in your account, so that your chats are there next time | **Yes,** until you delete the chat |
| Your computer's files | Out of the machine's reach. It has no network either | No |

So the machine is yours and nothing about it is stored, but a hosted chat is not hidden from its host. If that matters, run Cascade where there is no such host: the [desktop app or CLI](#install-and-quick-start) sends your prompts straight to your provider, [self-hosting](#self-hosting) makes the server yours, and with a [local model](#local-models-ollama-and-openai-compatible-endpoints) on either nothing has to leave your computer.

Its limits: no internet inside, so nothing more can be installed; one slow 32-bit processor's worth of speed; about 600 MB of memory for the Linux VM, 24 MB downloaded and half a minute the first time. For real projects use a [workspace](#workspaces-a-cloud-run-in-your-own-folder), a folder on your own computer.

### Workspaces: a Cloud run in your own folder

By default a hosted run has no shell and no files. The [Python sandbox](#python-sandbox-in-your-browser) gives it a terminal inside your browser tab; **workspaces** let a Cascade Cloud run work in **a folder on your own computer**, served by the desktop app or by the CLI (`cascade workspace serve`). The agent loop stays on the server; only **tool calls** cross (`shell`, `file_read`, `file_write`, `file_edit`, `file_delete`, `file_list`, `glob`, `grep`, `git`, `run_code`). Cascade hosts no cloud sandboxes.

**Set up**

1. Self-hosters: set `WORKSPACE_RELAY=true` on the server. Without it none of the workspace endpoints exist.
2. In the desktop app, sign in to Cascade Cloud and turn on **Settings → Workspaces** (off by default; it uses the same pairing as Cloud runs).
   Or, from a terminal: `cascade login`, `cascade relay pair` once, then `cascade workspace serve [folder]` (see below).
3. In the web app, use the **Environment** button next to the tools in the message box. It lists "Auto" (the default, which offers you a [sandbox](#python-sandbox-in-your-browser) when a request needs one), "Cloud (no files)" and each of your computers, with a dot for whether it is serving. The choice is remembered per chat.

**What you control, on your computer**

- **Consent.** Nothing runs without a yes in the desktop app, where you pick the folder and the tools the run may have. A whole drive, your home folder or a folder that contains it can't be chosen.
- **Tools presets.** *Read only* (list, read, glob, grep), *Read and edit files* (adds write, edit, delete), or *Everything* (adds shell, git and running code), or any mix. A call for any other tool is refused there, whatever the server sends.
- **Approvals.** Risky calls (deleting, sending things off the machine, rewriting git history, installing software, changing files outside the folder) ask again in the desktop window before they run, with the command shown. Unanswered, they are refused. "Allow everything for this run" is a choice only you can make there.
- **Stop.** A "Serving a Cloud run" banner with a **Stop** button is always visible while a run works. Stop ends its access at once.
- **Undo.** The folder is checkpointed before the run's first change. Afterwards the banner offers **Undo this run's changes**. If no checkpoint can be taken, every change is asked about.
- **Privacy.** `.cascadeignore` and `privacy.paths` are respected: protected and local-only files are never read for the run, since its models are cloud models. Commands run in the [process jail](#privacy-paths-and-the-process-jail).
- **Your path stays private.** The run is told only a label you choose ("Workspace on <computer>", or the folder's name). The server logs none of the files, paths or command output.

**From the CLI**

```bash
cascade relay pair                     # once: register this machine (the same pairing the browser relay uses)
cascade workspace serve                # serve the current folder; or: cascade workspace serve ~/code/app
cascade workspace serve --tools edit --label folder     # default answer: read and edit; the run sees the folder's name
cascade workspace serve --yes-read-only                 # answer "read only" for a run that asks, without a question
cascade workspace status               # paired? registered? which server would it serve?
```

It prints "Serving <label> to Cascade Cloud — Ctrl+C to stop", then asks in the terminal when a run wants the folder: **1** read only, **2** read and edit, **3** everything, Enter for no (no answer within the offer's time, never over ten minutes, is a no), and what the run should call the folder. Risky calls ask again (`y` allow, `a` allow the rest of this run, otherwise no; unanswered for two minutes is no). A compact line per call shows the tool and a relative path or the command, never file contents. **Ctrl+C** ends the run's access at once. When a run ends having changed files, it offers to undo them from the checkpoint; or run `cascade` in that folder and type `/undo`. The folder rules, tool presets, `.cascadeignore`, `privacy.paths` and scrubbing of your configured keys are the same as the desktop app's. `--yes-read-only` is the only automatic answer there is: a risky call is always asked about.

**In the web app**, the chat shows "Waiting for <computer> to allow this run…", then a chip "Working in <folder> on <computer>", a notice while a step waits for your approval on that computer, and a **Files changed in your workspace** list: an edit with a red and green diff, a write with the new content, a delete as "deleted", and a note for any file that changed on your computer since the run read it. Command output and file contents it read are never sent to this list.

More: [docs/design/workspace-env.md](docs/design/workspace-env.md) · [Docs: workspaces](https://cascadeai.in/docs/workspaces)

### Python sandbox in your browser

In the web app a chat starts on **Auto**: when a request needs something to be run, Cascade says what for and gives you a button to turn a sandbox on. You can also choose **Python sandbox (this browser)** under **Environment** yourself. The run then has a terminal of its own: real Python 3 (Pyodide, in WebAssembly) and a small shell (`ls`, `cat`, `grep`, `find`, pipes, `>` and `>>`, `&&`, `pip`), running inside your browser tab. The run computes, transforms files and checks its answers rather than guessing. numpy, pandas, scipy, matplotlib, Pillow and scikit-learn load when a script imports them; nothing else can be installed.

- **Nothing of yours is reachable.** The sandbox has its own files, kept in the tab; it cannot see your computer's files, and has no network. So its commands run without asking first.
- **It runs on a site of its own.** Python runs in a hidden frame of a runner page served on a separate site (`PYTHON_SANDBOX_ORIGIN`), never on the app's origin, so code there has no access to your sign-in or the app's API. The app and the runner exchange only run commands, output and the files you download, over a checked message channel. Pyodide and its packages are served by the runner itself, each package checked against the sha256 in Pyodide's lock when the runner is built.
- **What you attach is in it,** so Python can open it: images at the path the request names, documents under `attached/` (a PDF or a Word file as the text in it).
- **A website is live in the chat** while it is built: the page with its styles, scripts and pictures, as on a phone or in full size. Click a part of it to ask for a change, also while Cascade is still building. Before it is done, Cascade opens the pages, presses their buttons once and puts right what fails, up to three times; what is left after that it tells you. It runs apart from Cascade, with no network; when it wants to load something from the web, you are asked. Pages that need a build step or a server (React, for example) are not shown. The desktop app does the same, also for a project in a folder: below the answer, and with **Page** in the Code view.
- **Files in the sandbox** under the reply lists what is there, each with a download button. The files stay while the tab is open, so a follow-up message finds them.
- **Limits.** The first use downloads Python (about 13 MB, then cached). A call that runs past five minutes is stopped and the sandbox restarts empty.
- **Self-hosters:** set `PYTHON_SANDBOX_ORIGIN` to a second host name for this same server, on a different site from `WEB_ORIGIN` (for example a second `*.up.railway.app` domain, not a subdomain of your app's domain). Requests for that host get only the runner page and its files. Without it Python is off; there is no same-origin fallback. `PYTHON_SANDBOX=off` turns Python off alone, `BROWSER_SANDBOX=off` turns every browser sandbox off. Nothing runs on the server. The web build downloads the packages from jsDelivr (`CASCADE_PYODIDE_PACKAGES_DIR` for an offline build, `CASCADE_PYODIDE_PACKAGES=off` for Python with no packages).

**Linux VM (this browser).** Next to it, the Environment menu offers a small Alpine Linux in a virtual machine in your tab (v86, in WebAssembly): real bash, coreutils, grep, sed, awk, find, tar, jq, bc and Python 3, with no network. It needs about 600 MB of memory (devices reporting under 4 GB see it but can't choose it); the first start downloads about 24 MB and boots in around half a minute. The image is built from `vm/` in CI and pinned by hash in `cloud/web/vm-image.json`; the web build downloads it (`CASCADE_VM_IMAGE_DIR` for an offline build, `CASCADE_VM_IMAGE=off` to leave it out).

More: [Docs: Python sandbox](https://cascadeai.in/docs/python-sandbox)

### Browser relay: your own Chrome

A cloud run can use **a browser on your own machine** instead of one the server hosts. Your device opens one, asks you first, and serves the run a tab. Pick a device kind:

- **Chrome extension.** Build it with `node extension/build.mjs`, load `extension/dist` unpacked at `chrome://extensions`, enter your server address and approve the pairing code. The run gets a new window, **private (incognito) by default** or a normal one.
- **Desktop app:** Settings → Cloud runs makes the app a device (a **Cascade run** window with an empty, in-memory profile).
- **CLI:** `cascade relay pair`, then `cascade relay serve`. Also `cascade relay devices` and `cascade relay forget`.

In the web app, turn on **Browser** in the composer's Tools menu. Settings → Browser lists your devices (up to 10) and chooses where the browser comes from.

What keeps it safe:

- Every run asks first: you type the sites it may use, or tick **Any public site** for research. Your private network (`localhost`, `10.x`, `192.168.x`, `.local`) is blocked.
- **Take over / Hand back:** pause the run to use its tab yourself (to sign in, say), then hand it back. Stop from the toolbar, by closing the window, or with Ctrl-C.
- **Screenshots are off by default.** You must tick "Let Cascade take screenshots of these sites for your report" when you approve, and your device blurs password, card and one-time-code fields.
- Several tabs can run at once (four by default, up to eight), each under the same rules.

The agent reads each page as a **list of its controls with refs** (like `e14`) and acts by ref. `tools.browserVision` sets how much a model sees: `off`, `list` (default), `image` or `marked`. Approvals name the element and the site, and a click on anything labelled pay, buy, delete, send, publish and the like asks every time.

Operators can instead give runs a hosted browser (`REMOTE_BROWSER_*`, a CDP endpoint or Steel) or let users bring their own CDP endpoint (`BROWSER_ENDPOINTS`). The Chrome extension's privacy policy is [extension/PRIVACY.md](extension/PRIVACY.md). Full design and limits: [docs/browser-relay.md](docs/browser-relay.md) · [Docs: browser relay](https://cascadeai.in/docs/browser-relay)

### Checkpoints, `/undo` and `/checkpoints`

Every CLI and desktop run is **checkpointed** before and after, in a git repository of Cascade's own in the project's state folder. **Your own git is never touched.**

- `/undo` puts back the files the last run changed and removes the ones it made. `/undo 3` takes back three runs.
- A file you changed by hand since is left alone unless you add `--force`.
- `/checkpoints` lists runs. The last 50 are kept.
- Files your `.gitignore` leaves out, and files that can't be read as the run begins, aren't recorded, and what happens to them can't be undone. In auto mode a command that names one as what it writes asks first. A build or a test run doesn't say what it writes, so it goes ahead. Files that couldn't be read are named before the work starts.
- `/rollback` undoes every run of this session (from the same checkpoints as `/undo`).

### Auto mode and approvals

Dangerous tools ask for approval before they run (`tools.requireApprovalFor`, default `shell`, `file_write`, `file_delete`). **Auto mode** (`/auto on|off|status`) works on its own and judges each call by what it does, not by which tool it uses. Reading, and changes a checkpoint can put back (editing project files, running tests and builds, commits), go ahead. It stops to ask before:

- deleting files;
- sending anything off the computer (push, publish, deploy, POST, email);
- rewriting or discarding git history;
- installs and system changes (packages, sudo, services, scheduled tasks);
- writing outside the project;
- destroying database data;
- stopping processes or containers;
- changing permissions or ownership;
- commands it can't read before they run (`eval`, `curl | sh`);
- writing a file a checkpoint doesn't record.

The question says who asks, exactly what, why, and whether `/undo` can take it back. Budget caps remain the hard stop.

#### ⚠ Complete Autonomous

Only use this mode for a task and workspace you trust. **Cascade can run all permitted commands, change or delete files and send data without asking. Some actions cannot be undone.** Review the chat history, attachments, connected services and project instructions before you confirm. Commands may run with your computer permissions where no operating system sandbox is available.

| Where | How to start one task |
| --- | --- |
| Desktop chat or Code | Enter your task, open **Options → Complete Autonomous**, check the folder or sandbox, then choose **Run without prompts**. |
| Web | Select the environment first. Enter a task, open **Tools → Complete Autonomous** and confirm. On a phone, open **Options** first. Browser and Fast answer must be off. Auto stays in Cloud for this run. Select a sandbox or a paired computer first if you need a terminal. |
| CLI or a VS Code integrated terminal | In Cascade, enter `/auto complete Run the tests and fix the failures`. Review the task and folder, then type `RUN` and press Enter. Esc cancels. The VS Code sidebar stays read-only. |
| Paired computer | Also confirm on the computer. Choose the folder and tools, then check **Complete Autonomous for this run** in the desktop consent window. In `cascade workspace serve`, add ` RUN` after the tool preset number at the consent prompt. Only the selected tools are allowed. |

This covers plan review, clarifications, context processing and risky commands, including commands normally set to **Always ask first**. Command summaries are skipped. Spending limits, disabled tools, **Never run commands**, privacy rules and the available sandbox still apply. Cascade declines requests for separate personal consent, including new untrusted MCP servers. It does not control your signed-in browser.

Watch the activity log and use **Stop** (Esc in the CLI) to end the run. A change you send to that running task has the same permissions. A new task, queued message or retry uses your usual settings. This choice cannot be saved in a project. SDK hosts can pass `completeAutonomous: true` to `cascade.run` after confirming the task with the user.

**Command summaries** add a short AI explanation to shell and Git commands that need your approval in Auto or Manual mode. Check the command itself before you decide. The reviewer has no tools and cannot approve or run anything.

- In desktop or web settings, open **Advanced** and turn on **Command summaries**. If you use a paired computer, update its desktop app or CLI to 1.9.3 or later. The explanation appears on the web while you approve or deny on the computer.
- In the CLI, use **/settings → Autonomy & approvals** or `/settings commandSummaries on`. Use `off` to disable it.
- In VS Code, **Advanced → Explain risky commands** sets the default for Cascade CLI in new integrated terminals. An explicit CLI setting takes priority. Sidebar chat remains read-only.

This is off by default. A review sends the proposed command and any supplied working directory to a configured model and may cost extra. Local-only work and commands with detected credentials skip review. Avoid putting secrets in commands. If no explanation is available within four seconds, the normal approval prompt works as usual.

### Privacy paths and the process jail

**`.cascadeignore`** (`.gitignore` syntax) lists files agents cannot read or change. Secrets (`.env`, `.env.*`, `*.pem`, `*.key`, `id_rsa`, `id_ed25519`) are always protected. Agents can read `.cascadeignore` but not change it. Cascade's own files live outside your project, where no file tool reaches.

**`privacy.paths`** marks folders `local-only`. A worker whose job names a matching path runs on a private model from the start (one whose endpoint is on your machine or private network). One that reads such a file on the way moves to a private model before the content reaches any model, or is refused if none is configured. Its output is withheld from the tiers above, its approvals come to you, tools that send data elsewhere (web, browser, GitHub, media, MCP, plugins) are refused to it, and what it makes goes to a private folder outside the project.

```jsonc
"privacy": { "paths": [{ "pattern": "secrets/**", "policy": "local-only" }] }
```

**Process jail.** `shell`, `run_code` and `git` run in **bubblewrap on Linux** where it works, with provider keys, Cascade's own files and common credential locations (`~/.ssh`, `~/.aws`, `~/.kube` and the like) hidden from them. Where no supported jailer exists (Windows, macOS, or Linux without bubblewrap), `shell` and `run_code` run without a sandbox but with every provider key and configured secret removed from their environment; risky commands still ask first, and a command that names a protected path or `~/.cascade-ai` is refused (best effort, not confinement). The `git` tool uses its own checks. The **Commands** setting (`tools.commands`; Settings → Commands in the desktop app, `/settings` in the CLI) chooses `sandboxed` (default), `ask` (every command asks) or `never`. `tools.processJail` can be `auto`, `bwrap` or `off` (`off` also stops the key removal). Agent-written tools always run in a confined sandbox (an `isolated-vm` isolate, or a WebAssembly sandbox that ships with Cascade) with no filesystem, network or processes.

### The desktop app

Download from [cascadeai.in/download](https://cascadeai.in/download). Highlights:

- **Chats by project:** each folder is a project, with the agents at work beside the chat. Click one to read its output, model, thinking and messages to others. What a run needs from you (a tool to allow, a plan to check, a part that stopped) is asked right in its chat.
- **Choose where a request works:** on this computer in the open folder, in a **Python sandbox**, or in a small **Linux VM**. Both run inside the app: code there has no network and no way to your files. The agents still use the models you have set up, may search the web where that is on, and are sent what you attach. What they make is listed under the answer, to be saved.
- **Code view:** a Monaco editor with file tree and an integrated **terminal**. One click looks at a file, a double click keeps it open, and a Markdown file shows as the page it makes. Previews open images (PNG, JPG, GIF, WebP, SVG, BMP, ICO, AVIF), PDFs (built-in viewer), audio and video; other binaries offer "Open in default app" and "Show in folder". Previews are read-only.
- **Comms panel:** a live feed of worker-to-worker messages, broadcasts, file locks and the changes you ask for mid-run.
- **Why panel** and a **Models used** section; **diff review** with per-file revert of what a session changed.
- **Command palette** (Ctrl/Cmd+K) to jump to any view, action or past session.
- **A browser inside the app** the agent can drive, with live view, take over and hand back, and `read_current_page` for the page you have open.
- **Cloud runs on this computer:** Settings → Cloud runs (browser device) and Settings → Workspaces (folder serving), with a Stop button and an Undo banner.
- **Continue elsewhere:** open a chat from the web or hand one off between web and desktop; cloud-backed sessions with branch navigation.
- A **Thinking** setting, multi-deployment Azure settings, live model lists per provider, and downloads that detect your platform and architecture.

### Tools reference

Workers use these tools (MCP servers' tools, plugins and tools the agent writes for itself join at runtime). Tools marked ✓ are dangerous and need approval unless disabled.

| Tool | What it does | |
|---|---|---|
| `shell` | Shell commands (allowlist and blocklist) | ✓ |
| `run_code` | Run Python or Node code | ✓ |
| `file_read` · `file_list` | Read a file (optional line range); list a directory | |
| `file_write` · `file_edit` · `file_delete` | Write, exact-string edit, delete | ✓ |
| `glob` · `grep` | Find files by pattern; search contents | |
| `code_search` | Search a local code index. Opt in with `"codeIndex": { "enabled": true }` and run `cascade index` | |
| `git` · `github` | git status, diff, commit, push and more; open PRs, list and comment on issues (GitHub / GitLab) | ✓ |
| `web_search` · `web_fetch` | Search the web; fetch a page (SSRF-guarded) | |
| `browser` | Headless Playwright automation (off unless `tools.browserEnabled`) | ✓ |
| `browser_control` | Drive a real browser (desktop app and web), including `capture` for report screenshots | ✓ |
| `read_current_page` | Read the page you have open (desktop app) | |
| `image_analyze` · `find_image` · `annotate_image` | See, find and mark up images | |
| `generate_image` · `generate_speech` · `generate_video` · `transcribe_audio` | Media generation and speech-to-text | |
| `generate_document` · `pdf_create` | Real `.docx`, `.pptx`, `.xlsx` and PDF files | ✓ |
| `knowledge_graph_search` | Query the project's learned facts (appears once there are some) | |
| `peer_message` | Message a sibling worker | |
| `ask_user` | Ask you one structured question (web and self-hosted web) | |

---

## OpenAI-compatible API

Anything that already talks to OpenAI can talk to Cascade. Point the client's `base_url` at your server's `/v1` and use a key from **Settings → Connected apps** as the API key (it opens `/v1` and nothing else). `POST /v1/chat/completions` and `GET /v1/models` work with the official SDKs, streaming or not.

```python
from openai import OpenAI

client = OpenAI(api_key=CASCADE_API_KEY, base_url="http://localhost:8787/v1")
reply = client.chat.completions.create(
    model="cascade",   # a routing mode, not a model
    messages=[{"role": "user", "content": "Compare Postgres and SQLite for a CLI tool."}],
)
print(reply.choices[0].message.content)
print(reply.cascade)   # which tier and model served it, its cost, and the all-T1 comparison
```

| `model` | What runs |
|---|---|
| `cascade` | Full orchestration, balanced quality against cost |
| `cascade-fast` | One mid-tier model, no orchestration |
| `cascade-quality` | Full orchestration, biased to quality |

- Any other model name returns `404 model_not_found`. Unsupported parameters (`n > 1`, `logprobs`, `tools`, `response_format` and others) are **rejected**, not silently ignored. `temperature` and `max_tokens` are honoured.
- **Provider keys:** keys sent with the request (`extra_body={"providers": [...]}`) come first; then, for a call made with an API key, the provider keys the user saved for apps in Settings → Connected apps (when the server sets `APP_PROVIDER_KEYS_SECRET`); then, on a **single-account** instance (a self-host), the provider keys in your `.env`. Once a second account exists that last one stops, so the operator's key never pays for others.
- `/v1` is for server-side clients: browser-side SDKs are deliberately not served. Tools, function calling and image inputs are not part of v1.

Setting up AnythingLLM, Open WebUI, LibreChat or an SDK? See [Use Cascade from other apps](https://cascadeai.in/docs/other-apps).

Building an app? **Sign in with Cascade** lets its users connect their Cascade account with a sign-in (OAuth 2.0, authorization code with PKCE, discovery at `/.well-known/oauth-authorization-server`). Its tokens reach `/v1` only. See [Sign in with Cascade](https://cascadeai.in/docs/sign-in-with-cascade).

---

## CLI quick reference

Run `cascade --help` for everything. Full reference: [Docs: CLI](https://cascadeai.in/docs/cli).

```
cascade [options]                    Start the interactive REPL
cascade run <prompt>                 Run a single prompt and exit
cascade run <prompt> --depth <d>     ...at a depth: quick, standard or thorough (auto by default)
cascade init [path]                  Initialize Cascade in a directory
cascade doctor                       Diagnose API keys, Ollama, config
cascade link [provider]              Reuse credentials from other AI CLIs
cascade models [action] [tier] [v]   List models per tier, or set/unset a tier's model
cascade stats                        What Auto-routing has learned
cascade index [path]                 Build or refresh the code index
cascade export                       Export a session (markdown or json)
cascade identity list|create|set-default
cascade providers [action]           list|allow|remove model providers that came with a cloned project
cascade mcp connect <url>|list|remove <name>
cascade hooks [list|add <when> <command>|remove <number>]   Your own commands around tools and tasks
cascade login | logout | whoami      Cascade Cloud account (shared with desktop and web)
cascade sync push | pull             Encrypted settings sync, with a passphrase
cascade sessions [show|branch|rm|rename|delete]   Manage cloud chats
cascade relay pair|serve|devices|forget           Serve your browser to cloud runs
cascade workspace serve [folder] | status          Serve a folder to cloud runs, asking here first
cascade dashboard [-p <port>]        Local web dashboard
cascade preview [page.html]          A website in this folder, live in your browser
cascade telemetry [on|off|status]    Anonymous usage telemetry (off by default)
cascade update                       Update to the latest version
```

Options: `-p, --prompt`, `-t, --theme`, `-w, --workspace <path>`, `-i, --identity`, `--alt-screen` (vim-style, flicker-proof; PgUp/PgDn history), `--no-color`, `-v, --version`.

### Slash commands (inside the REPL)

| Command | What it does |
|---|---|
| **Session** | |
| `/help` · `/exit` · `/clear` | Commands, exit, clear the conversation |
| `/sessions` · `/resume <id>` · `/search` | List, resume and search past sessions |
| `/branch` · `/compact` · `/retry` | Fork the session; compress context now; retry the last prompt |
| `/export [markdown\|json]` · `/copy [n]` | Export the session; copy a response |
| `/dictate` (or Ctrl+T) · `/dictate remove` | Speak instead of typing; delete the speech model |
| `/undo [n] [--force]` · `/checkpoints` · `/rollback` | Take back runs; list checkpoints; take back every run of this session |
| **Running work** | |
| `/plan <prompt>` · `/replan [guidance]` | Preview a plan; one corrective re-plan |
| `/steer <change>` · `/next <request>` | Change the running task; say what comes after it |
| `/depth [auto\|quick\|standard\|thorough]` | How much of the organization runs: Quick is one agent, Thorough adds a planner, review and a fix pass |
| `/auto [on\|off\|status]` | Auto mode |
| `/auto complete <task>` | Review and confirm one Complete Autonomous run |
| `/continue [tokens]` | Resume the last task that hit its token budget |
| `/budget [set <$> \| clear]` | Session budget cap |
| **Seeing inside** | |
| `/status` · `/tree` · `/comms` | Live agent tree; timeline; agent-to-agent feed |
| `/why` · `/cost` | How the last run was routed; cost, tokens and the all-T1 comparison |
| `/logs` · `/diagnose` · `/audit` | Runtime logs; setup summary; check the audit log's hash chain |
| **Setup** | |
| `/settings [section \| name value]` | Every setting in one panel (keys are typed masked) |
| `/login` · `/logout` · `/sync push\|pull` | Cloud account and key sync |
| `/model` · `/model-info` · `/models` · `/providers` | Pick models per tier; see what is active and available |
| `/rate good\|bad` | Teach Auto-routing |
| `/config` · `/mcp` · `/identity` · `/theme <name>` | Config summary, MCP servers, identity, theme |

Mouse capture stays off so native select and copy work in your terminal; `/copy` covers grabbing text while output is streaming.

**Themes:** `midnight` (default), `aurora`, `daybreak`, `bloom`, `tide`, `ember`.

**Shell completions** for bash, zsh and fish are in [`completions/`](completions). For example, bash: `source <path-to>/node_modules/cascade-ai/completions/cascade.bash`.

---

## Configuration

Cascade keeps what it knows about a project **outside** the project, in `~/.cascade-ai/projects/<folder name>-<hash>/`: `config.json`, sessions, audit trail, world state, code index and run checkpoints. Provider keys are kept once per machine in `~/.cascade-ai/credentials.json`. The project itself holds only `CASCADE.md` and `.cascadeignore`. `cascade doctor` prints where a project's config is. Prefer the picker over hand-editing: `/model` and `/settings` write the config and apply without a restart.

```jsonc
{
  "providers": [
    { "type": "anthropic" }, { "type": "openai" }, { "type": "gemini" }, { "type": "ollama" }
  ],
  "models": { "t3": "llama3.2:3b" },        // pin a tier; a tier left out stays on Auto
  "autoBias": "balanced",                   // balanced | quality | cost
  "thinking": "auto",                       // auto | off | low | medium | high
  "planApproval": "never",                  // "always" turns on the boardroom
  "budget": { "maxTokensPerRun": 200000, "sessionBudgetUsd": 5, "warnAtPct": 80 },
  "tools": {
    "shellBlocklist": ["sudo rm", "rm -rf", "mkfs"],
    "requireApprovalFor": ["shell", "file_write", "file_delete"],
    "browserVision": "list",
    "mcpServers": [{ "name": "filesystem", "command": "npx", "args": ["-y", "@modelcontextprotocol/server-filesystem", "."] }],
    "mcpTrusted": ["filesystem"]
  },
  "privacy": { "paths": [{ "pattern": "secrets/**", "policy": "local-only" }] },
  "codeIndex": { "enabled": false },
  "dashboard": { "host": "127.0.0.1", "port": 4891, "auth": true },
  "theme": "midnight",
  "altScreen": false
}
```

The file is strict JSON (no comments in the real file). Full reference: [Docs: configuration](https://cascadeai.in/docs/configuration).

- **`CASCADE.md`** in the project root gives agents project-specific instructions (`cascade init` makes a template).
- **`.cascadeignore`**: see [Privacy paths](#privacy-paths-and-the-process-jail).
- **Reuse other CLIs' credentials:** `cascade link` lists what it found; `cascade link anthropic` adopts a key; `cascade link groq` adopts a compatible service with its endpoint. Claude subscription tokens (and other vendors' OAuth logins) are detected but **not usable**: Anthropic doesn't permit third-party use of them.
- **Behind a proxy:** set an HTTP(S) proxy in `/settings` (Tools & browser: *Proxy address*, user name, password, *No-proxy list*), in the desktop app's Settings, or as `"proxy": { "url": "http://proxy.example.com:3128", "noProxy": "internal.example.com" }` in the config. Empty, Cascade uses `HTTPS_PROXY` / `HTTP_PROXY` / `NO_PROXY` from the environment. It covers the model providers, `web_search` and `web_fetch`; `localhost` (Ollama, LM Studio) never goes through it. With a proxy, `web_fetch` still refuses private addresses by looking the name up first, but trusts the proxy to connect where the name points. Details: [Docs: configuration](https://cascadeai.in/docs/configuration).
- **Identities** are named personas with their own system prompts: `cascade identity create reviewer -s "Be strict."`, then `cascade -i reviewer`.

**Environment variables (CLI and SDK)**

| Variable | Purpose |
|---|---|
| `ANTHROPIC_API_KEY` (or gateway `ANTHROPIC_AUTH_TOKEN` + `ANTHROPIC_BASE_URL`) | Anthropic |
| `OPENAI_API_KEY` | OpenAI |
| `GOOGLE_API_KEY` / `GEMINI_API_KEY` | Gemini |
| `AZURE_OPENAI_KEY`, `AZURE_OPENAI_ENDPOINT`, `AZURE_OPENAI_DEPLOYMENT` | Azure OpenAI |
| `OPENROUTER_API_KEY` | OpenRouter |
| `GROQ_API_KEY`, `DEEPSEEK_API_KEY`, `XAI_API_KEY`, `MISTRAL_API_KEY`, `TOGETHER_API_KEY`, `FIREWORKS_API_KEY` | Adopted by `cascade link` with the service's endpoint |
| `SEARXNG_URL`, `BRAVE_SEARCH_API_KEY`, `TAVILY_API_KEY` | Web search backends |
| `HTTPS_PROXY`, `HTTP_PROXY`, `NO_PROXY` | Outbound proxy, used when none is set in Cascade (see below) |
| `CASCADE_DASHBOARD_PASSWORD` (or `_HASH`) | Local dashboard sign-in (no default; sign-in is refused without one) |
| `CASCADE_NO_CLOUD_SYNC=1` | Don't mirror CLI turns into a cloud chat |
| `CASCADE_RELAY_CHROMIUM` | Chromium for `cascade relay serve` |
| `CASCADE_CLOUD_URL` | Cloud server for `cascade login` |

### Local web dashboard

`cascade dashboard` serves a local dashboard at `http://localhost:4891` (bound to `127.0.0.1`): a live ReactFlow agent graph with peer-message edges and a node inspector, a session browser with cost and token stats, a log stream and a config viewer, with JWT auth. Scheduled (cron) tasks run in the dashboard server.

### Hooks

Your own commands, run around tools and tasks in the CLI, the desktop app and the SDK:

```bash
cascade hooks add postToolUse "npm run lint --silent" --tools file_write,file_edit
cascade hooks add preToolUse "./guard.sh" --tools 'shell,mcp__github__*'
cascade hooks list
```

A `preToolUse` or `preTask` hook that fails (any exit code but 0, or taking longer than its time limit) stops the tool or the task, and what it printed is given as the reason. A `postToolUse` hook that fails has what it printed added to the tool's result, so the agent can put it right. What a `preTask` hook prints is given to the task as context. Each gets the details as JSON on its input and as `CASCADE_*` variables (`CASCADE_TOOL`, `CASCADE_PATH`, `CASCADE_INPUT`…), and runs in the project folder. Hooks run as you, **outside** the sandbox: keep a script they call out of reach of agents that may edit the project. They are kept with the project's settings, outside the project, and never taken from a cloned one. More: [Docs: hooks](https://cascadeai.in/docs/hooks).

---

## SDK

```typescript
import { runCascade, createCascade, streamCascade } from 'cascade-ai';

const result = await runCascade('Write a Fibonacci function in TypeScript');
console.log(result.output);

await streamCascade('Explain this codebase', (token) => process.stdout.write(token));

const cascade = createCascade({
  providers: [{ type: 'anthropic', apiKey: process.env.ANTHROPIC_API_KEY }],
});
await cascade.init();

const controller = new AbortController();
cascade.on('run:cancelled', ({ taskId, reason, partialOutput }) => console.log(taskId, reason, partialOutput));

const out = await cascade.run({
  prompt: 'Refactor the auth module',
  workspacePath: '/my/project',
  signal: controller.signal,                       // abort() stops all tiers at the next safe point
  approvalCallback: async (req) => { console.log(`Allow ${req.toolName}?`); return true; },
  streamCallback: (chunk) => process.stdout.write(chunk.text),
});
```

`cascade.steer('Use Rust instead')` says something to the run that is going on: a change to it, or what comes next (`{ as: 'change' }` or `{ as: 'next' }` says which). `'steer'` events tell where each message stands, and the result's `steered` what became of it.

During a run, `cascade.steer('Status?')` returns an update with `status: 'answered'` and a short `answer`. Listen for `'steer'` events for questions that first return `'sorting'`. Only send a message again when its final status is `'next'`.

An aborted run resolves (not rejects) with the partial output. Connect an MCP server programmatically with `McpClient`. Tools are added by extending `BaseTool` or bundling them as a `ToolPlugin` (see [Development](#development)).

---

## Self-hosting

Run the web app (chat UI, API and socket) on one port with no Cascade account. The default Docker setup uses SQLite and keeps data in a named volume.

```bash
cp .env.example .env
echo "SESSION_SECRET=$(openssl rand -base64 32)" >> .env
echo "CLOUD_DEV_BYPASS=1" >> .env    # local-only sign-in; read the warning below
docker compose up                    # → http://localhost:8787
```

`.env.example` documents every variable the server reads (straight from `cloud/server/src/env.ts`). Build files: [`Dockerfile`](Dockerfile) and [`docker-compose.yml`](docker-compose.yml) for the self-host quick start, [`Dockerfile.cloud`](Dockerfile.cloud) for the production image used on Railway. The full production walkthrough (volume, OAuth apps, domain, smoke test) is [cloud/DEPLOY.md](cloud/DEPLOY.md). Docs: [Self-hosting](https://cascadeai.in/docs/self-hosting).

> **`CLOUD_DEV_BYPASS` is an authentication bypass, not a convenience.** It adds a sign-in that accepts any name with no credential. It ships commented out and `docker-compose.yml` publishes to `127.0.0.1` only. Before exposing the server, set `GITHUB_CLIENT_ID`/`GOOGLE_CLIENT_ID` (and secrets) for real OAuth and remove the bypass.

**Key server settings**

| Variable | What it does |
|---|---|
| `SESSION_SECRET` | Required, at least 16 characters |
| `PORT` (8787), `DATA_DIR`, `WEB_ORIGIN` | Port, where the database and uploads live (mount a volume), and the public origin |
| `GITHUB_CLIENT_ID/SECRET`, `GOOGLE_CLIENT_ID/SECRET` | Real sign-in |
| `WORKSPACE_RELAY=true` | Lets runs work in a folder on a user's computer through the desktop app or `cascade workspace serve`. Off by default; with it off the endpoints do not exist |
| `BROWSER_SANDBOX=off` | Turns off every sandbox in the user's browser tab (Python and the Linux VM). On by default |
| `PYTHON_SANDBOX_ORIGIN` | The origin of the Python sandbox's runner: a second host name for this server, on a different site from `WEB_ORIGIN`. Python is off without it |
| `PYTHON_SANDBOX=off`, `LINUX_SANDBOX=off` | Turns off one browser sandbox alone |
| `BROWSER_RELAY=true` | Lets runs use a user's own browser through the extension, CLI or desktop. Off by default |
| `BROWSER_ENDPOINTS=true` | Lets users give runs their own CDP endpoint (public addresses only unless `BROWSER_ENDPOINTS_PRIVATE`) |
| `REMOTE_BROWSER_PROVIDER` (`cdp` or `steel`), `REMOTE_BROWSER_URL`, `REMOTE_BROWSER_API_KEY`, `REMOTE_BROWSER_VISION` | An operator-hosted browser. `HOSTED_BROWSER=off` retires it |
| `MAX_COST_PER_RUN_USD` | Hard per-run cost ceiling (default 0.5) |
| `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GEMINI_API_KEY`, `AZURE_OPENAI_*`, `OPENAI_COMPATIBLE_*`, `OLLAMA_BASE_URL` | Operator keys for the OpenAI-compatible API on a single-account instance |
| `RAZORPAY_*` | Optional billing; disabled until set |
| `PRO_MAX_CONCURRENT_RUNS` | How many runs a Pro account may have going at once (default 3; a whole number from 1 to 20). Raise it as you watch the server's memory |
| `APP_PROVIDER_KEYS_SECRET` | Lets users save provider keys for outside apps' `/v1` runs and for their scheduled tasks (Settings → Connected apps), encrypted with a key derived from this. At least 32 random characters, different from `SESSION_SECRET`. Changing it makes saved keys unreadable (users save again). Unset: off |
| `COMPLIMENTARY_PRO` | Gives accounts Pro without a subscription: `github:<GitHub user id>`, `google:<Google account id>` or Cascade user ids, separated by commas. The billed plan is left alone, so removing an entry ends it at once |
| `CASCADE_DEPLOYMENT_MODE` | `self-hosted` (default) or `hosted` |

---

## Privacy and security

- **Your keys are yours.** Bring-your-own-key only. Synced settings are end-to-end encrypted; the server holds ciphertext it cannot read. On the CLI and desktop, provider keys are written as **plain JSON** to `~/.cascade-ai/credentials.json` (mode `0600`). An encrypted keystore exists in the code but runs don't use it yet.
- **On a hosted server** (cascadeai.in, or one you run for others): your chats, memories and saved files are kept in your account, and whoever runs the server can read them. A run leaves nothing else: its log says how the engine is doing, never what you asked, searched for or got, and there is no audit log or work record beside the chat. [What stays private, exactly](#a-computer-for-any-model-in-your-browser-tab).
- **Your files stay yours.** Cascade's own state lives outside your project. `.cascadeignore` protects files from every file and search tool, the code index and symlinked paths. `privacy.paths` keeps sensitive folders on private models.
- **Workspaces and browser relay** work on your device, after you say yes there: nothing runs without it, the folder's path never leaves your computer, and Stop ends access immediately.
- **Containment.** Process jail for `shell`, `run_code` and `git`; SSRF-guarded fetching (checked again at connect time); secret and PII redaction before a worker's output travels up the hierarchy; sandboxed agent-written tools; permission escalation T3 → T2 → T1 → you; a budget kill-switch.
- **Audit log** (CLI and desktop). Every tool call, file change and agent decision, encrypted and SHA-256 hash-chained; `/audit` checks the chain. It catches an edited or removed entry in the middle, but not a removed tail or a chain recomputed by someone with write access.
- **Telemetry is off by default** (`cascade telemetry`).
- **Reporting a vulnerability:** see [SECURITY.md](SECURITY.md).

More: [Docs: privacy](https://cascadeai.in/docs/privacy) · [Docs: troubleshooting](https://cascadeai.in/docs/troubleshooting)

---

## Development

### Repo layout

```
src/                    The engine, published to npm as `cascade-ai`
  core/                 Tiers (T1/T2/T3), orchestration, router, verification, knowledge, privacy, audit, permissions
  providers/ tools/     Model providers; shell, files, git, web, browser, media, documents
  workspace/            Workspace relay core: protocol, device and executor for cloud runs in your folder
  browser/              Browser leases, remote sessions and the relay
  cli/                  Ink REPL, slash commands, commands, themes
  cloud/ config/ mcp/ memory/ retrieval/ sdk/ …
app/                    Desktop app (Electron + React); app/electron has the workspace and relay code
cloud/server/           Cascade Cloud API, auth, billing, /v1 API, relays, docs
cloud/web/              Cascade Cloud chat UI (React + Vite)
web/                    Local dashboard SPA (ReactFlow)
extension/              Chrome extension for the browser relay
docs/                   Design notes and technical docs
```

### Build, test and lint

Requires Node.js ≥ 22.22.2 and npm.

```bash
git clone https://github.com/Varun-SV/Cascade-AI.git
cd Cascade-AI
npm install              # installs the workspaces too (web, app, cloud/server, cloud/web)
npm run build            # dashboard web + CLI/SDK
npm test                 # vitest
npm run lint             # tsc --noEmit, including the desktop app
```

| Command | What it does |
|---|---|
| `npm run dev` | Watch mode for the CLI |
| `npm run dev:web` · `dev:app` · `dev:cloud` · `dev:cloud-web` | Dashboard, desktop app, Cloud server, Cloud web UI |
| `npm run build:app` | Build the desktop app (after the CLI build) |
| `npm test -w cascade-cloud-server` · `npm test -w cascade-cloud-web` | Cloud server and web tests |

CI ([`.github/workflows/ci.yml`](.github/workflows/ci.yml)) runs lint, tests, the web and CLI build and the desktop build, then the Cloud server typecheck and the server and web tests. Co-locate `*.test.ts` next to the code, and mock external I/O.

To add a tool, extend `BaseTool` in `src/tools/`, register it in `src/tools/registry.ts`, and add it to `DEFAULT_APPROVAL_REQUIRED` in `src/constants.ts` if it needs approval. To bundle tools, use `ToolPlugin`.

### Contributing

Bug reports, docs fixes and features are welcome. Read [CONTRIBUTING.md](CONTRIBUTING.md) first (and open an issue before anything big). For security problems, use [SECURITY.md](SECURITY.md), not a public issue. We follow a [code of conduct](CODE_OF_CONDUCT.md), and [ACCESSIBILITY.md](ACCESSIBILITY.md) says how accessible Cascade is and how to report a barrier. Planned work is in [docs/ROADMAP.md](docs/ROADMAP.md). To cite Cascade, see [CITATION.cff](CITATION.cff).

---

## License

Cascade AI is released under the [MIT License](LICENSE). Copyright © 2026 Varun SV.
