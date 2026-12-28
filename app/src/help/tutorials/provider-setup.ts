import type { TourStep } from '../types.js';

export const VIDEO_ID = ''; // populate after HyperFrames render

export const steps: TourStep[] = [
  {
    target: '.cx-side',
    content: 'Open Settings, at the foot of the sidebar, to add your API keys or sign in to a plan you have.',
    placement: 'right',
  },
  {
    target: '.model-picker',
    content: 'Choose the model for a chat here. With Auto, Cascade picks one for each part of the work.',
    placement: 'top',
  },
];

export const docs = `
# Provider Setup

Cascade AI supports multiple LLM providers. You can configure them in Settings.

## Supported Providers

- With an API key: Anthropic, OpenAI, Google Gemini, Azure OpenAI, and any endpoint that speaks OpenAI's API.
- By signing in: OpenRouter (it has free models), your ChatGPT plan, your GitHub Copilot plan.
- On your own computer: Ollama, and models as .gguf files.

## Adding an API Key

1. Open **Settings**, at the foot of the sidebar.
2. Go to **Providers**.
3. Enter your API key for each provider you want to enable.
4. Click **Save**.

## Cascade Auto Mode

When \`cascadeAuto: true\` is set in your config, Cascade automatically routes each
T2 and T3 agent to the best-fit model for its task type (coding, writing, analysis, etc.).
You don't need to pick a model manually — just configure at least one provider.

## Fallback Behaviour

If a provider API call fails, Cascade falls back to the next configured provider
automatically. Set \`fallbackOrder\` in your config to control the priority.
`;
