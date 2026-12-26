// The OpenRouter account, wired to Electron.

import { ipcMain, shell, type BrowserWindow } from 'electron';
import { createOpenRouterAccount, type OpenRouterCore } from './openrouter-account';

export function registerOpenRouterIpc(opts: { loadCore: () => unknown; mainWindow: () => BrowserWindow | null; key: () => string | undefined; keep: (key: string | undefined) => Promise<void> }): void {
  const account = createOpenRouterAccount({
    core: opts.loadCore() as OpenRouterCore,
    openExternal: (url) => shell.openExternal(url),
    key: opts.key,
    keep: opts.keep,
    notify: (view) => {
      const win = opts.mainWindow();
      if (win && !win.isDestroyed()) win.webContents.send('openrouter:changed', view);
    },
  });
  ipcMain.handle('openrouter:status', () => account.status());
  ipcMain.handle('openrouter:connect', () => account.connect());
  ipcMain.handle('openrouter:cancel', () => account.cancel());
  ipcMain.handle('openrouter:disconnect', () => account.disconnect());
  ipcMain.handle('openrouter:left', () => account.left());
  ipcMain.handle('openrouter:open', (_e, page: unknown) => account.open(page));
}
