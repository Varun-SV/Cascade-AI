import { afterEach, describe, it, expect, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import ChatPanel from './ChatPanel.js';
import { messageSent, pageVoice, setAutoRead } from '@cascade/speech';
import type { ActivityNode, PlanApproval } from './useChatSession.js';

vi.mock('../lib/api.js', () => ({
  fetchMcpServers: vi.fn().mockResolvedValue({ servers: [] }),
  setMcpServerEnabled: vi.fn(),
  uploadImage: vi.fn(),
  uploadDocument: vi.fn(),
  uploadUrl: (id: string) => `/api/uploads/${id}`,
}));

afterEach(cleanup);

const approval: PlanApproval = { t2Count: 2, t3Count: 4, plan: { sections: [{ title: 'Pricing section' }] } };
const activity: ActivityNode[] = [{ tierId: 'T3-1', role: 'T3', label: 'fetch pricing pages', status: 'ACTIVE', order: 0 }];

function renderPanel(over: Partial<React.ComponentProps<typeof ChatPanel>>) {
  const noop = () => {};
  const panel = (more: Partial<React.ComponentProps<typeof ChatPanel>> = {}) => (
    <ChatPanel
      messages={[{ id: 'u1', role: 'user', content: 'Build a competitor report' }]}
      busy
      error={null}
      status={null}
      hasProviders
      skills={[]}
      skillId="general"
      onSkillChange={noop}
      onSend={noop}
      onStop={noop}
      onRegenerate={noop}
      onEditMessage={noop}
      onDeleteMessage={noop}
      onSelectSibling={noop}
      routingMode="auto"
      onRoutingModeChange={noop}
      forceTier="auto"
      onForceTierChange={noop}
      webSearch={false}
      onWebSearchChange={noop}
      clarifications={[]}
      onAnswerClarification={noop}
      browserMode={false}
      onBrowserModeChange={noop}
      browserAvailable={false}
      runDetail
      approval={approval}
      compactionNotice={null}
      providerNotice={null}
      knowledgeNotice={null}
      activity={activity}
      {...over}
      {...more}
    />
  );
  const { rerender } = render(panel());
  return (more: Partial<React.ComponentProps<typeof ChatPanel>>) => rerender(panel(more));
}

describe('ChatPanel — what the user said while a run was going on', () => {
  const user = { id: 'u1', role: 'user' as const, content: 'Build it in Go' };
  const order = () => ['Build it in Go', 'Use Rust', 'Here it is'].map((t) => screen.getByText((_, el) => el!.textContent === t && [...el!.children].every((c) => c.textContent !== t))).every((el, i, all) => i === 0 || !!(all[i - 1]!.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING));

  it('stands between the request and the answer, while it is written and after', () => {
    const update = renderPanel({ messages: [user], said: [{ id: 's', text: 'Use Rust', status: 'working', to: ['Backend'] }] });
    expect(screen.getByText('“Backend” is working it in')).toBeInTheDocument();
    update({ messages: [user, { id: 'streaming', role: 'assistant', content: 'Here it is', streaming: true }] });
    expect(order()).toBe(true);
    cleanup(); // the bubble it was written in fades out over the finished one
    renderPanel({ busy: false, said: [], messages: [user, { id: 'a1', role: 'assistant', content: 'Here it is', steered: [{ id: 's', text: 'Use Rust', status: 'done', to: ['Backend'] }, { id: 'n', text: 'Then a tweet', status: 'next' }] }] });
    expect(order()).toBe(true);
    expect(screen.getByText('Worked in by “Backend”')).toBeInTheDocument();
    expect(screen.queryByText('Then a tweet')).toBeNull();
  });

  it('keeps a progress reply below a long streaming answer so it is visible at the end of the chat', () => {
    const answer = 'A worker is testing the build.';
    renderPanel({ messages: [user, { id: 'streaming', role: 'assistant', content: 'Still writing', streaming: true }],
      said: [{ id: 's', text: 'Status?', status: 'answered', answer }] });
    const streamed = document.querySelector('[data-role="assistant"]')!;
    expect(streamed).toHaveTextContent('Still writing');
    expect(streamed.compareDocumentPosition(screen.getByText(answer)) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('shows what goes next above the box, and passes on what is done with it', () => {
    const onSetCourse = vi.fn(); const onTakeBack = vi.fn();
    renderPanel({ messages: [user], upNext: [{ id: 'n', text: 'Then a tweet', status: 'next' }], onSetCourse, onTakeBack });
    fireEvent.click(screen.getByRole('button', { name: 'Use it now' }));
    expect(onSetCourse).toHaveBeenCalledWith('n', 'change');
    fireEvent.click(screen.getByRole('button', { name: 'Remove: Then a tweet' }));
    expect(onTakeBack).toHaveBeenCalledWith('n');
  });
});

describe('ChatPanel — an answer read by itself', () => {
  it('is the one watched here, once complete, whatever id it ends up with', () => {
    const read = vi.spyOn(pageVoice(), 'read').mockResolvedValue();
    setAutoRead('always');
    try {
      const user = { id: 'u1', role: 'user' as const, content: 'Hi' };
      const update = renderPanel({ messages: [user] });
      messageSent(false);
      update({ messages: [user, { id: 'streaming', role: 'assistant', content: 'Hel', streaming: true }] });
      expect(read).not.toHaveBeenCalled();
      update({ messages: [user, { id: 'a1', role: 'assistant', content: '<think>greet</think>Hello.' }] });
      update({ messages: [user, { id: 'a1-stored', role: 'assistant', content: '<think>greet</think>Hello.' }] });
      expect(read.mock.calls).toEqual([['Hello.']]);
    } finally { setAutoRead('never'); read.mockRestore(); }
  });
});

describe('ChatPanel — an answer that is finished', () => {
  it('is the same one on the page as it was while it was written, and stands there once', () => {
    const user = { id: 'local', role: 'user' as const, content: 'Hi' };
    const update = renderPanel({ messages: [user] });
    const there = () => ['user', 'assistant'].flatMap((role) => [...document.querySelectorAll(`[data-role="${role}"]`)]);
    update({ messages: [user, { id: 'streaming', key: 'k1', role: 'assistant', content: 'Hel', streaming: true }] });
    const before = there();
    expect(before).toHaveLength(2);
    update({ messages: [user, { id: 'a1', key: 'k1', role: 'assistant', content: 'Hello.' }] });
    update({ messages: [{ ...user, id: 'u1', key: 'local' }, { id: 'a1-stored', key: 'k1', role: 'assistant', content: 'Hello.' }] });
    const after = there();
    expect(after).toHaveLength(2);
    expect(after.every((el, n) => el === before[n])).toBe(true);
  });
});

describe('ChatPanel — a live run', () => {
  it('keeps the plan and the tree once the answer starts streaming and the status line clears', () => {
    renderPanel({ status: null });
    expect(screen.getByLabelText('Cascade planned this run')).toBeInTheDocument();
    expect(screen.getByText('fetch pricing pages')).toBeInTheDocument();
  });

  it('shows the status line while there is one', () => {
    renderPanel({ status: 'Planning the work…' });
    expect(screen.getByText('Planning the work…')).toBeInTheDocument();
  });

  it('shows no plan or tree with Run detail off', () => {
    renderPanel({ status: null, runDetail: false });
    expect(screen.queryByLabelText('Cascade planned this run')).not.toBeInTheDocument();
    expect(screen.queryByText('fetch pricing pages')).not.toBeInTheDocument();
  });

  it('shows nothing live once the run has ended', () => {
    renderPanel({ busy: false, status: null });
    expect(screen.queryByLabelText('Cascade planned this run')).not.toBeInTheDocument();
  });
});

describe('ChatPanel — a prompt carried in from the landing page', () => {
  afterEach(() => sessionStorage.clear());

  it('opens with it in the composer after sign-in, including a redirect sign-in, and never sends it', () => {
    // A GitHub/Google sign-in navigates away and back: everything in memory is
    // gone and only the tab's sessionStorage carries the prompt to this mount.
    sessionStorage.setItem('cascade-cloud-pending-prompt', JSON.stringify({ prompt: 'Audit our cloud bill', at: Date.now() }));
    const onSend = vi.fn();
    renderPanel({ messages: [], busy: false, approval: null, activity: [], onSend });
    expect(document.querySelector('textarea')).toHaveValue('Audit our cloud bill');
    expect(onSend).not.toHaveBeenCalled();
    // Taken once: the next chat opened in this tab starts empty.
    expect(sessionStorage.getItem('cascade-cloud-pending-prompt')).toBeNull();
  });

  it('starts empty when nothing was carried in', () => {
    renderPanel({ messages: [], busy: false, approval: null, activity: [] });
    expect(document.querySelector('textarea')).toHaveValue('');
  });
});

describe('ChatPanel — before there is a key', () => {
  it('takes what is typed, and asks for a key when it is sent, keeping the text', () => {
    const onSend = vi.fn(); const onAddKey = vi.fn();
    const update = renderPanel({ messages: [], busy: false, approval: null, activity: [], hasProviders: false, onSend, onAddKey });
    const box = screen.getByLabelText('Message Cascade');
    fireEvent.change(box, { target: { value: 'What can you do?' } });
    fireEvent.keyDown(box, { key: 'Enter' });
    expect(onAddKey).toHaveBeenCalledTimes(1);
    expect(onSend).not.toHaveBeenCalled();
    update({ messages: [], busy: false, approval: null, activity: [], hasProviders: true, onSend, onAddKey });
    expect(box).toHaveValue('What can you do?');
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    expect(onSend).toHaveBeenCalledWith(expect.objectContaining({ prompt: 'What can you do?' }));
  });

  it('opens the keys from a message that says the key was refused', () => {
    const onAddKey = vi.fn();
    renderPanel({ busy: false, onAddKey, error: 'OpenAI refused the API key. Check in Settings > API keys that it was copied in full and is still active.' });
    fireEvent.click(screen.getByRole('button', { name: 'Settings > API keys' }));
    expect(onAddKey).toHaveBeenCalledTimes(1);
  });
});
