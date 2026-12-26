import { describe, expect, it } from 'vitest';
import { copilotErrorFrom } from './errors.js';

describe('what a Copilot error is told as', () => {
  it.each([
    ['an outage', { errorType: 'capacity', statusCode: 503, message: 'No models are available right now' }, 'unavailable', 503],
    ['an outage with nothing but its status', { statusCode: 503, message: 'No models are available right now' }, 'unavailable', 503],
    ['too many requests', { errorType: 'rate_limit', statusCode: 429, message: 'No models are available right now' }, 'rate_limit', 429],
    ['too much text', { errorType: 'context_limit', message: 'No models are available for this length' }, 'context_limit', undefined],
    ['a used-up plan', { errorType: 'quota', statusCode: 402, message: 'No models are available' }, 'usage_limit', 402],
    ['no category, and it may pass', { errorType: 'query', message: 'No models are available right now' }, 'failed', undefined],
    ['an account without any model', { errorType: 'query', message: 'Execution failed: model resolution leaf failed: Auto is unavailable for this account; choose a concrete model' }, 'not_eligible', undefined],
    ['an account without any model, in other words', { errorType: 'query', message: 'No models are available, please check your Copilot policies and subscription.' }, 'not_eligible', undefined],
  ])('goes by what GitHub says it is before its wording: %s', (_what, said, kind, status) => {
    const error = copilotErrorFrom(said);
    expect([error.kind, error.status]).toEqual([kind, status]);
    expect(error.message).toContain(said.message);
  });
});
