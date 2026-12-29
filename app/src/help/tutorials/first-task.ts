import type { TourStep } from '../types.js';

export const VIDEO_ID = ''; // populate after HyperFrames render

export const steps: TourStep[] = [
  {
    target: '.task-input-bar',
    content: 'Say here what you want done. Be specific: "Build a REST API with Express that manages a to-do list" works better than "Make an app". Enter sends it.',
    placement: 'top',
  },
  {
    target: '.task-input-bar',
    content: 'Under Options you choose how much of the organization works on it (Depth) and how long its models think. Auto decides for you.',
    placement: 'top',
  },
  {
    target: '.cx-side',
    content: 'Your chats are here by project: the folder they work in. A run that is going on shows at the foot, and can be stopped from any view.',
    placement: 'right',
  },
  {
    target: '.agent-graph',
    content: 'When several agents work on it, they show beside the chat: the planner first, then managers, then workers. Click one to read what it thinks and writes.',
    placement: 'left',
  },
  {
    target: '.run-cost',
    content: 'What it has cost. Click it to see how the last run was done, and why. Limits are set in Settings, under Budget.',
    placement: 'bottom',
  },
];

export const docs = `
# Running Your First Task

## Quick Start

1. Choose **New chat**. It works in the project that is open: its folder is named above the message box.
2. Say what you want done, and press **Enter**. Shift+Enter begins a new line.
3. While it works you can say more: a change goes into the run, something new goes after it.

## Writing Effective Task Prompts

| Works Well | Too Vague |
|-----------|-----------|
| "Refactor the auth module to use JWT, add refresh token rotation, write tests" | "Fix auth" |
| "Write a blog post about Cascade Auto routing, 600 words, technical audience" | "Write something" |
| "Analyse sales_q2.csv, find top 10 products by margin, output a markdown table" | "Analyse the data" |

## Watching it work

When several agents work on your request, they show beside the chat. Each has a word and a mark for how it stands:
**Working**, **Done**, **Failed**, **Needs a decision**, **Skipped** (what it builds on did not work out) or **Waiting**.

Click one to read what it thinks and writes, and which model it works with. The button at the top right of the chat
shows and hides them.

## When it asks you

A run that needs you asks above the message box: whether a tool may be used, whether its plan is right, or how to go on
with a part that stopped. If you are in another view or another chat, it asks in the corner of the window.

**Allow once** allows only what is shown. **Allow … for this run** allows every further use of that tool until the run is over.
`;
