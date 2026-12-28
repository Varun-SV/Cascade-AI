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

## Budget Limits

Set \`maxCostUsd\` in your Cascade config to cap spending per session. When
the limit is hit, Cascade pauses and escalates to you for approval before continuing.

\`\`\`json
{
  "maxCostUsd": 2.00,
  "cascadeAuto": true
}
\`\`\`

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
- Set a **budget limit** for exploratory or experimental tasks.
- Use the **Code view** with Monaco to review agent-generated code before accepting it.
- Prefer specific, scoped task prompts — vague prompts lead to more rounds of iteration.
`;
