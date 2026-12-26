# Earlier measurements

What Cascade did against the same model on its own in earlier versions, kept as it was written then. The latest measurement is in the [README](../README.md#how-cascade-compares-with-a-model-on-its-own).

A harness is only worth using if it never does worse than the model it wraps. Cascade was run side by side with the **bare model**: the same model with three tools (shell, read a file, write a file) in a plain loop on the OpenAI Responses API, with no planner and no retries. Every task ran in a fresh folder. Pass or fail is decided by tests the model never saw. Runs were made on 7 December 2026, on `main` after 0.99.14 (the fixes ship in 0.99.15).

## Benchmark tasks: 12 Exercism Polyglot exercises and one SWE-bench issue

All 13 tasks with one model pinned to every tier:

| Model | Passed | Time | Tokens | Cost |
|---|---|---|---|---|
| GPT-6 Luna, alone | 13 of 13 | 204 s | 239k | $0.015 |
| Cascade on GPT-6 Luna | 13 of 13 | 382 s | 948k | $0.048 |
| GPT-6.2 Sol, alone | 13 of 13 | 162 s | 91k | $0.15 |
| Cascade on GPT-6.2 Sol | 13 of 13 | 293 s | 585k | $0.57 |

Before the 0.99.15 fixes, Cascade on Luna failed the SWE-bench task (`sympy-24562`) in 4 runs out of 4, a task Luna alone fixed every time. The cause was that Luna's tool calls went through Chat Completions, where they run with no reasoning at all.

## Two business tasks

Each was judged by hidden tests, and the code was read for quality.

| Task | Model alone (GPT-6.2 Sol) | Cascade |
|---|---|---|
| **Simple:** clean a messy sales CSV into a Markdown revenue report | Passed, 12 s, $0.011 | Passed, 35 s, $0.044 (pinned to Sol) |
| **Complex:** an inventory service with a SQLite store, a JSON WSGI API, a CLI, tests and a README, to a fixed interface | Passed, 48 s, $0.047 | Pinned to Sol, default budget: **failed** 1 of 4 hidden tests, 506 s, $0.45<br>Cascade Auto, budget raised: **passed**, 634 s, $0.44 |

On the complex task, the default per-task budget of 200,000 tokens was too small, and the run stopped starting new work partway through. In that run a duplicate item sent without a quantity returned 400 instead of the 409 the spec asked for. The work had been split across workers, and the one building the API never saw that quantity defaults to 0. With `budget.maxTokensPerRun` at 2,000,000 and `budget.maxCostPerRunUsd` at $2, and no models pinned, Cascade Auto planned on GPT-6.1 Sol, did most of the building on GPT-5.6 Luna, and passed every hidden test.

## A vague business brief

The tasks above spell out what to build. Real requests often don't. This one asks for an expense tool for a small studio that "should behave like proper finance software", and nothing more. A hidden test of 27 checks then looks for what a careful engineer would add without being told: no expenses dated in the future, nobody approving their own claim, money kept exact, records that can't be lost.

| Run | Hidden checks (27) | Time | Cost |
|---|---|---|---|
| GPT-6.2 Sol, alone (2 runs) | Failed both | 57–58 s | $0.055–0.060 |
| GPT-6 Luna, alone (2 runs) | Failed both | 30–31 s | $0.003 |
| Cascade Auto before these changes (4 runs) | Failed all 4 | 807–1,126 s | $0.29–1.23 |
| Cascade Auto, 1.0, Thorough (2 runs) | **Passed all 27** in one run; fell short in the other | 708–719 s | $0.69–0.74 |

The difference comes from steps a Thorough run now takes before building and after it:

- it writes down the unstated requirements;
- it starts from built-in checklists for common kinds of work;
- a cheaper model drafts the plan and the strongest one reviews it;
- every worker sees the whole request;
- acceptance tests are written before the work and run after it.

Those runs also used about 40% fewer tokens than the earlier Cascade runs.

## What this shows

- **Correctness.** On every task here, Cascade now passes what the model passes on its own.
- **Quality.** Every passing solution changed only what the task needed. No tests were edited, nothing was hard-coded to the tests, and no scratch files were left behind. The code read as idiomatic, with clear names and error handling. On the sales report, Cascade's code was cleaner than the bare model's.
- **Where the request leaves things unsaid.** On the vague brief, the model alone missed rules a careful engineer would follow in every run. Cascade's Thorough runs are the only ones that met all of them, though not yet every time.
- **Speed and cost.** Cascade spends time and tokens on planning, review and checking. On single-agent tasks it takes about 1.8 to 1.9 times as long and uses 4 to 6 times the tokens. On a multi-part build, where the work is split across a planner, managers and workers, it takes 10 or more times as long. For a quick answer, choose **Quick** depth; for work that has to be right, **Thorough**.
- **Fixed since the runs above:** workers used to see only their own part of the plan, so a detail stated once in the request could be missed. Every manager and worker now sees the whole request next to its part.
