import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RuntimeSession } from '../store/index.js';
import { ago, folderName, foldersOpened, projectsOf, rememberFolder } from './projects.js';

const chat = (sessionId: string, workspacePath: string, updatedAt: string): RuntimeSession => ({ sessionId, title: sessionId, workspacePath, status: 'COMPLETED', startedAt: updatedAt, updatedAt });

describe('the chats by project', () => {
  const chats = [
    chat('old', '/home/v/cascade', '2026-12-01T10:00:00Z'),
    chat('audio', '/home/v/audio', '2026-12-20T10:00:00Z'),
    chat('new', '/home/v/cascade/', '2026-12-10T10:00:00Z'),
    chat('nowhere', '', '2026-11-01T10:00:00Z'),
  ];

  it('has the open folder first, then the others by their last chat, each newest first', () => {
    const projects = projectsOf(chats, '/home/v/cascade', ['/home/v/bezier', '/home/v/audio']);
    expect(projects.map((p) => [p.name, p.open, p.chats.map((c) => c.sessionId)])).toEqual([
      ['cascade', true, ['new', 'old']], ['audio', false, ['audio']], ['Other chats', false, ['nowhere']], ['bezier', false, []],
    ]);
  });

  it('has an open folder without chats, and none open when that is not known', () => {
    expect(projectsOf([], 'C:\\work\\shop').map((p) => [p.name, p.open])).toEqual([['shop', true]]);
    expect(projectsOf(chats, '').some((p) => p.open)).toBe(false);
  });

  it('tells two of the same name apart', () => {
    expect(projectsOf([], '/a/shop', ['/b/shop', '/c/site']).map((p) => p.name)).toEqual(['a/shop', 'b/shop', 'site']);
  });

  it('names a folder by its last part', () => {
    expect([folderName('C:\\work\\shop\\'), folderName('/home/v'), folderName('/'), folderName('')]).toEqual(['shop', 'v', '/', 'Other chats']);
  });

  it('says how long ago', () => {
    const now = Date.parse('2026-12-28T12:00:00Z');
    expect(['2026-12-28T11:59:40Z', '2026-12-28T11:20:00Z', '2026-12-28T02:00:00Z', '2026-12-25T12:00:00Z', '2026-12-07T12:00:00Z', '2026-06-01T12:00:00Z', 'x'].map((t) => ago(t, now))).toEqual(['now', '40m', '10h', '3d', '3w', '7mo', '']);
  });
});

describe('the folders opened before', () => {
  beforeEach(() => {
    const kept = new Map<string, string>();
    vi.stubGlobal('localStorage', { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => { kept.set(k, v); } });
  });
  afterEach(() => { vi.unstubAllGlobals(); });

  it('are the last six, each once', () => {
    for (const f of ['/1', '/2', '/3', '/4', '/5', '/6', '/7', '/3/']) rememberFolder(f);
    expect(foldersOpened()).toEqual(['/3/', '/7', '/6', '/5', '/4', '/2']);
  });

  it('are none where what is kept cannot be read', () => {
    localStorage.setItem('cascade.recentFolders', '{');
    expect(foldersOpened()).toEqual([]);
    localStorage.setItem('cascade.recentFolders', '{"a":1}');
    expect(foldersOpened()).toEqual([]);
  });
});
