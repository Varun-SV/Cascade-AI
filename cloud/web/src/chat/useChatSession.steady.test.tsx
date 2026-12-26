// A message keeps its place on the page while the ids under it change: from the words being written, to
// the finished answer, to the saved one. Taken for new ones, the question and the answer stood there two
// and three times while the old ones faded out, after every message.
import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Socket } from 'socket.io-client';
import { useChatSession, type ChatMessage } from './useChatSession.js';
import { keyOf } from './steadyKeys.js';
import { selectBranch } from '../lib/api.js';

interface Row { id: string; role: 'user' | 'assistant'; content: string }
const saved: Record<string, Row[]> = {};
vi.mock('../lib/api.js', () => ({
  getMessages: vi.fn(async (cid: string) => ({ messages: saved[cid] ?? [] })),
  fetchFeedback: vi.fn(async () => ({ feedback: {} })),
  selectBranch: vi.fn(async () => ({ messages: [] })),
  deleteMessage: vi.fn(async () => ({ messages: [] })),
}));
vi.mock('../lib/prefs.js', async (orig) => ({ ...(await orig<typeof import('../lib/prefs.js')>()), localModelEnabled: () => false }));

function page(conversationId?: string) {
  const handlers = new Map<string, Set<(p: unknown) => void>>();
  const runs: Array<{ runId: string; ack: (a: unknown) => void }> = [];
  const socket = {
    connected: true,
    on(event: string, h: (p: unknown) => void) { handlers.set(event, (handlers.get(event) ?? new Set()).add(h)); return this; },
    off(event: string, h: (p: unknown) => void) { handlers.get(event)?.delete(h); return this; },
    connect() { return this; },
    emit(event: string, payload: { runId: string }, ack: (a: unknown) => void) { if (event === 'chat:run') runs.push({ runId: payload.runId, ack }); return this; },
  } as unknown as Socket;
  // Every list that was on screen, in order: the ones in between are what flashes.
  const seen: ChatMessage[][] = [];
  const view = renderHook(() => { const chat = useChatSession(socket, [], 'general', undefined, conversationId); if (seen.at(-1) !== chat.messages) seen.push(chat.messages); return chat; });
  const fire = (event: string, payload: unknown) => act(() => { for (const h of [...(handlers.get(event) ?? [])]) h(payload); });
  const now = () => view.result.current;
  return {
    now, fire, runs, keys: () => now().messages.map(keyOf),
    /** Asks, has it answered in two pieces, and lets the saved messages take over. */
    async ask(prompt: string, cid: string, answer: string, rows: Row[]) {
      const from = seen.length;
      act(() => { now().send({ prompt }); });
      await waitFor(() => expect(now().messages.at(-1)?.content).toBe(prompt));
      const run = runs.at(-1)!;
      fire('stream:token', { text: answer.slice(0, 4), conversationId: cid, runId: run.runId });
      fire('stream:token', { text: answer.slice(4), conversationId: cid, runId: run.runId });
      saved[cid] = rows;
      act(() => { run.ack({ conversationId: cid, output: answer }); });
      await waitFor(() => expect(now().messages.map((m) => m.id)).toEqual(rows.map((r) => r.id)));
      return seen.slice(from);
    },
    open: (cid: string) => act(() => { now().setConversationId(cid); now().loadMessages(saved[cid] as never); }),
  };
}

const u = (n: number, content: string): Row => ({ id: `u${n}`, role: 'user', content });
const a = (n: number, content: string): Row => ({ id: `a${n}`, role: 'assistant', content });
/** At every moment each question and each answer was there once: nobody new came in for one that was there. */
const everKeys = (lists: ChatMessage[][]): string[] => [...new Set(lists.flatMap((list) => list.map(keyOf)))];

beforeEach(() => { for (const cid of Object.keys(saved)) delete saved[cid]; });

describe('a message on the page', () => {
  it('stays the same one from the first word to the saved answer, in a new chat and in the next turns', async () => {
    const p = page();
    const first = await p.ask('Hello', 'c1', 'Hi there.', [u(1, 'Hello'), a(1, 'Hi there.')]);
    expect(first.some((list) => list.at(-1)?.streaming)).toBe(true);
    const keys = p.keys();
    expect(keys).toHaveLength(2);
    expect(everKeys(first)).toEqual(keys);
    // The one before stays too, and the next answer is another one, though both were called "streaming".
    const second = await p.ask('And again', 'c1', 'Hi there.', [u(1, 'Hello'), a(1, 'Hi there.'), u(2, 'And again'), a(2, 'Hi there.')]);
    expect(p.keys().slice(0, 2)).toEqual(keys);
    expect(new Set(p.keys()).size).toBe(4);
    expect(everKeys(second).sort()).toEqual([...p.keys()].sort());
  });

  it('stays when the server puts the answer differently than it was streamed', async () => {
    const p = page();
    const lists = await p.ask('Hello', 'c1', 'Hi there.', [u(1, 'Hello'), a(1, 'Hi there.\n\n*Stopped here.*')]);
    expect(everKeys(lists)).toEqual(p.keys());
  });

  it('stays for a page that was cut off and only gets the saved answer', async () => {
    saved['c1'] = [u(1, 'Hello')];
    const p = page();
    p.open('c1');
    p.fire('run:resumed', { active: 1, finished: [], active_conversations: ['c1'], active_runs: [{ runId: 'r1', conversationId: 'c1' }] });
    p.fire('run:progress', { runId: 'r1', conversationId: 'c1', agents: [], thinking: [], text: 'Hi the' });
    const keys = p.keys();
    expect(keys).toHaveLength(2);
    saved['c1'] = [u(1, 'Hello'), a(1, 'Hi there.')];
    p.fire('session:complete', { runId: 'r1', conversationId: 'c1' });
    await waitFor(() => expect(p.now().messages.at(-1)?.id).toBe('a1'));
    expect(p.keys()).toEqual(keys);
  });

  it('is another one for another version of the answer, and in another chat, whatever they say', async () => {
    const p = page();
    await p.ask('Hello', 'c1', 'Hi there.', [u(1, 'Hello'), a(1, 'Hi there.')]);
    const [question, answer] = p.keys();
    vi.mocked(selectBranch).mockResolvedValueOnce({ messages: [u(1, 'Hello'), a(9, 'Hi there.')] } as never);
    await act(async () => { await p.now().selectSibling('a9'); });
    expect(p.keys()[0]).toBe(question);
    expect(p.keys()[1]).not.toBe(answer);

    // Left while it was still being written.
    act(() => { p.now().send({ prompt: 'More' }); });
    await waitFor(() => expect(p.runs).toHaveLength(2));
    p.fire('stream:token', { text: 'Well', conversationId: 'c1', runId: p.runs[1]!.runId });
    const here = p.keys();
    expect(here).toHaveLength(4);
    saved['c2'] = [u(5, 'Hello'), a(5, 'Hi there.'), u(6, 'More'), a(6, 'Well, yes.')];
    p.open('c2');
    expect(p.keys().filter((key) => here.includes(key))).toEqual([]);
  });
});
