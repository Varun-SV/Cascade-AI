// The GitHub Copilot plan, wired to Electron.

import { BrowserWindow, ipcMain, shell } from 'electron';
import { createCopilotPlan, type CopilotCore } from './copilot-plan';

export function registerCopilotIpc(opts: { loadCore: () => unknown; mainWindow: () => BrowserWindow | null; onChanged: () => void | Promise<void> }): void {
  const plan = createCopilotPlan({
    core: opts.loadCore() as CopilotCore,
    openExternal: (url) => shell.openExternal(url),
    onChanged: opts.onChanged,
    notify: (view) => {
      const win = opts.mainWindow();
      if (win && !win.isDestroyed()) win.webContents.send('copilot:changed', view);
    },
  });
  ipcMain.handle('copilot:status', () => plan.status());
  ipcMain.handle('copilot:connect', () => plan.connect());
  ipcMain.handle('copilot:cancel', () => plan.cancel());
  ipcMain.handle('copilot:disconnect', () => plan.disconnect());
  ipcMain.handle('copilot:quotas', () => plan.quotas());
  ipcMain.handle('copilot:open', (_e, page: unknown) => plan.open(page));
}
