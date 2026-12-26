# Benchmarks, December 2026

Cascade against the same model on its own: seven everyday jobs, and 42 bugs from SWE-bench Verified ([below](#swe-bench-verified)). This folder has all that is needed to check the numbers, or to do it again.

## Seven everyday jobs

| | |
|---|---|
| [`results.json`](results.json) | Every run: what it missed, cost, time, tokens, number of model calls. The three runs that were replaced are in it too. |
| [`jobs/`](jobs) | For each job the request, word for word, the files that came with it, and the check. |
| [`run/`](run) | How both sides were run. `python3 run/run.py dues:alone` does one again and checks it. `python3 run/run.py --closed` checks, without a key, that a run is closed off. |
| [`SHA256SUMS`](SHA256SUMS) | Checksums of the jobs, with the checks as they are now. |

### What was compared

- **The model:** `gpt-6.2-sol` through OpenAI's Responses API, on both sides. Costs are at its list price ($2 for a million tokens in, $0.10 where they were cached, $10 out).
- **Cascade:** commit [`19f69415`](https://github.com/Varun-SV/Cascade-AI/commit/19f69415111320ab15933a04c3472fc9ab96b513) (main after #490, before #493), at Auto depth, with that model for every agent ([`run/cascade.mjs`](run/cascade.mjs)).
- **The model alone:** three tools (a shell, reading a file, writing a file) in a plain loop, told to go on until the task is done and it has checked it ([`run/alone.mjs`](run/alone.mjs)).
- **Each run** had a container of its own (`python:3.12` with Node 22) and nothing but the request and its files. The only way out was OpenAI's API. The key was not in there: it was put in on the way. The machine that Docker ran on was not shut off from them. Nothing was stopped for its cost.
- **To do it again:** the runner here does the same with a second container, [`run/broker.py`](run/broker.py), that holds the key and lets through what the two runners ask OpenAI for, and nothing else. Neither can they reach the machine that Docker runs on: Docker's `--internal` alone leaves that open, so the network is an isolated one (Docker 28 or later), and a listener on the machine is tried before every run. If it can be reached, nothing starts. A model's commands see a pass that is good for that one run. They can still use up tokens with it, so set a limit at OpenAI.

### How the results were checked

Each job has a program, `check.py`, that uses what came out: it calls the module, asks the web service, reads the files. It looks for what the request says, and for what a careful person would think of without being told, such as no wages for hours that lie in the future. It got a copy of the folder, without a network, after the run was over. Neither side was told that there is such a check.

### How far Cascade was kept from these jobs

- The jobs and their checks were written, and their checksums taken, on 25 December at 21:19 UTC, before either side had run them.
- Cascade was still being worked on then, with other jobs. It ran these for the first time on 26 December: all 21 runs on the commit above, and nothing about it was changed for them.
- **What is not perfect about that:** the model alone ran on the 25th, so we knew what it had missed while we were still working on Cascade. And the jobs are ours: we also chose what is checked.

### What was corrected

1. **Three checks were unfair.** They failed right answers in the first runs of the model alone: a moment in the class trip's programme may have no end, lunch may follow at once where the class already is, and a wage of 0.00 is allowed. They were corrected before Cascade had run any of these jobs, and all runs on both sides are counted with the corrected checks.
2. **Three runs of the model alone were replaced.** It had been told that it works "in a folder", but not that its files belong there. In two runs of the class trip it wrote them elsewhere, which counted as everything missed. A sentence was added, and the three runs of that job were made again. That was in the model's favour. The other 18 runs of the model alone were made without the sentence; all their files were in the right place.
3. **Five more checks were unfair**, which we only found when all 42 runs were done and we had seen the results. A reviewer pointed at the first; then we read every recorded miss ourselves, on both sides. In each case the work did what the check is called, and failed on how it was put:
   - *What the money covers* (trip) only looked for the words "pocket money". All three letters of the model alone say what the price includes. None of Cascade's do, so these still count as missed. The name of this check said "does and does not cover" before.
   - *Nothing overlaps* (trip) failed a night that is written as one line, from 21:30 to 07:00.
   - *Time between one place and the next* (trip) took the way from lunch to the museum for lunch.
   - *The grant and the member who may have paid* (dues) only looked for the names. Two reports of the model alone say it with the line in the bank's file and the member's number. One of them calls the grant "non-fee income", which we let count. A report of Cascade doesn't say whose payment it is, and still counts as missed.
   - *Its own tests pass* (links, and in the same way dues) also asked for a number of tests, which nobody had been told. Four tests that pass are enough now, and the same goes for the other jobs, where it changes nothing.

   This took the model alone from 8 to 14 runs with nothing missed, and from 16 to 9 missed checks. Cascade stays at 16 runs, and goes from 7 to 6 missed checks. `missedAtFirst` in `results.json` is what a run was said to have missed before.

4. **Four things in the checks themselves**, found in the last reviews, which changed no result: *nobody works twice at the same time* (hours) also asked that `fix` gives nothing back. *No short link that the service itself hides* (links) asked twice, and let a service pass that took the code the first time. *A page at most* (trip) also asked for 120 words or more. A test with several threads could have waited for ever if one of them failed early.

No other run was left out, on either side. We looked for right answers that had been failed. We did not go through everything that passed in the same way, except where a check goes by words.

### What it shows, and what it doesn't

Cascade missed nothing in 16 of 21 runs, the model alone in 14 of 21. Job by job, Cascade had more such runs in three of the seven, as many in two, and fewer in two. That is close, at five to six times the cost.

The 42 runs are repeats of only seven jobs, chosen by us, on one model. They describe these jobs. How large the difference would be on others, they can't say.

## SWE-bench Verified

One known bug in an open-source project, described as it was reported. Hidden tests decide whether it is fixed. Run on 26 December 2026, with the same model, the same Cascade and the same two runners as above, in SWE-bench's own containers without a network but for OpenAI's API.

| 42 tasks, once each | Cascade | Model alone |
|---|---|---|
| Fixed | 34 | 36 |
| Cost of a task, on average | $0.13 | $0.04 |
| Time of a task, on average | 78 s | 38 s |

- **The tasks:** 50 were drawn at random from all 500 (`random.Random(20261225).sample(sorted(ids), 50)`). The first five were used while Cascade was being worked on, so they don't count. Of the other 45, three were left out before either side ran, because the official solution doesn't pass the official tests on our machine: `sphinx-8475`, `sphinx-8269` and `requests-2931`.
- **Graded** with SWE-bench's own program, version 5.0.2. A side that failed was not run again.
- **They differ in two tasks:** `django-16502` and `sphinx-7590` were fixed by the model alone and not by Cascade. None the other way round. Two tasks out of 42, run once, are too few to say that the model alone is better at this. They do show that Cascade isn't, and it costs three times as much.
- **To check it:** [`swe-bench/results.json`](swe-bench/results.json) has every result, and `predictions-cascade.jsonl` and `predictions-alone.jsonl` beside it have the fixes in SWE-bench's format: `python -m swebench.harness.run_evaluation --dataset_name princeton-nlp/SWE-bench_Verified --predictions_path predictions-cascade.jsonl --run_id check`.
