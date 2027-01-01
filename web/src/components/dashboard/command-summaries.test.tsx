// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { Provider } from 'react-redux';
import { io, type Socket } from 'socket.io-client';
import App from '../../App';
import { store } from '../../store';
import { EscalationCard } from './EscalationCard';
import { SettingsView } from './SettingsView';

vi.mock('socket.io-client', () => ({ io: vi.fn() }));
vi.mock('./AgentGraph', () => ({ AgentGraph: () => null }));
afterEach(() => { cleanup(); localStorage.clear(); vi.unstubAllGlobals(); });

it('queues simultaneous commands, removes only closed prompts and sends each decision for the displayed command', () => {
  localStorage.setItem('cascade_token', '');
  vi.stubGlobal('fetch', async () => Response.json({ sessions: [], nodes: [] }));
  const listeners = new Map<string, (data?: unknown) => void>();
  const emit = vi.fn();
  vi.mocked(io).mockReturnValue({
    on: (event: string, fn: (data?: unknown) => void) => listeners.set(event, fn), emit, disconnect() {},
  } as unknown as Socket);
  render(<Provider store={store}><App /></Provider>);
  const ask = (id: string) => listeners.get('permission:user-required')!({
    id, sessionId: 'run', toolName: 'shell', input: { command: 'echo ' + id }, commandSummary: 'Prints ' + id,
  });
  const close = (requestId: string, sessionId = 'run') => listeners.get('permission:closed')?.({ requestId, sessionId });
  act(() => {
    listeners.get('connect')!();
    ask('one'); ask('one'); ask('two'); ask('three'); ask('four');
    close('one', 'other'); close('three');
  });
  expect(screen.getByText('Prints one')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Deny once' }));
  expect(emit).toHaveBeenCalledWith('permission:decision', { requestId: 'one', approved: false, always: false, decidedBy: 'USER' });
  expect(screen.getByText('Prints two')).toBeTruthy();
  act(() => close('one'));
  expect(screen.getByText('Prints two')).toBeTruthy();
  act(() => close('two'));
  expect(screen.getByText('Prints four')).toBeTruthy();
  fireEvent.keyDown(window, { key: 'y', repeat: true });
  expect(screen.getByText('echo four')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Approve once' }));
  expect(emit).toHaveBeenCalledWith('permission:decision', { requestId: 'four', approved: true, always: false, decidedBy: 'USER' });
  expect(emit.mock.calls.filter(([event]) => event === 'permission:decision')).toHaveLength(2);
  expect(screen.queryByRole('dialog')).toBeNull();
});

it('shows an advisory command summary as text alongside the full command and still needs a decision', () => {
  const onDecide = vi.fn();
  const commandSummary = 'Deletes <b>all</b> the untracked files.';
  const request = {
    id: 'one', requestedBy: 'worker', parentT2Id: 'manager', toolName: 'shell', isDangerous: true,
    input: { command: 'git clean -fd' }, subtaskContext: 'Clean build files', sectionContext: 'Build', commandSummary,
  };
  const { rerender } = render(<EscalationCard request={request} onDecide={onDecide} />);
  expect(screen.getByText(request.input.command)).toBeTruthy();
  expect(screen.getByText(commandSummary)).toBeTruthy();
  expect(onDecide).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Deny once' }));
  expect(onDecide).toHaveBeenCalledWith(false, false);
  rerender(<EscalationCard request={{ ...request, localOnly: true }} onDecide={onDecide} />);
  expect(screen.queryByText(commandSummary)).toBeNull();
});

it('saves only the command summaries preference through the same settings channel as desktop', async () => {
  vi.stubGlobal('fetch', async () => Response.json([]));
  let read = (_: object) => {};
  const changed = vi.fn(async (_event, update) => ({ snapshot: update }));
  const socket = {
    connected: true,
    on(event: string, callback: typeof read) { if (event === 'config:current') read = callback; },
    off() {},
    emit(event: string) { if (event === 'config:get') read({ advanced: { autonomy: 'auto' } }); },
    timeout() { return this; },
    emitWithAck: changed,
  } as unknown as Socket;
  render(<Provider store={store}><SettingsView token="" socket={socket} /></Provider>);
  fireEvent.click(screen.getByRole('button', { name: /Advanced/ }));
  const toggle = screen.getByRole('checkbox', { name: 'Command summaries' }) as HTMLInputElement;
  expect(toggle.checked).toBe(false);
  fireEvent.click(toggle);
  await waitFor(() => expect(toggle.checked).toBe(true));
  expect(changed).toHaveBeenCalledWith('config:update', { advanced: { commandSummaries: true } });
});
