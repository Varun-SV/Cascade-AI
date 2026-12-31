import { PassThrough } from 'node:stream';
import React from 'react';
import { render } from 'ink';
import { expect, it, vi } from 'vitest';
import type { CascadeConfig } from '../../types.js';
import { FolderPreview } from '../preview.js';
import { Repl } from './index.js';

// The real slash-command handlers with a local session list and no provider or browser.
const ui = vi.hoisted(() => ({ submit: undefined as undefined | ((line: string) => Promise<void>), ready: false }));
vi.mock('../components/SafeTextInput.js', () => ({
  SafeTextInput: ({ onSubmit }: { onSubmit: typeof ui.submit }) => { ui.submit = onSubmit; return null; },
}));
vi.mock('../../core/cascade.js', () => ({
  Cascade: class {
    getRouter() { return { setSpending() {}, on() {} }; }
    on() {} setRemoteWorkspaceMedia() {} getAutonomy() { return 'manual'; }
    async init() { ui.ready = true; } async close() {}
  },
}));
vi.mock('../../cloud/client.js', () => ({ CloudClient: { fromSession: () => null } }));
vi.mock('../../core/router/spending.js', () => ({ SpendLog: { ofThisComputer: () => ({ for: () => null }) } }));
vi.mock('../../memory/store.js', () => ({
  MemoryStore: class {
    getSession(id: string) { return id === 'saved' ? { id, title: 'Saved', messages: [] } : null; }
    listRuntimeNodes() { return []; } listRuntimeNodeLogs() { return []; }
    listIdentities() { return []; } getCachedModels() { return []; }
    updateSession() {} upsertRuntimeSession() {} branchSession() {} close() {}
  },
}));

it('retires the preview only when /resume or /branch changes chats', async () => {
  const stdin = Object.assign(new PassThrough(), { isTTY: true, setRawMode() {}, ref() {}, unref() {} });
  const stdout = Object.assign(new PassThrough(), { columns: 100, rows: 30 });
  stdout.resume();
  const close = vi.spyOn(FolderPreview.prototype, 'close');
  const config = { providers: [], models: {}, budget: {} } as unknown as CascadeConfig;
  const app = render(React.createElement(Repl, { config, workspacePath: process.cwd(), themeName: 'cascade' }),
    { stdin: stdin as never, stdout: stdout as never, patchConsole: false });
  try {
    await vi.waitFor(() => expect(ui.ready && ui.submit).toBeTruthy(), { timeout: 5000 });
    await ui.submit!('/branch'); // Nothing saved yet.
    await ui.submit!('/resume absent');
    expect(close).not.toHaveBeenCalled();
    await ui.submit!('/resume saved');
    expect(close).toHaveBeenCalledTimes(1);
    await ui.submit!('/resume saved');
    expect(close).toHaveBeenCalledTimes(1);
    await ui.submit!('/branch');
    expect(close).toHaveBeenCalledTimes(2);
  } finally {
    app.unmount();
    close.mockRestore();
  }
}, 15_000);
