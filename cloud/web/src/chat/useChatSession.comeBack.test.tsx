// A page that comes back to a run (refreshed, or its connection dropped) shows the work so far:
// the agents, their thinking, the line under the question and the words written, then goes on.
import { act, renderHook, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { Socket } from 'socket.io-client';
import { useChatSession } from './useChatSession.js';
import { deleteMessage, getMessages, selectBranch } from '../lib/api.js';

const QUESTION = { id: 'm1', role: 'user', content: 'Write a novel' };
const PERSISTED: Record<string, unknown[]> = { novel: [QUESTION], other: [{ id: 'o1', role: 'user', content: 'Hi' }] };
vi.mock('../lib/api.js', () => ({
  getMessages: vi.fn(async (cid: string) => ({ messages: PERSISTED[cid] ?? [] })),
  fetchFeedback: vi.fn(async () => ({ feedback: {} })),
  selectBranch: vi.fn(async () => ({ messages: [] })),
  deleteMessage: vi.fn(async () => ({ messages: [] })),
}));

function page() {
  const handlers = new Map<string, Set<(p: unknown) => void>>();
  const started: string[] = [];
  const socket = {
    connected: true,
    on(event: string, h: (p: unknown) => void) { handlers.set(event, (handlers.get(event) ?? new Set()).add(h)); return this; },
    off(event: string, h: (p: unknown) => void) { handlers.get(event)?.delete(h); return this; },
    emit(event: string, payload: { runId?: string }) { if (event === 'chat:run') started.push(payload.runId!); return this; },
  } as unknown as Socket;
  const view = renderHook(() => useChatSession(socket, [], 'general'));
  const fire = (event: string, payload: unknown) => act(() => { for (const h of [...(handlers.get(event) ?? [])]) h(payload); });
  /** What App does when a chat is opened. */
  const open = (id: string, messages: unknown[]) => act(() => { view.result.current.setConversationId(id); view.result.current.loadMessages(messages as never); });
  return { view, fire, open, started, now: () => view.result.current, said: () => view.result.current.messages.map((m) => [m.role, m.content]) };
}

const RUN = { runId: 'r1', conversationId: 'novel' };
const resumed = (...runs: Array<{ runId: string; conversationId: string }>) => ({ active: runs.length, finished: [], active_conversations: runs.map((r) => r.conversationId), active_runs: runs });
const SO_FAR = {
  ...RUN,
  agents: [
    { ...RUN, tierId: 't1', role: 'T1', label: 'Administrator', status: 'ACTIVE', model: 'openai:big' },
    { ...RUN, tierId: 't2-a', role: 'T2', label: 'Characters', status: 'COMPLETED' },
    { ...RUN, tierId: 't3-b', role: 'T3', label: 'Write the chapters', status: 'ACTIVE', currentAction: 'Drafting chapter two' },
  ],
  last: { ...RUN, tierId: 't3-b', role: 'T3', label: 'Write the chapters', status: 'ACTIVE', currentAction: 'Drafting chapter two' },
  thinking: [{ tierId: 't3-b', role: 'T3', call: 0, text: 'The harbour should ' }],
};

describe('a page that comes back to a run', () => {
  it('shows who is at work, on what and what they think, and goes on from there', () => {
    const p = page();
    p.open('novel', [QUESTION]);
    p.fire('run:resumed', resumed(RUN));
    p.fire('run:progress', SO_FAR);
    expect(p.now().busyHere).toBe(true);
    expect(p.now().status).toBe('Drafting chapter two…');
    expect(p.now().activity.map((n) => [n.label, n.status])).toEqual([['Administrator', 'ACTIVE'], ['Characters', 'COMPLETED'], ['Write the chapters', 'ACTIVE']]);
    p.fire('tier:thinking', { ...RUN, tierId: 't3-b', call: 0, text: 'feel lonely', done: false });
    expect(p.now().activity[2]!.thinking).toBe('The harbour should feel lonely');
  });

  it('shows the words written so far, whichever comes first, the words or the chat, and adds the next to them', () => {
    const p = page();
    p.fire('run:resumed', resumed(RUN));
    p.fire('run:progress', { ...SO_FAR, last: undefined, text: 'Chapter one. The rain' });
    p.open('novel', [QUESTION]);
    expect(p.said()).toEqual([['user', 'Write a novel'], ['assistant', 'Chapter one. The rain']]);
    expect(p.now().status).toBeNull();
    p.fire('stream:token', { ...RUN, text: ' had not stopped' });
    expect(p.said().at(-1)).toEqual(['assistant', 'Chapter one. The rain had not stopped']);
  });

  it('doubles nothing on a page that never left, and brings its thinking up to date', () => {
    const p = page();
    p.open('novel', [QUESTION]);
    p.fire('run:resumed', resumed(RUN));
    p.fire('stream:token', { ...RUN, text: 'Chapter one.' });
    p.fire('tier:status', SO_FAR.agents[2]);
    p.fire('tier:thinking', { ...RUN, tierId: 't3-b', call: 0, text: 'Who is in it?', done: true });
    p.fire('tier:thinking', { ...RUN, tierId: 't3-b', call: 1, text: 'A long start. The harbour in winter should ', done: false });
    p.fire('run:resumed', resumed(RUN));
    // The server has let go of the first call by now, and of the start of the second; this page missed its latest words.
    p.fire('run:progress', { ...SO_FAR, last: undefined, text: 'Chapter one. The rain', thinking: [{ tierId: 't3-b', role: 'T3', call: 1, text: '…The harbour in winter should be cold and ' }] });
    expect(p.said()).toEqual([['user', 'Write a novel'], ['assistant', 'Chapter one. The rain']]);
    expect(p.now().activity.map((n) => n.tierId).sort()).toEqual(['t1', 't2-a', 't3-b']);
    const thought = () => p.now().activity.find((n) => n.tierId === 't3-b')!.thinking;
    expect(thought()).toBe('Who is in it?\n\nA long start. The harbour in winter should be cold and');
    p.fire('tier:thinking', { ...RUN, tierId: 't3-b', call: 1, text: 'feel lonely', done: false });
    expect(thought()).toBe('Who is in it?\n\nA long start. The harbour in winter should be cold and feel lonely');
    // Away for so long that the server no longer has where this page left off: the gap shows.
    p.fire('run:progress', { ...SO_FAR, thinking: [{ tierId: 't3-b', role: 'T3', call: 1, text: '…so the captain leaves' }] });
    expect(thought()).toBe('Who is in it?\n\nA long start. The harbour in winter should be cold and feel lonely…so the captain leaves');
  });

  it('takes the server\'s word for thinking it still has whole', () => {
    const p = page();
    p.open('novel', [QUESTION]);
    p.fire('run:resumed', resumed(RUN));
    // A page that lost a piece in the middle: longer or not, the whole of it is right.
    p.fire('tier:thinking', { ...RUN, tierId: 't3-b', call: 0, text: 'The harbour lonely, lonely, lonely', done: false });
    p.fire('run:progress', { ...SO_FAR, thinking: [{ tierId: 't3-b', role: 'T3', call: 0, text: 'The harbour feels lonely' }] });
    expect(p.now().activity.find((n) => n.tierId === 't3-b')!.thinking).toBe('The harbour feels lonely');
  });

  it('keeps an answer being written out of a new chat', () => {
    const p = page();
    p.open('novel', [QUESTION]);
    act(() => { p.now().send({ prompt: 'And a sequel' }); });
    p.fire('stream:token', { conversationId: 'novel', runId: p.started[0], text: 'Chapter one.' });
    expect(p.said().at(-1)).toEqual(['assistant', 'Chapter one.']);
    // As App does it for New chat.
    act(() => { p.now().setConversationId(undefined); p.now().loadMessages([]); });
    expect(p.said()).toEqual([]);
  });

  it('keeps each chat\'s work with that chat', () => {
    const p = page();
    const other = { runId: 'r2', conversationId: 'other' };
    p.open('other', PERSISTED['other']!);
    p.fire('run:resumed', resumed(RUN, other));
    p.fire('run:progress', { ...SO_FAR, text: 'Chapter one.' });
    p.fire('run:progress', { ...other, agents: [], thinking: [] });
    expect(p.said()).toEqual([['user', 'Hi']]);
    expect(p.now().activity).toEqual([]);
    p.open('novel', [QUESTION]);
    expect(p.said()).toEqual([['user', 'Write a novel'], ['assistant', 'Chapter one.']]);
    expect(p.now().activity).toHaveLength(3);
  });

  it('says that a chat was compacted in that chat alone', () => {
    const p = page();
    const other = { runId: 'r2', conversationId: 'other' };
    p.open('other', PERSISTED['other']!);
    p.fire('run:resumed', resumed(RUN, other));
    p.fire('context:compacted', { ...RUN, kind: 'input', chunks: 3 }); // said again by the server, for a page that was away
    expect(p.now().compactionNotice).toBeNull();
    p.open('novel', [QUESTION]);
    expect(p.now().compactionNotice).toMatch(/into 3 chunks/);
    p.open('other', PERSISTED['other']!);
    expect(p.now().compactionNotice).toBeNull();
  });

  it('ends with the saved answer, once', async () => {
    const p = page();
    p.open('novel', [QUESTION]);
    p.fire('run:resumed', resumed(RUN));
    p.fire('run:progress', { ...SO_FAR, text: 'Chapter one.' });
    PERSISTED['novel'] = [QUESTION, { id: 'm2', role: 'assistant', content: 'Chapter one. The end.' }];
    let arrive!: () => void;
    vi.mocked(getMessages).mockImplementationOnce(() => new Promise((r) => { arrive = () => r({ messages: PERSISTED['novel'] } as never); }));
    p.fire('session:complete', RUN);
    // The words stay on screen until the saved answer takes their place.
    expect(p.said()).toEqual([['user', 'Write a novel'], ['assistant', 'Chapter one.']]);
    arrive();
    await waitFor(() => expect(p.said()).toEqual([['user', 'Write a novel'], ['assistant', 'Chapter one. The end.']]));
    expect(p.now().busyHere).toBe(false);
    // And opened again later, the words it streamed are not added to it.
    p.open('other', PERSISTED['other']!);
    p.open('novel', PERSISTED['novel']);
    expect(p.said()).toHaveLength(2);
  });

  it('keeps an answer that was saved while its chat was still being opened, whichever read arrives last', async () => {
    const saved = [QUESTION, { id: 'm2', role: 'assistant', content: 'The end.' }];
    for (const order of [['opening', 'ending'], ['ending', 'opening']] as const) {
      const p = page();
      const arrive: Partial<Record<'opening' | 'ending', () => void>> = {};
      vi.mocked(getMessages).mockImplementationOnce(() => new Promise((r) => { arrive.opening = () => r({ messages: [QUESTION] } as never); }))
        .mockImplementationOnce(() => new Promise((r) => { arrive.ending = () => r({ messages: saved } as never); }));
      p.fire('run:resumed', resumed(RUN));
      // As App opens a chat.
      void p.now().readTranscript('novel').then(({ messages, asked }) => act(() => { p.now().setConversationId('novel'); p.now().loadMessages(messages as never, asked); }));
      p.fire('session:complete', RUN); // read again, for the answer
      for (const which of order) await act(async () => { arrive[which]!(); await new Promise((r) => setTimeout(r, 0)); });
      expect(p.said(), order.join(' then ')).toEqual([['user', 'Write a novel'], ['assistant', 'The end.']]);
      p.view.unmount();
    }
  });

  it('does not keep the next chat out, though the one being left is read again while that loads', async () => {
    const p = page();
    p.open('novel', [QUESTION]);
    p.fire('run:resumed', resumed(RUN));
    let arrive!: () => void;
    vi.mocked(getMessages).mockImplementationOnce(() => new Promise((r) => { arrive = () => r({ messages: PERSISTED['other'] } as never); }));
    void p.now().readTranscript('other').then(({ messages, asked }) => act(() => { p.now().setConversationId('other'); p.now().loadMessages(messages as never, asked); }));
    vi.mocked(getMessages).mockResolvedValueOnce({ messages: [QUESTION, { id: 'm2', role: 'assistant', content: 'The end.' }] } as never);
    p.fire('session:complete', RUN); // asked for later, and here first
    await waitFor(() => expect(p.said().at(-1)).toEqual(['assistant', 'The end.']));
    await act(async () => { arrive(); await new Promise((r) => setTimeout(r, 0)); });
    expect([p.now().conversationId, p.said()]).toEqual(['other', [['user', 'Hi']]]);
  });

  it('shows what a deletion, or another version, leaves in that chat alone', async () => {
    for (const what of ['delete', 'switch'] as const) {
      const p = page();
      p.open('novel', [QUESTION]);
      let arrive!: () => void;
      vi.mocked(what === 'delete' ? deleteMessage : selectBranch).mockImplementationOnce(() => new Promise((r) => { arrive = () => r({ messages: [] } as never); }));
      act(() => { void (what === 'delete' ? p.now().deleteMessage('m1') : p.now().selectSibling('m1')); });
      p.open('other', PERSISTED['other']!);
      await act(async () => { arrive(); await new Promise((r) => setTimeout(r, 0)); });
      expect(p.said(), what).toEqual([['user', 'Hi']]);
      p.view.unmount();
    }
  });

  it('is not taken back by an older read, when the chat was opened again meanwhile', async () => {
    const p = page();
    p.open('novel', [QUESTION]);
    p.fire('run:resumed', resumed(RUN));
    let arrive!: () => void;
    vi.mocked(getMessages).mockImplementationOnce(() => new Promise((r) => { arrive = () => r({ messages: [QUESTION] } as never); }));
    p.fire('session:complete', RUN);
    vi.mocked(getMessages).mockResolvedValueOnce({ messages: [QUESTION, { id: 'm2', role: 'assistant', content: 'The end.' }] } as never);
    await act(async () => { const { messages, asked } = await p.now().readTranscript('novel'); p.now().setConversationId('novel'); p.now().loadMessages(messages as never, asked); });
    await act(async () => { arrive(); await new Promise((r) => setTimeout(r, 0)); });
    expect(p.said()).toEqual([['user', 'Write a novel'], ['assistant', 'The end.']]);
  });

  it('never writes one chat\'s saved messages into another opened meanwhile, read or not', async () => {
    for (const ok of [true, false]) {
      const p = page();
      p.open('novel', [QUESTION]);
      p.fire('run:resumed', resumed(RUN));
      p.fire('run:progress', { ...SO_FAR, text: 'Chapter one.' });
      let settle!: () => void;
      vi.mocked(getMessages).mockImplementationOnce(() => new Promise((res, rej) => { settle = () => (ok ? res({ messages: [QUESTION, { id: 'm2', role: 'assistant', content: 'The end.' }] } as never) : rej(new Error('offline'))); }));
      p.fire('session:complete', RUN);
      p.open('other', PERSISTED['other']!);
      const other = p.now().messages;
      await act(async () => { settle(); await new Promise((r) => setTimeout(r, 0)); });
      expect([p.now().conversationId, p.now().messages]).toEqual(['other', other]);
      p.view.unmount();
    }
  });

  it('keeps the words, finished, when the saved answer cannot be read just then', async () => {
    const p = page();
    p.open('novel', [QUESTION]);
    p.fire('run:resumed', resumed(RUN));
    p.fire('run:progress', { ...SO_FAR, text: 'Chapter one.' });
    vi.mocked(getMessages).mockRejectedValueOnce(new Error('offline'));
    p.fire('session:complete', RUN);
    await waitFor(() => expect(p.now().messages.at(-1)).toMatchObject({ content: 'Chapter one.', streaming: false }));
  });

  it('leaves a new chat the user has opened alone when the connection comes back', () => {
    const p = page();
    p.open('novel', [QUESTION]);
    p.fire('run:resumed', resumed(RUN));
    act(() => { p.now().setConversationId(undefined); p.now().loadMessages([]); });
    p.fire('run:resumed', resumed(RUN));
    p.fire('run:progress', { ...SO_FAR, text: 'Chapter one.' });
    expect(p.now().activeConversation).toBeUndefined();
    expect(p.now().busyHere).toBe(false);
    expect(p.said()).toEqual([]);
    expect(p.now().runningConversationIds).toEqual(['novel']);
  });
});
