import { afterEach, describe, it, expect, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import ConversationSidebar from './ConversationSidebar.js';
import { deleteConversation } from '../lib/api.js';

vi.mock('../lib/api.js', () => ({
  fetchUsage: vi.fn().mockResolvedValue({ plan: 'free', dailyRuns: 3, dailyRunLimit: 20, maxConcurrentRuns: 1 }),
  fetchTierMix: vi.fn().mockResolvedValue({ mix: [] }),
  fetchMemories: vi.fn().mockResolvedValue({ memories: [{ id: 'm1' }, { id: 'm2' }] }),
  fetchSpendReport: vi.fn().mockResolvedValue({ totals: { savedUsd: 1.106, spentUsd: 0.2, runs: 3, tokens: 1, failedRuns: 0 } }),
  deleteConversation: vi.fn().mockResolvedValue({ ok: true }),
  importConversation: vi.fn(),
  importMemories: vi.fn(),
  searchConversations: vi.fn().mockResolvedValue({ conversations: [], hasMore: false }),
}));

// jsdom has no PointerEvent, so a fired pointer event would lose its coordinates.
if (typeof window.PointerEvent === 'undefined') {
  class PointerEventShim extends MouseEvent {
    pointerId: number;
    pointerType: string;
    constructor(type: string, init: PointerEventInit = {}) {
      super(type, init);
      this.pointerId = init.pointerId ?? 0;
      this.pointerType = init.pointerType ?? 'mouse';
    }
  }
  window.PointerEvent = PointerEventShim as never;
}

afterEach(() => { cleanup(); vi.useRealTimers(); });

const noop = () => {};
const now = Date.now();
const chats = [
  { id: 'c1', title: 'Short stories for children', updatedAt: now },
  { id: 'c2', title: 'Potoo identification', updatedAt: now - 3 * 24 * 60 * 60 * 1000 },
  { id: 'c3', title: 'Clockmaker story', updatedAt: now - 40 * 24 * 60 * 60 * 1000 },
];

function renderPhone(over: Partial<React.ComponentProps<typeof ConversationSidebar>> = {}) {
  const props = {
    user: { id: 'u1', name: 'Varun', email: null, avatar: null, provider: 'dev', plan: 'free' } as never,
    conversations: chats as never,
    activeConversationId: 'c1',
    runningConversationIds: [],
    contextTokens: 0, contextWindow: 0, lastTokens: 0, usageRefreshSignal: 0,
    onSelect: vi.fn(), onNewChat: vi.fn(), onClose: noop, onOpenSettings: noop, onOpenFiles: vi.fn(),
    onOpenSkills: vi.fn(), onOpenMemory: vi.fn(), onOpenConnectors: noop, onOpenKeys: noop,
    onOpenContinue: noop, onOpenUpgrade: noop, onOpenSpend: vi.fn(), onLogout: vi.fn(), onDeleted: vi.fn(), onImported: noop,
    onRename: vi.fn(),
    compact: true,
    ...over,
  };
  render(<ConversationSidebar {...props} />);
  return props;
}

const rowOf = (title: string) => screen.getByRole('button', { name: title }).parentElement as HTMLElement;

function swipe(el: HTMLElement, dx: number) {
  fireEvent.pointerDown(el, { clientX: 200, clientY: 10, pointerId: 1, pointerType: 'touch' });
  fireEvent.pointerMove(el, { clientX: 200 + dx / 2, clientY: 10, pointerId: 1, pointerType: 'touch' });
  fireEvent.pointerMove(el, { clientX: 200 + dx, clientY: 10, pointerId: 1, pointerType: 'touch' });
  fireEvent.pointerUp(el, { clientX: 200 + dx, clientY: 10, pointerId: 1, pointerType: 'touch' });
}

/** A separate, ordinary tap: press, release and the click they make, on the element. */
function tap(el: HTMLElement) {
  fireEvent.pointerDown(el, { clientX: 60, clientY: 10, pointerId: 2, pointerType: 'touch' });
  fireEvent.pointerUp(el, { clientX: 60, clientY: 10, pointerId: 2, pointerType: 'touch' });
  fireEvent.click(el);
}

describe('ConversationSidebar on a phone', () => {
  it('leads with New chat, a search box and Files and Skills side by side', () => {
    const p = renderPhone();
    fireEvent.click(screen.getByRole('button', { name: 'New chat' }));
    expect(p.onNewChat).toHaveBeenCalled();
    expect(screen.getByPlaceholderText('Search chats')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Files' }));
    expect(p.onOpenFiles).toHaveBeenCalled();
    // No always-visible delete icon on every row.
    expect(screen.queryByRole('button', { name: 'Delete chat' })).not.toBeInTheDocument();
  });

  it('groups chats by the day they were last used', () => {
    renderPhone();
    expect(within(screen.getByRole('group', { name: 'Today' })).getByText('Short stories for children')).toBeInTheDocument();
    expect(within(screen.getByRole('group', { name: 'Previous 7 days' })).getByText('Potoo identification')).toBeInTheDocument();
    expect(within(screen.getByRole('group', { name: 'Earlier' })).getByText('Clockmaker story')).toBeInTheDocument();
  });

  it('swipes a chat left to show Rename and Delete, and deletes it from there', async () => {
    const p = renderPhone();
    swipe(rowOf('Potoo identification'), -120);
    // The click that ends the swipe does not open the chat.
    fireEvent.click(screen.getByRole('button', { name: 'Potoo identification' }));
    expect(p.onSelect).not.toHaveBeenCalled();
    swipe(rowOf('Potoo identification'), -120);
    fireEvent.click(screen.getByRole('button', { name: /Delete/ }));
    await waitFor(() => expect(deleteConversation).toHaveBeenCalledWith('c2'));
    expect(p.onDeleted).toHaveBeenCalledWith('c2');
  });

  // A swipe's release is captured by the row, so its click lands on the row, not the
  // chat's button, or no click comes at all. The next real tap must still open the chat.
  it('springs back on a short swipe and opens the chat on the very next tap', async () => {
    const p = renderPhone();
    swipe(rowOf('Potoo identification'), -30);
    expect(screen.queryByRole('button', { name: /Rename/ })).not.toBeInTheDocument();
    tap(screen.getByRole('button', { name: 'Potoo identification' }));
    expect(p.onSelect).toHaveBeenCalledTimes(1);
    expect(p.onSelect).toHaveBeenCalledWith('c2');
  });

  it('does not eat a later keyboard Enter after a swipe whose click never came', async () => {
    const p = renderPhone();
    swipe(rowOf('Potoo identification'), -30);
    await act(() => new Promise((r) => setTimeout(r, 0)));
    // A keyboard activation is a click with no pointer press before it.
    fireEvent.click(screen.getByRole('button', { name: 'Potoo identification' }));
    expect(p.onSelect).toHaveBeenCalledWith('c2');
  });

  it('offers Rename and Delete on a long press, and renames the chat', async () => {
    vi.useFakeTimers();
    const p = renderPhone();
    fireEvent.pointerDown(rowOf('Clockmaker story'), { clientX: 50, clientY: 10, pointerId: 1, pointerType: 'touch' });
    act(() => { vi.advanceTimersByTime(600); });
    fireEvent.pointerUp(rowOf('Clockmaker story'), { clientX: 50, clientY: 10, pointerId: 1, pointerType: 'touch' });
    fireEvent.click(screen.getByRole('button', { name: 'Clockmaker story' }));
    expect(p.onSelect).not.toHaveBeenCalled();
    const sheet = screen.getByRole('dialog', { name: 'Clockmaker story' });
    fireEvent.click(within(sheet).getByRole('menuitem', { name: 'Rename' }));
    const box = within(screen.getByRole('dialog', { name: 'Rename chat' })).getByRole('textbox', { name: 'Chat name' });
    fireEvent.change(box, { target: { value: '  The clockmaker  ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(p.onRename).toHaveBeenCalledWith('c3', 'The clockmaker');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('reaches the same choices from a Chat options button for keyboards and screen readers', () => {
    renderPhone();
    fireEvent.click(within(rowOf('Potoo identification')).getByRole('button', { name: 'Chat options' }));
    expect(within(screen.getByRole('dialog', { name: 'Potoo identification' })).getByRole('menuitem', { name: 'Delete' })).toBeInTheDocument();
  });

  it('opens the account as a sheet with today\'s usage in plain words and grouped settings', async () => {
    const p = renderPhone();
    const account = screen.getByRole('button', { name: 'Account' });
    await waitFor(() => expect(account).toHaveTextContent('Free · 3 of 20 runs today'));
    fireEvent.click(account);
    const sheet = screen.getByRole('dialog', { name: 'Account' });
    expect(within(sheet).getByText('3 of 20')).toBeInTheDocument();
    await waitFor(() => expect(within(sheet).getByText('$1.11')).toBeInTheDocument());
    expect(within(sheet).getByRole('button', { name: 'Memory 2' })).toBeInTheDocument();
    for (const group of ['Your data', 'Setup', 'More']) expect(within(sheet).getByRole('group', { name: group })).toBeInTheDocument();
    // Files has its own button in the sidebar; the sheet does not repeat it.
    expect(within(sheet).queryByRole('button', { name: 'Files' })).not.toBeInTheDocument();
    fireEvent.click(within(sheet).getByRole('button', { name: /Spend & savings/ }));
    expect(p.onOpenSpend).toHaveBeenCalled();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    fireEvent.click(account);
    fireEvent.click(within(screen.getByRole('dialog', { name: 'Account' })).getByRole('button', { name: 'Sign out' }));
    expect(p.onLogout).toHaveBeenCalled();
  });
});
