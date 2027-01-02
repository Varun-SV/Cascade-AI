import { app, ipcMain, shell, type BrowserWindow, type IpcMainInvokeEvent } from 'electron';

interface ConnectionsCore {
  unregisteredWork(): string[];
  nativeHuggingFace(): {
    view(): { login: string; ready: boolean } | null;
    disconnect(): Promise<boolean>;
  };
  connectHuggingFaceHere(opts: { open: (url: string) => Promise<void>; signal: AbortSignal }): Promise<string>;
  checkModelHere(id: string, open: (url: string) => Promise<void>, signal: AbortSignal): Promise<string>;
  connectReadApp(cfg: unknown, id: string, directory: string, open: (url: string) => Promise<void>,
    save: () => Promise<void>, signal: AbortSignal): Promise<string>;
}

/** Keep login URLs, OAuth state, tokens and file paths outside the window. */
export function registerConnectionsIpc(opts: {
  loadCore: () => unknown; mainWindow: () => BrowserWindow | null; onChanged: () => void;
  config: () => unknown; persist: () => Promise<void>;
}) {
  const core = () => opts.loadCore() as ConnectionsCore;
  let active: AbortController | undefined;
  function check(event: IpcMainInvokeEvent) {
    const win = opts.mainWindow();
    if (!win || win.isDestroyed() || win.webContents !== event.sender || event.senderFrame !== win.webContents.mainFrame) {
      throw new Error('Use the main window to manage connections.');
    }
  }
  function status() {
    const account = core().nativeHuggingFace().view();
    return { login: account?.login ?? null, ready: !!account?.ready, busy: !!active, unregistered: core().unregisteredWork() };
  }
  ipcMain.handle('connections:status', event => { check(event); return status(); });
  ipcMain.handle('connections:cancel', event => { check(event); active?.abort(); });
  ipcMain.handle('connections:change', async (event, id: unknown, disconnect: unknown) => {
    check(event);
    if (typeof id !== 'string' || active) return { ...status(), message: 'Finish the current sign-in first.' };
    const cfg = opts.config();
    const controller = new AbortController();
    active = controller;
    const open = async (url: string) => {
      check(event);
      controller.signal.throwIfAborted();
      if (new URL(url).protocol !== 'https:') throw new Error('Expected a secure sign-in page.');
      await shell.openExternal(url);
    };
    let message: string;
    try {
      if (id === 'gemini-oauth' || id === 'azure-openai') {
        message = await core().checkModelHere(id, open, controller.signal);
      } else if (id === 'huggingface') {
        if (disconnect === true) {
          message = await core().nativeHuggingFace().disconnect()
            ? 'Hugging Face disconnected.' : 'Disconnected here. Revoke access at Hugging Face too.';
        } else {
          await core().connectHuggingFaceHere({ open, signal: controller.signal });
          message = 'Hugging Face connected. See Models for available choices.';
        }
        opts.onChanged();
      } else {
        if (!cfg) throw new Error('Settings unavailable.');
        await core().connectReadApp(cfg, id, app.getPath('userData'), open, async () => {
          check(event);
          if (cfg !== opts.config()) throw new Error('Workspace changed.');
          await opts.persist();
        }, controller.signal);
        message = 'Sign-in saved. Check tools to see which reads this app allows.';
      }
    } catch (err) {
      message = err instanceof Error && err.message.endsWith('needs registration on this computer. See docs/work-connections.md.')
        ? 'This pilot needs provider registration on this computer. See docs/work-connections.md.'
        : controller.signal.aborted ? 'Sign-in cancelled.' : 'Could not complete the request. Check your account and app permissions, then try again.';
    } finally { active = undefined; }
    return { ...status(), message };
  });
}
