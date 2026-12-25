import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clientId, leaveRunBehind } from './client-id.js';

/** Another tab: its own session storage, the same local one. */
const newTab = () => sessionStorage.clear();

beforeEach(() => { sessionStorage.clear(); localStorage.clear(); });
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe('this tab\'s identity', () => {
  it('stays the same through a refresh, and is each tab\'s own', () => {
    const mine = clientId();
    expect(mine).toBeTruthy();
    expect(clientId()).toBe(mine);
    newTab();
    expect(clientId()).not.toBe(mine);
  });

  it('goes to the next tab when this one closes with a run going, once', () => {
    const mine = clientId();
    leaveRunBehind();
    newTab();
    expect(clientId()).toBe(mine);
    newTab();
    expect(clientId()).not.toBe(mine);
  });

  it('is not given away by a refresh', () => {
    const mine = clientId();
    leaveRunBehind();
    expect(clientId()).toBe(mine);
    newTab();
    expect(clientId()).not.toBe(mine);
  });

  it('is not taken up once the server has let such a run go', () => {
    vi.useFakeTimers();
    const mine = clientId();
    leaveRunBehind();
    vi.advanceTimersByTime(16 * 60_000);
    newTab();
    expect(clientId()).not.toBe(mine);
  });

  it('is a fresh one where what was left cannot be read', () => {
    localStorage.setItem('cascade.leftRun', '{"id":');
    expect(clientId()).toBeTruthy();
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('blocked'); });
    expect(() => leaveRunBehind()).not.toThrow();
  });

  it('is there also where only this tab\'s own storage works', () => {
    const removed = vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => { throw new Error('blocked'); });
    expect(clientId()).toBeTruthy();
    removed.mockRestore();
  });
});
