import { afterEach, expect, it, vi } from 'vitest';
import type { ConfigManager } from '../../config/index.js';
import { askAboutHeldProviders, readAnswer } from './providers.js';

afterEach(() => { vi.restoreAllMocks(); });

it('takes only a clear answer: anything else leaves the question for next time', () => {
  expect(['a', ' Allow ', 'r', 'remove', '', 'y', 'all'].map(readAnswer)).toEqual(['allow', 'allow', 'remove', 'remove', 'later', 'later', 'later']);
});

it.each([['allow', [true]], ['remove', [false]], ['later', []]] as const)('passes on "%s"', async (said, answered) => {
  const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
  const calls: boolean[] = [];
  const cm = {
    getHeldProviders: () => [{ type: 'openai', baseUrl: 'https://models.example.com/v1', apiKey: 'sk-x' }],
    answerHeldProviders: async (accept: boolean) => { calls.push(accept); },
  } as unknown as ConfigManager;
  await askAboutHeldProviders(cm, async () => said);
  expect(calls).toEqual(answered);
  const shown = log.mock.calls.flat().join('\n');
  expect(shown).toContain('https://models.example.com/v1');
  expect(shown).not.toContain('sk-x');
});

it('asks nothing when nothing waits', async () => {
  const ask = vi.fn();
  await askAboutHeldProviders({ getHeldProviders: () => [] } as unknown as ConfigManager, ask);
  expect(ask).not.toHaveBeenCalled();
});
