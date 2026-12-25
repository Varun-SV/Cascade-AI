import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import type { CloudUser } from './lib/types.js';

// What matters is which of the two is fetched, and when: each is a download of its own.
const fetched: string[] = [];
const server = { user: null as unknown, wait: Promise.resolve() as Promise<void>, broken: false };

const ADA = { id: 'u1', name: 'Ada' };
const show = async () => { const { default: Root } = await import('./Root.js'); return render(<Root />); };

beforeEach(() => {
  vi.resetModules();
  // Anew for each test: a stand-in that was loaded once is not asked for again.
  vi.doMock('./App.js', () => {
    fetched.push('app');
    if (server.broken) throw new Error('Failed to fetch dynamically imported module');
    return { default: ({ user, onSignedOut }: { user: CloudUser; onSignedOut: () => void }) => <button onClick={onSignedOut}>Chats of {user.name}</button> };
  });
  vi.doMock('./components/LandingPage.js', () => {
    fetched.push('front page');
    return { default: ({ onDevLogin }: { onDevLogin: () => void }) => <button onClick={onDevLogin}>Sign in</button> };
  });
  vi.doMock('./lib/api.js', () => ({ fetchMe: async () => { await server.wait; return { user: server.user }; }, fetchConfig: async () => ({ githubEnabled: true }) }));
  window.matchMedia ??= ((q: string) => ({ matches: false, media: q, onchange: null, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, dispatchEvent: () => false })) as never;
  localStorage.clear();
  fetched.length = 0;
  Object.assign(server, { user: null, wait: Promise.resolve(), broken: false });
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

it('shows whoever is not signed in the front page, without fetching the chat app', async () => {
  await show();
  expect(await screen.findByRole('button', { name: 'Sign in' })).toBeInTheDocument();
  expect(fetched).toEqual(['front page']);
});

it('fetches the chat app at once where somebody was signed in the last time, before the server has said so', async () => {
  let answer!: () => void;
  Object.assign(server, { user: ADA, wait: new Promise<void>((r) => { answer = r; }) });
  localStorage.setItem('cascade-cloud-signed-in', '1');
  await show();
  expect(screen.getByRole('status')).toHaveTextContent('Loading Cascade…');
  await vi.waitFor(() => expect(fetched).toEqual(['app']));
  await act(async () => { answer(); });
  expect(await screen.findByRole('button', { name: 'Chats of Ada' })).toBeInTheDocument();
  expect(fetched).toEqual(['app']);
});

it('goes from one to the other when they sign in and out, and remembers which', async () => {
  await show();
  const signIn = await screen.findByRole('button', { name: 'Sign in' });
  server.user = ADA;
  fireEvent.click(signIn);
  const out = await screen.findByRole('button', { name: 'Chats of Ada' });
  expect(localStorage.getItem('cascade-cloud-signed-in')).toBe('1');
  fireEvent.click(out);
  expect(await screen.findByRole('button', { name: 'Sign in' })).toBeInTheDocument();
  expect(localStorage.getItem('cascade-cloud-signed-in')).toBeNull();
});

it('says so when a part does not arrive, with a way to try again', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  Object.assign(server, { user: ADA, broken: true });
  await show();
  expect(await screen.findByRole('alert')).toHaveTextContent('Cascade could not be loaded');
  expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
});
