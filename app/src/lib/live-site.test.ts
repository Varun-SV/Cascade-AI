import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadTranscript, runEnded, runStarted, setWorkspacePath, siteChanged, store } from '../store/index.js';
import { askAboutSite } from './begin-message.js';
import { unsent } from './unsent.js';

describe('a website in the open folder', () => {
  afterEach(() => { store.dispatch(runEnded()); });

  it('tracks the current run, even if the same file changes without changing its length', () => {
    const here = { sessionId: 'ours', folder: '/work', page: 'site/index.html' };
    const site = () => store.getState().app.liveSite;
    store.dispatch(setWorkspacePath(here.folder));
    store.dispatch(runStarted({ sessionId: here.sessionId }));
    store.dispatch(siteChanged({ ...here, sessionId: 'other' }));
    expect(site()).toBeNull();
    store.dispatch(siteChanged({ ...here, folder: '/other' }));
    expect(site()).toBeNull();
    store.dispatch(siteChanged({ ...here }));
    const first = site();
    expect(first).toEqual(here);
    store.dispatch(siteChanged({ ...here }));
    expect(site()).not.toBe(first);
    store.dispatch(setWorkspacePath('/other'));
    expect(site()).toBeNull();
  });

  it('keeps the selected part as well as a draft already in the message box', () => {
    store.dispatch(loadTranscript({ sessionId: 'draft', messages: [{ id: '1', role: 'user', content: 'Build it', timestamp: 1 }] }));
    unsent.set('draft', { text: 'Keep the photos.' });
    vi.stubGlobal('document', { querySelector: () => null });
    try {
      askAboutSite('In index.html, change this part (h1): ');
      expect(unsent.of('draft').text).toBe('Keep the photos.\nIn index.html, change this part (h1): ');
    } finally { vi.unstubAllGlobals(); }
  });
});
