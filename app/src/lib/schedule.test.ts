import { describe, expect, it } from 'vitest';
import { inWords, toCron, whenOf } from './schedule.js';

describe('when a scheduled task runs', () => {
  it.each([
    ['0 * * * *', 'Every hour'], ['15 * * * *', 'Every hour, at 15 past'], ['0 9 * * *', 'Every day at 09:00'],
    ['5 18 * * 1-5', 'Monday to Friday at 18:05'], ['30 7 * * 1', 'Every Monday at 07:30'], ['0 0 * * 7', 'Every Sunday at 00:00'],
  ])('is told in words, and comes back the same: %s', (cron, words) => {
    expect(inWords(cron)).toBe(words);
    expect(toCron(whenOf(cron))).toBe(cron.replace(/7$/, '0'));
  });

  it.each(['*/10 * * * *', '0 9 1 * *', '0 9,17 * * *', '0 * * * 1', '61 9 * * *', '0 24 * * *', 'nonsense'])('is left as it stands where words would not say it: %s', (cron) => {
    expect(whenOf(cron)).toMatchObject({ every: 'other', cron });
    expect(inWords(cron)).toContain(cron);
    expect(toCron(whenOf(cron))).toBe(cron);
  });
});
