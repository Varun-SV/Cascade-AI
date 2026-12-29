import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MemoryStore } from '../memory/store.js';
import type { ScheduledTask } from '../types.js';
import { TaskScheduler } from './index.js';

describe('a scheduled task', () => {
  const here = process.env['TZ'];
  beforeEach(() => { process.env['TZ'] = 'Asia/Kolkata'; });
  afterEach(() => { vi.useRealTimers(); if (here === undefined) delete process.env['TZ']; else process.env['TZ'] = here; });

  it('runs by the clock of the computer it is on', async () => {
    vi.useFakeTimers();
    const task: ScheduledTask = { id: 't', name: 'Morning', cronExpression: '0 9 * * *', prompt: 'Look', createdAt: '', enabled: true };
    const ran: string[] = [];
    const store = { saveScheduledTask: () => {}, listScheduledTasks: () => [task] } as unknown as MemoryStore;
    const scheduler = new TaskScheduler(store, async () => { ran.push(new Date().toISOString().slice(11, 16)); });
    vi.setSystemTime(new Date('2026-12-28T00:00:00Z')); // half past five in the morning there
    scheduler.start();
    await vi.advanceTimersByTimeAsync(24 * 3_600_000);
    scheduler.stop();
    // Nine o'clock there.
    expect(ran).toEqual(['03:30']);
  });
});
