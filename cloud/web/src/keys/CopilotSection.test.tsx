import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { takeCopilotReturn, useCopilot, withCopilot, type CopilotView } from '../lib/copilot.js';
import KeyVault from './KeyVault.js';

const view = (over: Partial<CopilotView> = {}): CopilotView => ({ offered: true, login: null, ready: false, preparing: false, ...over });
/** Answers as the server would, one after another for the same address, the last for good. */
function server(...views: CopilotView[]) {
  const asked: string[] = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    asked.push(`${init?.method ?? 'GET'} ${url}`);
    if (url === '/api/copilot/left') return new Response(JSON.stringify({ left: ['premium interactions: 75 % left'] }));
    if (init?.method === 'DELETE') return new Response(JSON.stringify(view()));
    return new Response(JSON.stringify(url !== '/api/copilot' ? {} : views.length > 1 ? views.shift() : views[0]));
  }));
  return asked;
}
const KEY = { type: 'openai' as const, apiKey: 'k' };
function Page({ offered = true, keys = [KEY] }: { offered?: boolean; keys?: Array<typeof KEY> }) {
  const copilot = useCopilot(offered);
  return (<><output data-testid="run">{withCopilot(keys, copilot).map((p) => p.type).join(' ')}</output><KeyVault keys={keys} onChange={() => {}} webSearch={null} onWebSearchChange={() => {}} copilot={copilot} /></>);
}
const run = () => screen.getByTestId('run').textContent;

beforeEach(() => { localStorage.clear(); });
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); window.history.replaceState({}, '', '/'); });

describe('GitHub Copilot under API keys', () => {
  it('is offered beside the first key, and says first where what one asks goes', async () => {
    server(view());
    render(<Page keys={[]} />);
    expect(await screen.findByRole('link', { name: 'Continue with GitHub Copilot' })).toHaveAttribute('href', '/auth/copilot');
    expect(screen.getByText(/sent to GitHub and counts against your plan/)).toHaveTextContent(/may use it to train its models unless you switch that off/);
    expect(run()).toBe('');
  });

  it('is not there, nor asked about, on a server that doesn\'t offer it', () => {
    const asked = server(view());
    render(<Page offered={false} />);
    expect(screen.queryByText('GitHub Copilot')).not.toBeInTheDocument();
    expect(asked.filter((a) => a.includes('copilot'))).toEqual([]);
  });

  it('is part of a run once it is connected, unless it is switched off in this browser', async () => {
    server(view({ login: 'octo', ready: true }));
    const page = render(<Page />);
    expect(await screen.findByText('connected as octo')).toBeVisible();
    expect(run()).toBe('openai copilot');
    fireEvent.click(screen.getByRole('checkbox', { name: /Use it for my runs/ }));
    expect(run()).toBe('openai');
    page.unmount();
    render(<Page />);
    expect(await screen.findByRole('checkbox', { name: /Use it for my runs/ })).not.toBeChecked();
    expect(run()).toBe('openai');
    fireEvent.click(screen.getByRole('button', { name: 'What is left of my plan' }));
    expect(await screen.findByText('premium interactions: 75 % left')).toBeVisible();
  });

  it('asks again while the server fetches what it needs, and stops then', async () => {
    vi.useFakeTimers();
    const asked = server(view({ login: 'octo', preparing: true }), view({ login: 'octo', preparing: true }), view({ login: 'octo', ready: true }));
    render(<Page />);
    await act(async () => { await vi.advanceTimersByTimeAsync(10); });
    expect(screen.getByText(/The server is fetching/)).toBeInTheDocument();
    for (let i = 0; i < 8; i++) await act(async () => { await vi.advanceTimersByTimeAsync(2_500); });
    expect(screen.queryByText(/The server is fetching/)).not.toBeInTheDocument();
    expect(asked.filter((a) => a === 'GET /api/copilot')).toHaveLength(3);
  });

  it('says when the server could not fetch what it needs, and asks no more by itself', async () => {
    vi.useFakeTimers();
    const asked = server(view({ login: 'octo', preparing: true }), view({ login: 'octo', failed: true }));
    render(<Page />);
    for (let i = 0; i < 6; i++) await act(async () => { await vi.advanceTimersByTimeAsync(2_500); });
    expect(screen.getByRole('alert')).toHaveTextContent('could not fetch what it needs for Copilot. It tries again with your next run.');
    expect(screen.queryByText(/The server is fetching/)).not.toBeInTheDocument();
    expect(screen.getByText('connected as octo')).toBeInTheDocument();
    expect(run()).toBe('openai copilot');
    expect(asked.filter((a) => a === 'GET /api/copilot')).toHaveLength(2);
  });

  it('is gone after disconnecting, and says so when a sign-in ran out', async () => {
    const asked = server(view({ login: 'octo', ready: true }));
    render(<Page />);
    fireEvent.click(await screen.findByRole('button', { name: 'Disconnect' }));
    await waitFor(() => expect(run()).toBe('openai'));
    expect(asked).toContain('DELETE /api/copilot');
    cleanup();
    server(view({ login: 'octo' }));
    render(<Page />);
    expect(await screen.findByText('The sign-in as octo has run out.')).toBeVisible();
    expect(run()).toBe('openai');
  });

  it('reads what GitHub\'s redirect came back with once, and leaves the rest of the address', () => {
    window.history.replaceState({}, '', '/?copilot=connected&chat=c1#x');
    expect([takeCopilotReturn(), takeCopilotReturn()]).toEqual(['connected', null]);
    expect(window.location.search + window.location.hash).toBe('?chat=c1#x');
    window.history.replaceState({}, '', '/?copilot=%3Cb%3E');
    expect(takeCopilotReturn()).toBe('failed');
  });
});
