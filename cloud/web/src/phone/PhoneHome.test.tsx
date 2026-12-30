import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import PhoneHome, { type PhoneHomeProps } from './PhoneHome.js';
import { newsOf } from './news.js';
import type { PhoneTab } from '../lib/phoneScreen.js';

vi.mock('../lib/api.js', () => ({
  fetchUsage: vi.fn().mockResolvedValue({ plan: 'free', dailyRuns: 3, dailyRunLimit: 20, maxConcurrentRuns: 1 }),
  fetchMemories: vi.fn().mockResolvedValue({ memories: [{ id: 'm1' }, { id: 'm2' }] }),
  fetchSpendReport: vi.fn().mockResolvedValue({ totals: { savedUsd: 1.106, spentUsd: 0.2, runs: 3, tokens: 1, failedRuns: 0 } }),
  fetchRelayDevices: vi.fn().mockResolvedValue([{ id: 'd1', name: 'P510', kind: 'desktop', online: true, lastSeenAt: 1 }]),
  fetchWorkspaceDevices: vi.fn().mockResolvedValue({ devices: [] }),
}));

const now = Date.now();
const chats = [
  { id: 'c1', userId: 'u', title: 'Trip to Lisbon', createdAt: 0, updatedAt: now, unseen: true, said: '# Lisbon\n\nStart in **Alfama**.' },
  { id: 'c2', userId: 'u', title: 'Release notes', projectId: 'p1', createdAt: 0, updatedAt: now - 3 * 3_600_000 },
];

const on = () => ({
  onTab: vi.fn(), onOpenChat: vi.fn(), onNewChat: vi.fn(), onSearch: vi.fn(), onAllSeen: vi.fn(), onImported: vi.fn(), onOpenFiles: vi.fn(), onOpenSkills: vi.fn(),
  onOpenSchedules: vi.fn(), onOpenMemory: vi.fn(), onOpenConnectors: vi.fn(), onOpenKeys: vi.fn(), onOpenSpend: vi.fn(), onOpenSettings: vi.fn(), onOpenContinue: vi.fn(), onOpenUpgrade: vi.fn(), onLogout: vi.fn(),
});
function show(tab: PhoneTab, over: Partial<PhoneHomeProps> = {}) {
  const calls = on();
  render(
    <PhoneHome
      user={{ id: 'u1', name: 'Priya', email: null, avatar: null, provider: 'dev', plan: 'free' } as never} config={{ browserRelay: true } as never} tab={tab}
      chats={chats} projects={[{ id: 'p1', name: 'Cascade AI', chats: 1 } as never]} news={newsOf(chats, [])} chatsPage={<p>the chats</p>} usageRefreshSignal={0} {...calls} {...over}
    />,
  );
  return calls;
}
beforeEach(() => { vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} })); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('Cascade on a phone', () => {
  it('comes to its runs: what matters most with the one thing to do about it, a box to ask, and the others below', async () => {
    const calls = show('runs');
    const card = screen.getByRole('article', { name: 'Trip to Lisbon' });
    expect(card).toHaveTextContent('New answer');
    expect(card).toHaveTextContent('Start in Alfama.');
    fireEvent.click(within(card).getByRole('button', { name: 'Read it' }));
    expect(calls.onOpenChat).toHaveBeenCalledWith('c1');
    // Not there twice; the other one with its project.
    const recent = screen.getByRole('region', { name: 'Recent runs' });
    expect(within(recent).queryByText('Trip to Lisbon')).not.toBeInTheDocument();
    fireEvent.click(within(recent).getByRole('button', { name: /Release notes.*Cascade AI.*3h ago/ }));
    expect(calls.onOpenChat).toHaveBeenLastCalledWith('c2');
    fireEvent.click(screen.getByRole('button', { name: 'Ask Cascade anything' }));
    expect(calls.onNewChat).toHaveBeenCalled();
    await waitFor(() => expect(screen.getByText('3 of 20 today')).toBeInTheDocument());
  });

  it('says of a run what it is at, and that it waits for an answer', () => {
    show('runs', { news: newsOf(chats, [{ id: 'c2', status: 'Reading files', asks: null }]) });
    expect(screen.getByRole('article', { name: 'Release notes' })).toHaveTextContent(/Working.*Reading files.*See how it goes/);
    cleanup();
    show('inbox', { news: newsOf(chats, [{ id: 'c2', status: 'Reading files', asks: 'It has a question for you.' }]) });
    const [first, second] = screen.getAllByRole('article');
    expect(first).toHaveTextContent(/Waits for you.*It has a question for you\..*Answer/);
    expect(second).toHaveTextContent('Trip to Lisbon');
    expect(screen.getByRole('button', { name: 'Inbox, 2 new' })).toHaveAttribute('aria-current', 'page');
  });

  it('marks what is new as read, but not a question that waits', () => {
    const calls = show('inbox');
    fireEvent.click(screen.getByRole('button', { name: 'Mark all as read' }));
    expect(calls.onAllSeen).toHaveBeenCalled();
    cleanup();
    show('inbox', { news: newsOf([chats[1]!], [{ id: 'c2', status: null, asks: 'It has a question for you.' }]) });
    expect(screen.queryByRole('button', { name: 'Mark all as read' })).not.toBeInTheDocument();
    cleanup();
    show('inbox', { news: [] });
    expect(screen.getByText('Nothing new')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Inbox' })).toBeInTheDocument();
  });

  it('goes between its pages, and has everything else in All tools', () => {
    const calls = show('chats');
    expect(screen.getByText('the chats')).toBeInTheDocument();
    fireEvent.click(within(screen.getByRole('navigation', { name: 'Pages' })).getByRole('button', { name: 'Devices' }));
    expect(calls.onTab).toHaveBeenCalledWith('devices');
    fireEvent.click(screen.getByRole('button', { name: 'Search chats' }));
    expect(calls.onSearch).toHaveBeenCalled();
    for (const [name, call] of [['Files', calls.onOpenFiles], ['Skills', calls.onOpenSkills], ['Scheduled tasks', calls.onOpenSchedules], ['API keys', calls.onOpenKeys], ['Settings', calls.onOpenSettings]] as const) {
      fireEvent.click(screen.getByRole('button', { name: 'All tools' }));
      fireEvent.click(within(screen.getByRole('dialog', { name: 'All tools' })).getByRole('button', { name }));
      expect(call).toHaveBeenCalledTimes(1);
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    }
  });

  it('opens the account as a sheet with today\'s usage in plain words and grouped settings', async () => {
    const calls = show('runs');
    await waitFor(() => expect(screen.getByText('3 of 20 today')).toBeInTheDocument());
    const account = screen.getByRole('button', { name: 'Account' });
    fireEvent.click(account);
    const sheet = screen.getByRole('dialog', { name: 'Account' });
    expect(within(sheet).getByText('3 of 20')).toBeInTheDocument();
    await waitFor(() => expect(within(sheet).getByText('$1.11')).toBeInTheDocument());
    // The space comes from the layout (flex), which jsdom does not load; Chrome names it with one.
    expect(within(sheet).getByRole('button', { name: /^Memory\s*2$/ })).toBeInTheDocument();
    for (const group of ['Your data', 'Setup', 'More']) expect(within(sheet).getByRole('group', { name: group })).toBeInTheDocument();
    fireEvent.click(within(sheet).getByRole('button', { name: /Spend & savings/ }));
    expect(calls.onOpenSpend).toHaveBeenCalled();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    fireEvent.click(account);
    fireEvent.click(within(screen.getByRole('dialog', { name: 'Account' })).getByRole('button', { name: 'Sign out' }));
    expect(calls.onLogout).toHaveBeenCalled();
  });

  it('has the person\'s computers under Devices, and puts itself on the home screen where the browser lets it', async () => {
    const { watchInstall } = await import('../lib/install.js');
    watchInstall();
    show('devices');
    await waitFor(() => expect(screen.getByText('P510')).toBeInTheDocument());
    const phone = screen.getByRole('region', { name: 'This phone' });
    expect(phone).toHaveTextContent(/menu, choose Install or Add to home screen/);
    const offer = Object.assign(new Event('beforeinstallprompt', { cancelable: true }), { prompt: vi.fn().mockResolvedValue(undefined) });
    act(() => { window.dispatchEvent(offer); });
    expect(offer.defaultPrevented).toBe(true);
    await act(async () => { fireEvent.click(within(phone).getByRole('button', { name: 'Install' })); });
    expect(offer.prompt).toHaveBeenCalledTimes(1);
    act(() => { window.dispatchEvent(new Event('appinstalled')); });
    expect(phone).toHaveTextContent('Cascade is on your home screen');
  });
});
