// The windows and the page around projects, shared chats and scheduled tasks.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import SchedulesModal, { ruleInWords } from './SchedulesModal.js';
import ShareDialog from './ShareDialog.js';
import SharedChat from './SharedChat.js';
import ProjectDialog from './ProjectDialog.js';
import { takeOAuthReturn } from '../lib/oauthReturn.js';

/** The server: what each request answers, and what was asked. */
let answers: Record<string, unknown>;
const asked: Array<{ method: string; path: string; body: unknown }> = [];
beforeEach(() => {
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }));
  asked.length = 0;
  answers = {};
  vi.stubGlobal('fetch', vi.fn(async (path: string, init: RequestInit = {}) => {
    const method = init.method ?? 'GET';
    asked.push({ method, path, body: init.body ? JSON.parse(String(init.body)) : undefined });
    const answer = answers[`${method} ${path}`];
    return answer === undefined
      ? new Response(JSON.stringify({ error: 'This link does not work.' }), { status: 404 })
      : new Response(JSON.stringify(answer), { status: 200 });
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });
const click = async (name: string | RegExp) => { await act(async () => { fireEvent.click(screen.getByRole('button', { name })); }); };

describe('scheduled tasks', () => {
  const task = {
    id: 's1', name: 'News', prompt: 'p', rule: { every: 'weekday', hour: 8, minute: 5 }, timeZone: 'Asia/Kolkata', webSearch: true, connectors: false, enabled: true,
    conversationId: 'c1', nextAt: 1_800_000_000_000, lastAt: 1_790_000_000_000, lastStatus: 'failed', lastError: 'No credit left.',
  };
  const open = (over = {}) => render(<SchedulesModal providers={[{ type: 'openai', apiKey: 'sk-x' }]} onOpenChat={vi.fn()} onClose={vi.fn()} {...over} />);

  it('says when, in words', () => {
    expect([
      ruleInWords({ every: 'hour', minute: 0 }), ruleInWords({ every: 'hour', minute: 15 }), ruleInWords({ every: 'weekday', hour: 8, minute: 5 }),
      ruleInWords({ every: 'week', day: 5, hour: 16, minute: 0 }), ruleInWords({ every: 'month', day: 22, hour: 0, minute: 0 }), ruleInWords({ every: 'month', day: 13, hour: 9, minute: 0 }),
    ]).toEqual(['Every hour, on the hour', 'Every hour at 15 past', 'Every weekday at 08:05', 'Every Friday at 16:00', 'On the 22nd of every month at 00:00', 'On the 13th of every month at 09:00']);
  });

  it('puts keys on the server only when the person says so', async () => {
    answers['GET /api/schedules'] = { schedules: [], keys: 'none', limit: 20 };
    answers['PUT /api/apps/provider-keys'] = { providerKeys: { enabled: true, saved: [], updatedAt: 1 } };
    open();
    await screen.findByText('Save my keys on the server');
    expect(asked.some((a) => a.method === 'PUT')).toBe(false);
    answers['GET /api/schedules'] = { schedules: [], keys: 'saved', limit: 20 };
    await click('Save my keys on the server');
    expect(asked.find((a) => a.method === 'PUT')).toMatchObject({ path: '/api/apps/provider-keys', body: { providers: [{ type: 'openai', apiKey: 'sk-x' }] } });
    await waitFor(() => expect(screen.queryByText('Save my keys on the server')).not.toBeInTheDocument());
  });

  it('keeps everything about a task when it is paused, and shows why one failed', async () => {
    answers['GET /api/schedules'] = { schedules: [task], keys: 'saved', limit: 20 };
    answers['PUT /api/schedules/s1'] = { schedule: task };
    open();
    expect(await screen.findByText(/No credit left\./)).toBeInTheDocument();
    await act(async () => { fireEvent.click(screen.getByRole('switch', { name: 'News is on' })); });
    const { id: _i, conversationId: _c, nextAt: _n, lastAt: _a, lastStatus: _s, lastError: _e, ...input } = task;
    expect(asked.find((a) => a.method === 'PUT')!.body).toEqual({ ...input, enabled: false });
  });

  it('leaves a paused task paused when it is changed', async () => {
    answers['GET /api/schedules'] = { schedules: [{ ...task, enabled: false }], keys: 'saved', limit: 20 };
    answers['PUT /api/schedules/s1'] = { schedule: task };
    open();
    await screen.findByText('News');
    await click('Change');
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Morning news' } });
    await click('Save');
    expect(asked.find((a) => a.method === 'PUT')!.body).toMatchObject({ name: 'Morning news', enabled: false });
  });

  it('makes one, with connectors off unless they are chosen', async () => {
    answers['GET /api/schedules'] = { schedules: [], keys: 'saved', limit: 20 };
    answers['POST /api/schedules'] = { schedule: task };
    open();
    await screen.findByText('New task');
    await click('New task');
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Round-up' } });
    fireEvent.change(screen.getByLabelText('What should Cascade do?'), { target: { value: 'Find what is new' } });
    fireEvent.change(screen.getByLabelText('How often'), { target: { value: 'week' } });
    fireEvent.change(screen.getByLabelText('On'), { target: { value: '5' } });
    fireEvent.change(screen.getByLabelText('At'), { target: { value: '16:30' } });
    await click('Save');
    expect(asked.find((a) => a.method === 'POST')!.body).toEqual({
      name: 'Round-up', prompt: 'Find what is new', rule: { every: 'week', day: 5, hour: 16, minute: 30 },
      timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone, webSearch: true, connectors: false, enabled: true,
    });
  });
});

describe('sharing a chat', () => {
  const share = { token: 'tok', conversationId: 'c1', title: 'T', receipts: false, messages: 2, createdAt: 1, updatedAt: 1 };

  it('makes no link until asked, and says when the chat has gone on since', async () => {
    answers['GET /api/conversations/c1/share'] = { share: null };
    answers['PUT /api/conversations/c1/share'] = { share };
    render(<ShareDialog conversationId="c1" messages={4} onClose={vi.fn()} />);
    await screen.findByText('Make a link');
    expect(asked).toHaveLength(1);
    await click('Make a link');
    expect(asked[1]).toMatchObject({ method: 'PUT', body: { receipts: false } });
    expect(screen.getByLabelText('Link to this chat')).toHaveValue(`${window.location.origin}/s/tok`);
    expect(screen.getByText(/still shows its first 2 messages/)).toBeInTheDocument();
  });

  it('shows or hides receipts without bringing the shared copy up to date', async () => {
    answers['GET /api/conversations/c1/share'] = { share };
    answers['PATCH /api/conversations/c1/share'] = { share: { ...share, receipts: true } };
    render(<ShareDialog conversationId="c1" messages={4} onClose={vi.fn()} />);
    const box = await screen.findByRole('checkbox');
    await act(async () => { fireEvent.click(box); });
    expect(asked.slice(1)).toEqual([{ method: 'PATCH', path: '/api/conversations/c1/share', body: { receipts: true } }]);
    expect(screen.getByRole('checkbox')).toBeChecked();
    expect(screen.getByText(/still shows its first 2 messages/)).toBeInTheDocument();
  });

  it('puts the box back when that did not work', async () => {
    answers['GET /api/conversations/c1/share'] = { share };
    render(<ShareDialog conversationId="c1" messages={2} onClose={vi.fn()} />);
    const box = await screen.findByRole('checkbox');
    await act(async () => { fireEvent.click(box); });
    expect(screen.getByRole('alert')).toBeInTheDocument();
    expect(screen.getByRole('checkbox')).not.toBeChecked();
  });

  it('ends the link', async () => {
    answers['GET /api/conversations/c1/share'] = { share };
    answers['DELETE /api/conversations/c1/share'] = { ok: true };
    render(<ShareDialog conversationId="c1" messages={2} onClose={vi.fn()} />);
    await screen.findByText('Stop sharing');
    await click('Stop sharing');
    expect(screen.getByText('Make a link')).toBeInTheDocument();
  });
});

describe('the page of a shared chat', () => {
  const chat = {
    title: 'Trip', updatedAt: 1_790_000_000_000,
    messages: [
      { role: 'user', content: '**not** markdown', attachments: 2 },
      { role: 'assistant', content: 'Go to **Goa**.\n\n```file:plan.md\n# Plan\n```', receipt: { model: 'openai:small', costUsd: 0.002, savedUsd: 0.03 } },
    ],
  };

  it('shows the chat, what was left out of it and its receipt, and nothing to save or change', async () => {
    answers['GET /api/shared/tok'] = chat;
    render(<SharedChat token="tok" />);
    expect(await screen.findByRole('heading', { name: 'Trip' })).toBeInTheDocument();
    expect(screen.getByText('**not** markdown')).toBeInTheDocument();
    expect(screen.getByText('2 files, not shared')).toBeInTheDocument();
    expect(screen.getByText('Goa').tagName).toBe('STRONG');
    expect(screen.getByText('small · $0.0020 · saved $0.03')).toBeInTheDocument();
    expect(screen.getByText('plan.md')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Save' })).not.toBeInTheDocument();
  });

  it('says so when the link was ended', async () => {
    render(<SharedChat token="gone" />);
    expect(await screen.findByRole('alert')).toHaveTextContent('This link does not work.');
  });

  it('copies the chat for someone signed in, and brings others back once they are', async () => {
    answers['GET /api/shared/tok1234567'] = chat;
    answers['GET /api/me'] = { user: null };
    answers['POST /api/shared/tok1234567/continue'] = { conversationId: 'new/1' };
    const go = vi.fn();
    render(<SharedChat token="tok1234567" go={go} />);
    const [button] = await screen.findAllByRole('button', { name: 'Continue this chat' });
    await act(async () => { fireEvent.click(button!); });
    expect(go).toHaveBeenLastCalledWith('/');
    expect(asked.some((a) => a.method === 'POST')).toBe(false);
    expect(takeOAuthReturn()).toBe('/s/tok1234567');

    cleanup();
    answers['GET /api/me'] = { user: { id: 'u' } };
    render(<SharedChat token="tok1234567" go={go} />);
    const [again] = await screen.findAllByRole('button', { name: 'Continue this chat' });
    await act(async () => { fireEvent.click(again!); });
    expect(go).toHaveBeenLastCalledWith('/?chat=new%2F1');
  });
});

describe('a project', () => {
  it('is only deleted once confirmed, with its chats kept', async () => {
    answers['DELETE /api/projects/p1'] = { ok: true };
    const onDeleted = vi.fn();
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    render(<ProjectDialog project={{ id: 'p1', name: 'Thesis', instructions: '', createdAt: 1, chats: 3 }} onSaved={vi.fn()} onDeleted={onDeleted} onClose={vi.fn()} />);
    await click('Delete project');
    expect(confirm.mock.calls[0]![0]).toContain('Its chats stay');
    expect(asked).toEqual([]);
    confirm.mockReturnValue(true);
    await click('Delete project');
    expect(onDeleted).toHaveBeenCalled();
  });
});
