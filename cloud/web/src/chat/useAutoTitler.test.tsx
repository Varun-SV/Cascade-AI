import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';
import { useAutoTitler } from './useAutoTitler.js';
import { generateLocalTitle } from '../lib/localModel/titler.js';
import { renameConversation } from '../lib/api.js';
import type { ChatMessage } from './useChatSession.js';

vi.mock('../lib/localModel/titler.js', () => ({ generateLocalTitle: vi.fn() }));
vi.mock('../lib/api.js', () => ({ renameConversation: vi.fn(async () => ({ ok: true, title: '' })) }));

const generate = vi.mocked(generateLocalTitle);
const rename = vi.mocked(renameConversation);
beforeEach(() => vi.clearAllMocks());

const asked: ChatMessage = { id: 'u1', role: 'user', content: 'Make me a PDF of short stories for children' };
const writing: ChatMessage = { id: 'a1', role: 'assistant', content: 'Once upon', streaming: true };
const answered: ChatMessage = { id: 'a1', role: 'assistant', content: 'Here are three stories.' };

type Props = Parameters<typeof useAutoTitler>[0];
const props = (over: Partial<Props> = {}): Props => ({
  enabled: true, freshId: 'c1', messages: [asked, writing], busy: true, onTitled: vi.fn(), ...over,
});

describe('useAutoTitler', () => {
  it('names a new chat while its first answer is still being written, from the request alone', async () => {
    generate.mockResolvedValue('Short Stories for Children');
    const p = props();
    renderHook(() => useAutoTitler(p));
    await waitFor(() => expect(rename).toHaveBeenCalledWith('c1', 'Short Stories for Children'));
    expect(generate).toHaveBeenCalledWith(asked.content, '');
    expect(p.onTitled).toHaveBeenCalled();
  });

  it('titles once, however often the streaming answer re-renders', async () => {
    generate.mockResolvedValue('Short Stories');
    const view = renderHook((p: Props) => useAutoTitler(p), { initialProps: props() });
    for (const text of ['Once upon a', 'Once upon a time']) view.rerender(props({ messages: [asked, { ...writing, content: text }] }));
    await waitFor(() => expect(rename).toHaveBeenCalledTimes(1));
    expect(generate).toHaveBeenCalledTimes(1);
  });

  it('tries once more with the answer when the first try gives nothing, after the run', async () => {
    generate.mockResolvedValueOnce('').mockResolvedValueOnce('Bedtime Stories PDF');
    const view = renderHook((p: Props) => useAutoTitler(p), { initialProps: props() });
    await waitFor(() => expect(generate).toHaveBeenCalledTimes(1));
    // Still writing: no retry yet.
    view.rerender(props({ messages: [asked, { ...writing, content: 'Once upon a time' }] }));
    expect(generate).toHaveBeenCalledTimes(1);
    view.rerender(props({ messages: [asked, answered], busy: false }));
    await waitFor(() => expect(rename).toHaveBeenCalledWith('c1', 'Bedtime Stories PDF'));
    expect(generate).toHaveBeenLastCalledWith(asked.content, answered.content);
  });

  it('leaves alone a chat opened from the list, and does nothing with the model off', () => {
    renderHook(() => useAutoTitler(props({ freshId: undefined, messages: [asked, answered], busy: false })));
    renderHook(() => useAutoTitler(props({ enabled: false })));
    expect(generate).not.toHaveBeenCalled();
  });
});
