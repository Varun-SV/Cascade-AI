import type { TourStep } from '../types.js';

export const VIDEO_ID = ''; // populate after HyperFrames render

export const steps: TourStep[] = [
  {
    target: '.agent-graph',
    content: 'Those who work on your request, as they do it: the planner (T1) at the top, a manager (T2) for each part, and the workers (T3) who do it at the bottom.',
    placement: 'left',
  },
  {
    target: '.agent-graph',
    content: 'Each says how it stands: working, done, failed, skipped, waiting, or in need of your decision. Click one to read what it writes, and which model it works with.',
    placement: 'left',
  },
];

export const docs = `
# How Tiers Work

Cascade AI uses a three-tier agent architecture to decompose and execute complex tasks.

## The Three Tiers

### T1 — Administrator
The T1 Administrator receives your top-level goal and decomposes it into sections.
It supervises the overall task, aggregates results, and handles high-level decisions.

### T2 — Manager
Each T2 Manager is responsible for one section of the task. It further breaks
the section into concrete subtasks, dispatches them to T3 Workers, monitors
progress, and aggregates the results from its workers.

### T3 — Worker
T3 Workers are the "hands" — they execute individual subtasks (write code,
draft text, run analysis, call APIs) and return structured results to their T2 Manager.

## Cascade Auto Routing

When \`cascadeAuto: true\`, each T2 Manager independently selects the
benchmark-best model for its section type, and each T3 Worker independently selects
the best model for its subtask. This means:

- A coding section → routes to the model with the best code benchmark score
- A writing section → routes to the model with the best creative-writing score
- Two concurrent T3 workers can use two completely different models

## Escalation

If a T3 Worker encounters a decision requiring human input (e.g. overwriting a file,
incurring cost above a limit), it escalates to its T2 Manager, which escalates to T1,
and in the end you are asked, above the message box of its chat.
`;
