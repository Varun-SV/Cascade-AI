import type { TourStep } from '../types.js';

export const VIDEO_ID = ''; // populate after HyperFrames render

export const steps: TourStep[] = [
  {
    target: '.cx-main',
    content: 'What you have spent, by day, model and tier. In a chat, the cost so far is at the top right, and each answer says what it took.',
    placement: 'bottom',
  },
];

export const docs = `
# Cost & Analytics

## Session Cost

The cost so far is at the top right of the chat, and the line above an answer says what
that run took. Click that line for what each part of the work cost. Cascade counts both
input and output tokens of every call.

## Limits

Settings, Budget has three: for a run, for a chat and for a day. A run plans within the least of
them. When most of it is used, no new work is begun, and the rest pays for writing the answer from
what is done. What costs nothing, a model on your computer or a plan you pay for elsewhere, is not
held up.

## Cascade Auto Cost Impact

Cascade Auto often _reduces_ cost because it routes simple subtasks to cheaper
models (e.g. Haiku or GPT-4o Mini) rather than using a premium model for everything.
Complex coding or analysis subtasks still route to a capable model, but routine
text generation goes to the cheapest appropriate option.

## Why It Cost That

Click the cost at the top right of a chat: it shows how the last run was split up, which
models did it, and what each tier cost.

## Tips for Cost Control

- Use **Cascade Auto** — it routes cheaper models to simple subtasks automatically.
- Set a **limit** in Settings, Budget before you let it try things out.
- Use the **Code view** with Monaco to review agent-generated code before accepting it.
- Prefer specific, scoped task prompts — vague prompts lead to more rounds of iteration.
`;
