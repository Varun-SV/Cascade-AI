import { expect, it, vi } from 'vitest';
import type { ApprovalRequest } from '../../types.js';
import { ApprovalQueue, type ApprovalCard } from './approval-queue.js';

const request = (id: string, command: string): ApprovalRequest => ({
  id, tierId: 'worker', toolName: 'shell', input: { command }, description: 'Run', isDangerous: true,
  commandSummary: `Summary for ${id}`,
});
const yes = { approved: true, always: true };
const no = { approved: false, always: false };

function terminal() {
  let shown: ApprovalCard | null = null;
  const queue = new ApprovalQueue((card) => { shown = card; });
  return { queue, current: () => shown };
}

it('keeps parallel worker approvals paired with their own command and summary', () => {
  const { queue, current } = terminal();
  const first = request('one', 'rm -r build');
  const second = request('two', 'git push');
  const one = vi.fn(), two = vi.fn();
  queue.ask(first, one);
  const visible = current()!;
  queue.ask(second, two);
  expect(current()?.request).toEqual(first);
  expect(visible.decide(yes)).toBe(true);
  expect(one).toHaveBeenCalledWith(yes);
  expect(current()?.request).toEqual(second);
  expect(current()?.key).not.toBe(visible.key);
  expect(visible.decide(yes)).toBe(false);
  expect(two).not.toHaveBeenCalled();
  current()!.decide(no);
  expect(two).toHaveBeenCalledWith(no);
  expect(current()).toBeNull();
});

it('withdraws queued and visible calls without passing a stale answer to the next card, even with a reused id', () => {
  const { queue, current } = terminal();
  const visible = new AbortController(), waiting = new AbortController();
  const one = vi.fn(), two = vi.fn(), three = vi.fn();
  queue.ask(request('same', 'first'), one, visible.signal);
  const stale = current()!;
  queue.ask(request('other', 'second'), two, waiting.signal);
  queue.ask(request('same', 'third'), three);
  waiting.abort();
  expect(current()).toBe(stale);
  visible.abort();
  expect(one).toHaveBeenCalledWith(no);
  expect(two).toHaveBeenCalledWith(no);
  expect(current()?.request.input).toEqual({ command: 'third' });
  expect(stale.decide(yes)).toBe(false);
  expect(three).not.toHaveBeenCalled();
  current()!.decide(yes);
  expect(three).toHaveBeenCalledWith(yes);
  expect(one).toHaveBeenCalledTimes(1);
});

it('keeps MCP consent separate from command approvals and denies abandoned requests on shutdown', () => {
  const { queue, current } = terminal();
  const connect = vi.fn(), tool = vi.fn(), late = vi.fn();
  const mcp = { ...request('mcp-x', 'server'), tierId: 'MCP', toolName: 'mcp::x' };
  queue.ask(mcp, connect);
  queue.ask(request('tool', 'git push'), tool);
  queue.ask(request('late', 'git clean'), late, AbortSignal.abort());
  expect(late).toHaveBeenCalledWith(no);
  expect(current()?.request).toBe(mcp);
  current()!.decide(yes);
  expect(connect).toHaveBeenCalledWith(yes);
  const abandoned = current()!;
  queue.clear();
  expect(current()).toBeNull();
  expect(abandoned.decide(yes)).toBe(false);
  expect(tool).toHaveBeenCalledWith(no);
});
