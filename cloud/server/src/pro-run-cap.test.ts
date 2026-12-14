import { afterEach, describe, expect, it } from 'vitest';
import { DEFAULT_PRO_MAX_CONCURRENT_RUNS, limitsForPlan, setProMaxConcurrentRuns } from './entitlements.js';
import { loadEnv } from './env.js';

const BASE = { PORT: '8787', SESSION_SECRET: 'x'.repeat(20), DATA_DIR: '/tmp/x', WEB_ORIGIN: 'http://localhost:5173', OAUTH_REDIRECT_BASE_URL: 'http://localhost:8787', MAX_COST_PER_RUN_USD: '1' };

afterEach(() => setProMaxConcurrentRuns(DEFAULT_PRO_MAX_CONCURRENT_RUNS));

describe('Pro runs at once (PRO_MAX_CONCURRENT_RUNS)', () => {
  it('is 3 unless the operator sets it, and changes Pro only', () => {
    expect(limitsForPlan('pro').maxConcurrentRuns).toBe(3);
    setProMaxConcurrentRuns(5);
    expect(limitsForPlan('pro').maxConcurrentRuns).toBe(5);
    expect(limitsForPlan('pro').dailyRuns).toBe(200);
    expect(limitsForPlan('free').maxConcurrentRuns).toBe(1);
    // A value that is not a whole number of at least 1 falls back to the default.
    setProMaxConcurrentRuns(0);
    expect(limitsForPlan('pro').maxConcurrentRuns).toBe(3);
  });

  it('reads a whole number from 1 to 20, and nothing at all when it is empty', () => {
    expect(loadEnv({ ...BASE, PRO_MAX_CONCURRENT_RUNS: '5' }).PRO_MAX_CONCURRENT_RUNS).toBe(5);
    expect(loadEnv({ ...BASE }).PRO_MAX_CONCURRENT_RUNS).toBeUndefined();
    expect(loadEnv({ ...BASE, PRO_MAX_CONCURRENT_RUNS: ' ' }).PRO_MAX_CONCURRENT_RUNS).toBeUndefined();
    for (const bad of ['0', '21', '2.5', 'three']) expect(() => loadEnv({ ...BASE, PRO_MAX_CONCURRENT_RUNS: bad }), bad).toThrow();
  });
});
