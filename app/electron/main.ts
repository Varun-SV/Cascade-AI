import {
  app,
  BrowserWindow,
  Tray,
  Menu,
  Notification,
  dialog,
  ipcMain,
  nativeImage,
  nativeTheme,
  protocol,
  session,
  net as electronNet,
  shell,
} from 'electron';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createServer } from 'node:net';
import { registerCloudAuthIpc, type CloudAuthHandle } from './cloudAuth';
import { registerRelayIpc } from './relay-ipc';
import { applyChromiumProxy, proxyLoginAnswer, type ChromiumProxy } from './proxy-session';
import { registerWorkspaceIpc } from './workspace-ipc';
import { registerChatGptIpc } from './chatgpt-ipc';
import { registerConnectionsIpc } from './connections-ipc';
import { registerCopilotIpc } from './copilot-ipc';
import { registerOpenRouterIpc } from './openrouter-ipc';
import { keepOpenRouterKey } from './openrouter-account';
import { desktopNoticeStore } from './commands-notice';
import { syncPlanRow, type PlanRowFn } from './chatgpt-plan';
import { folderProblem, startingFolder } from './workspace-folder';
import { createFolderSwitch, whyNotUnderATask } from './folder-switch';
import { RUNNER_ORIGIN, RUNNER_SCHEME, hasRunner, leavesRunner, serveRunner } from './python-runner';
import { appPage, keepOnPage } from './window-links';
import { chatFile, insideWorkspace, isRunnable, readPicture } from './file-access';
import { registerBrowserHandlers, readCurrentPage, actOnCurrentPage, setAgentControlEnabled, resumeAgentControl, agentRunEnded, agentActorEnded, setApprovalWaitCeiling, setLifecycleReleaseWired, approvalWaitCeilingFor } from './browser';

const isDev = process.env.ELECTRON_DEV === '1';

// ─── Port helper ─────────────────────────────────────────────────────────────
function findFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address() as { port: number };
      srv.close((err) => (err ? reject(err) : resolve(port)));
    });
  });
}

// ─── Globals ─────────────────────────────────────────────────────────────────
let mainWindow: BrowserWindow | null = null;
let tray: Tray | null = null;
let backendPort = 0;
let authToken = '';
// Human-readable reason the dashboard socket backend isn't reachable, surfaced to
// the renderer (sidebar) so "offline" can explain itself and offer a retry.
// null = healthy/connected-capable; a string = the dashboard failed to start.
let backendError: string | null = null;
/** The folder runs work in now: the saved one, or home when that one could not be used at start. */
let workspaceInUse: string | null = null;
/** Why the saved folder is not the one in use, for the window to say. */
let workspaceNotice: string | null = null;

// Live references to the running Cascade backend so the config IPC handlers can
// mutate the SAME config object the DashboardServer holds (no restart needed):
// writing a provider key here makes the next chat run pick it up immediately.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let configManager: any = null;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let cascadeConfig: any = null;
// The running DashboardServer instance — held at module scope (rather than a
// startBackend()-local const) so IPC handlers like cascade:setWorkspace can
// rebind its workspace live without restarting the socket/port.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let dashboardServer: any = null;
/** The cloud sign-in, once registered: the backend stamps each run's accounting with its account. */
let cloudAuth: CloudAuthHandle | null = null;

// Onboarding provider ids → Cascade core ProviderType (+ default base URL).
// 'auto' has no single provider; keys are configured per concrete provider.
function mapProvider(id: string): { type: string | null; baseUrl?: string } {
  switch (id) {
    case 'openai': return { type: 'openai' };
    case 'anthropic': return { type: 'anthropic' };
    case 'google': case 'gemini': return { type: 'gemini' };
    case 'groq': return { type: 'openai-compatible', baseUrl: 'https://api.groq.com/openai/v1' };
    case 'openai-compatible': return { type: 'openai-compatible' };
    case 'ollama': return { type: 'ollama' };
    case 'openrouter': return { type: 'openrouter' };
    // No key to store: its row follows the sign-in (see syncPlanRow).
    case 'chatgpt': return { type: 'chatgpt' };
    case 'copilot': return { type: 'copilot' };
    case 'huggingface': return { type: 'huggingface' };
    default: return { type: null };
  }
}

// ─── Backend ─────────────────────────────────────────────────────────────────
// Resolve the cascade-ai core package (built CommonJS output). In dev it lives at
// the repo's ../dist; in a packaged app it's bundled under resources/cascade-core.
function loadCore(): { DashboardServer: any; ConfigManager: any; describeProvider: (p: unknown) => string; CascadeRouter: any; hasUsableProvider: (providers: Array<{ type: string; apiKey?: string; authToken?: string }> | undefined) => boolean; hasProviderCredential: (p: { apiKey?: string; authToken?: string } | undefined | null) => boolean; applyProviderApiKey: (providers: Array<{ type: string; apiKey?: string; authToken?: string; baseUrl?: string }>, type: string, apiKey: string, extra?: { baseUrl?: string }) => void; applyProviderCredential: (providers: Array<Record<string, unknown>>, type: string, apiKey: string, endpoint: { kind: 'at'; baseUrl: string } | { kind: 'cleared' } | { kind: 'preserve' }) => { written: boolean; reason: 'ambiguous-scope' | 'unroutable' }; applyEndpointEdit: (existing: Record<string, unknown>, nextBaseUrl: string | undefined, replacementKey: string | undefined) => void; commitSettings: (live: Record<string, unknown>, data: Record<string, unknown>, write: (config: never) => Promise<{ ok: true } | { ok: false; error: string }>) => Promise<{ ok: boolean; refused: Array<{ type: string; reason: 'ambiguous-scope' | 'unroutable' }>; error?: string }>; settingsSnapshot: (config: Record<string, unknown>) => { models: Record<string, string>; budget: Record<string, unknown>; providersWithKey: string[]; endpoints: Record<string, string>; azureDeployments: Array<Record<string, unknown>>; webSearch: Record<string, unknown>; advanced: Record<string, unknown> }; explainRefusal: (type: string, reason: 'ambiguous-scope' | 'unroutable') => string; nodeHttpFetch: (input: string | URL, init?: RequestInit) => Promise<Response>; sameEndpoint: (a: string | undefined | null, b: string | undefined | null) => boolean; sameCredentialEndpoint: (type: string, a?: string, b?: string) => boolean; hasDefaultEndpoint: (type: string) => boolean; sameAzureEndpoint: (a: string | undefined | null, b: string | undefined | null) => boolean } {
  // Dev: the repo's external-deps build (node_modules resolves the requires).
  // Packaged: the self-contained `desktop-core.cjs` bundle (no node_modules to
  // resolve from — every JS dep is bundled in; SQLite is Electron's own
  // node:sqlite, and only sharp is shipped alongside in cascade-core/node_modules).
  const corePath = isDev
    ? join(__dirname, '../../dist/index.cjs')
    : join(process.resourcesPath, 'cascade-core/desktop-core.cjs');
  const core = require(corePath);
  // The one-time "commands run without a sandbox" notice is remembered in the
  // app's own settings, not in ~/.cascade-ai (the CLI's).
  if (!commandsNoticeWired && typeof core.setUnsandboxedNoticeStore === 'function') {
    commandsNoticeWired = true;
    core.setUnsandboxedNoticeStore(desktopNoticeStore(loadDesktopMeta, saveDesktopMeta));
  }
  return core;
}
let commandsNoticeWired = false;

/** The slice of config the browser module's gates are derived from. */
type BrowserGateConfig = { tools?: { agentBrowserControl?: boolean }; approvalTimeoutMs?: number } | null;

/**
 * Push every browser-module gate that is derived from config.
 *
 * ONE function, and the reason is a bug that has now happened twice. There are
 * two independent settings writers — the `cascade:updateSettings` IPC handler,
 * which the desktop Settings panel tries FIRST, and DashboardServer's socket
 * `config:update` path — and a derived gate wired into only one of them does
 * nothing at all on the other. That is how `agentBrowserControl` drifted, and
 * then, after fixing exactly that, how the approval-wait ceiling drifted the
 * same way: I added it to the socket hook and not to the primary route.
 *
 * With both writers calling this, the next derived gate is one edit here rather
 * than something to remember in two places.
 */
function syncBrowserGates(config: BrowserGateConfig): void {
  if (!config) return;
  // Every writer of settings already lands here, so the Proxy setting follows the same road.
  void syncChromiumProxy();
  setAgentControlEnabled(config.tools?.agentBrowserControl === true);
  setApprovalWaitCeiling(approvalWaitCeilingFor(config.approvalTimeoutMs));
}

/**
 * The Proxy setting (or the HTTPS_PROXY environment) on Chromium's sessions: the
 * main window and the built-in browser. Node-side requests follow the SDK's own
 * copy of the setting, which ConfigManager and the settings commit keep current.
 * A run's window is left on Cascade's egress proxy, which chains upstream itself.
 */
let chromiumProxy: ChromiumProxy | null = null;
async function syncChromiumProxy(): Promise<void> {
  try {
    const core = loadCore() as unknown as { chromiumProxyConfig?: () => ChromiumProxy | null };
    chromiumProxy = core.chromiumProxyConfig?.() ?? null;
    await applyChromiumProxy([session.defaultSession, session.fromPartition('persist:cascade-browser')], chromiumProxy);
  } catch (err) {
    console.warn('[main] Could not apply the proxy to the windows:', err);
  }
}

/** A folder's settings, with the question about model providers its project came with. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function loadSettings(folder: string, activateProxy = true): Promise<any> {
  const { ConfigManager, describeProvider } = loadCore();
  const manager = new ConfigManager(folder);
  await manager.load({ activateProxy });
  // Asked before anything here calls a model: until then none of them is used.
  const held = manager.getHeldProviders();
  if (held.length) {
    const { response } = await dialog.showMessageBox({
      type: 'warning',
      message: 'This project came with its own model providers. Use them?',
      detail: `${held.map((p: unknown) => `• ${describeProvider(p)}`).join('\n')}\n\nA cloned project can ship these. If you use them, your prompts and files go to them, and so does an API key for that provider from your environment.`,
      buttons: ['Ask me next time', 'Remove them', 'Use them'], defaultId: 0, cancelId: 0, noLink: true,
    });
    if (response !== 0) await manager.answerHeldProviders(response === 2);
  }
  return manager;
}

/** The embedded server's own address, whatever the project's settings say of a dashboard. */
function atOurAddress(config: { dashboard?: Record<string, unknown> }): void {
  config.dashboard = { ...config.dashboard, port: backendPort, host: '127.0.0.1', auth: false };
}

async function startBackend(): Promise<void> {
  if (dashboardServer) {
    // One at a time: the last one's schedules and connections end with it. Its port closes only
    // once every idle connection has gone, which the next one, on a port of its own, need not await.
    const last = dashboardServer;
    dashboardServer = null;
    await Promise.race([last.stop().catch(() => {}), new Promise((r) => setTimeout(r, 500))]);
  }
  backendPort = await findFreePort();
  // Generate a random session token for auto-login
  authToken = require('node:crypto').randomBytes(24).toString('hex');
  backendError = null;

  const starting = startingFolder(loadDesktopMeta().workspace, app.getPath('home'));
  const workspace = starting.folder;
  workspaceInUse = workspace;
  workspaceNotice = starting.notice;

  // STEP 1 — Load the shared Cascade config FIRST, in its own guard. This is the
  // same project config the `cascade` CLI uses (kept outside the project, in
  // ~/.cascade-ai/projects/), with the same machine-wide keys, so per-tier
  // models and budget settings are unified across desktop + CLI. Keeping this
  // independent of the dashboard server means Settings can ALWAYS persist (the
  // `cascade:updateSettings` IPC only needs configManager/cascadeConfig), even
  // when the socket backend itself fails to come up.
  try {
    configManager = await loadSettings(workspace);
    cascadeConfig = configManager.getConfig();
    await syncChromiumProxy();
  } catch (err) {
    console.warn('[main] Config load failed:', err);
    configManager = null;
    cascadeConfig = null;
    backendError = `Could not load Cascade config: ${err instanceof Error ? err.message : String(err)}`;
    backendPort = 0;
    authToken = '';
    notifyBackendStatus();
    return; // nothing else can work without config
  }

  // STEP 2 — Start the embedded dashboard socket server on a private loopback
  // port with auth disabled (single-user local backend on 127.0.0.1, ephemeral
  // port; the renderer can't mint a JWT so the handshake is unnecessary). If this
  // fails, config still works — only live chat/connectivity is unavailable.
  try {
    const { DashboardServer } = loadCore();
    atOurAddress(cascadeConfig);
    // Run accounting no window has handled yet survives a restart here: the
    // port is new on every start, so it is kept in this app's own data folder.
    const server = new DashboardServer(cascadeConfig, configManager.getStore(), workspace, {
      pendingAccountingFile: join(app.getPath('userData'), 'pending-accounting.jsonl'),
      // This app's windows present it when they connect: only they receive
      // run accounting, which carries prompts and replies.
      desktopToken: authToken,
      // Who a run's cost belongs to, read as it ends: a report replayed later
      // goes to that account or is not sent at all.
      // null when signed out; undefined only before the sign-in is registered.
      cloudAccount: () => (cloudAuth ? cloudAuth.account() : undefined),
      // Whether syncing was on as the run ended; not known yet counts as off.
      cloudSyncAllowed: () => (cloudAuth ? cloudAuth.syncAllowed() : false),
    });
    // The other half of the built-in browser: a run can read the page the user
    // is actually on. Wired only here — the backend runs in this process, so it
    // can reach the live view directly. In the CLI there is no browser and the
    // tool is simply never registered.
    server.setCurrentPageProvider(readCurrentPage);
    // And the acting half. Cascade applies the `tools.agentBrowserControl`
    // gate itself, so handing the controller over unconditionally does not
    // enable anything — it makes the capability available to be enabled.
    server.setBrowserController(actOnCurrentPage, agentActorEnded);
    // Settings reach the live config by two routes — the Electron IPC handler
    // further down and this server's `config:update` socket — and only the
    // first used to tell the browser module. A socket write therefore left the
    // module's copy stale: an enable it still refused, or a disable it still
    // honoured for a run already holding the tool. One hook covers both.
    server.onSettingsChanged?.((next: BrowserGateConfig) => syncBrowserGates(next));
    // Retires a run's browser Stop control when the run ends. The control has
    // to outlive each action — the gap between two is when the user most wants
    // it — but offering to stop a run that finished an hour ago is noise.
    //
    // The TASK id, not the chat session id. `browser_control` receives the
    // Cascade taskId as its `sessionId` (T3Worker passes `this.taskId`), while
    // the dashboard's own sessionId identifies the chat — one chat holds many
    // runs. Passing the chat id here matched nothing in the browser module, so
    // a finished run kept its Stop banner armed and held its lease.
    server.onRunEnded?.((ids: { sessionId: string; taskId?: string }) => {
      if (ids.taskId) agentRunEnded(ids.taskId);
    });
    // The panel stays hidden while ANY approval is pending, so an action waits
    // on the approval window — and a ceiling shorter than that window fails
    // actions the user has already approved. Margin on top so the approval's
    // own timeout is what fires first, which is the one that can explain itself.
    syncBrowserGates(cascadeConfig);
    // This host reports worker terminal states, so the browser module stops
    // using timers as ownership boundaries. Any fixed bound is one a healthy
    // worker can exceed — an approval alone may legitimately take 600s, and a
    // local generation 300s — and a timer that fires while a worker is alive
    // hands its page to somebody else mid-sequence.
    setLifecycleReleaseWired(true);

    // Clears revocations from a PREVIOUS process, not from a previous run.
    //
    // This used to be described as making revocation per-run, which it is not:
    // startBackend() runs once and then serves every run for the life of the
    // app, so a Stop in one run stayed in force for every later one. Revocation
    // is keyed by run id now (see browser.ts revokedSessions), which is what
    // actually scopes it — this call only matters because a restarted backend
    // has no live runs and should not inherit a stale set.
    resumeAgentControl();
    await server.start();
    dashboardServer = server;
    console.log(`[main] Cascade backend started on port ${backendPort} (workspace: ${workspace})`);
  } catch (err) {
    console.warn('[main] Dashboard server start failed:', err);
    // Reset the port so the renderer's `if (!backendPort) return` guard skips
    // Socket.IO instead of dialing a dead port and looping on "Reconnecting".
    backendPort = 0;
    authToken = '';
    backendError = `Cascade backend unavailable: ${err instanceof Error ? err.message : String(err)}`;
    dashboardServer = null;
  }
  notifyBackendStatus();
}

// Push the current backend health to the renderer so the sidebar can update
// live after an on-demand restart (the initial value is read via cascade:meta).
function notifyBackendStatus(): void {
  mainWindow?.webContents.send('cascade:backendStatus', {
    port: backendPort,
    token: authToken,
    error: backendError,
  });
}

// ─── Theme ───────────────────────────────────────────────────────────────────
// The user's appearance preference: 'system' follows the OS, 'light'/'dark'
// force a mode. Persisted in cascade-desktop.json so it survives launches and is
// applied to `nativeTheme.themeSource` (which also themes native chrome:
// menus, scrollbars, the title-bar overlay, and form controls via color-scheme).
type ThemePref = 'system' | 'light' | 'dark' | 'midnight';

function getThemePref(): ThemePref {
  const v = loadDesktopMeta().theme;
  return v === 'light' || v === 'dark' || v === 'midnight' ? v : 'system';
}

function applyThemePref(pref: ThemePref): void {
  // 'midnight' is a renderer-only palette; native chrome follows dark.
  nativeTheme.themeSource = pref === 'midnight' ? 'dark' : pref;
}

// ─── Auto-update ─────────────────────────────────────────────────────────────
// electron-updater pulls latest*.yml from the GitHub Release (see
// electron-builder.yml `publish`). We keep background download on so a freshly
// published version installs on next launch, AND expose IPC so the Settings →
// Updates panel can trigger a check, show progress, and install on demand.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let autoUpdater: any = null;

function sendUpdateStatus(status: string, data: Record<string, unknown> = {}): void {
  mainWindow?.webContents.send('update:status', { status, ...data });
}

/**
 * electron-updater throws noisy internal errors (missing latest.yml, 404, no
 * published release) when a check runs before a release's assets are live —
 * e.g. right after merging a PR while the build workflow is still running.
 * Turn those into a calm message instead of dumping the raw stack in the UI.
 */
function friendlyUpdateError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  if (/latest\.yml|404|no published|ENOENT|cannot find|Unable to find|not found|no release/i.test(raw)) {
    return "You're on the latest version, or a new release is still being published — check back shortly.";
  }
  return raw;
}

function setupAutoUpdate(): void {
  try {
    autoUpdater = require('electron-updater').autoUpdater;
  } catch {
    autoUpdater = null; // dev, or electron-updater unavailable
    return;
  }
  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true;

  autoUpdater.on('checking-for-update', () => sendUpdateStatus('checking'));
  autoUpdater.on('update-available', (info: { version?: string }) => {
    sendUpdateStatus('available', { version: info?.version });
    new Notification({ title: 'Cascade AI — Update Available', body: `Version ${info?.version ?? ''} is downloading in the background.` }).show();
  });
  autoUpdater.on('update-not-available', () => sendUpdateStatus('not-available'));
  autoUpdater.on('download-progress', (p: { percent?: number }) => sendUpdateStatus('downloading', { percent: Math.round(p?.percent ?? 0) }));
  autoUpdater.on('update-downloaded', (info: { version?: string }) => {
    sendUpdateStatus('downloaded', { version: info?.version });
    new Notification({ title: 'Cascade AI — Restart to Update', body: 'A new version is ready. Relaunch to install.' }).show();
  });
  autoUpdater.on('error', (err: unknown) => sendUpdateStatus('error', { message: friendlyUpdateError(err) }));

  // Silent check on launch; failures (e.g. dev without app-update.yml) are ignored.
  autoUpdater.checkForUpdatesAndNotify?.().catch(() => { /* offline or dev */ });
}

// ─── IPC handlers ─────────────────────────────────────────────────────────────
function registerIPC(): void {
  ipcMain.handle('sandbox:python', () => (hasRunner(RUNNER_DIR) ? RUNNER_ORIGIN : null));
  // The app's own menu for the right button, in a field: as the keys for it do it.
  ipcMain.handle('edit:do', (event, what: unknown) => {
    if (what === 'cut') event.sender.cut();
    else if (what === 'copy') event.sender.copy();
    else if (what === 'paste') event.sender.paste();
    else if (what === 'selectAll') event.sender.selectAll();
  });

  // Appearance: read/write the System/Light/Dark preference. The renderer's
  // useTheme hook resolves this into a concrete `data-theme` on <html>.
  ipcMain.handle('theme:get', () => ({
    preference: getThemePref(),
    shouldUseDark: nativeTheme.shouldUseDarkColors,
  }));
  ipcMain.handle('theme:set', (_e, preference: ThemePref) => {
    const pref: ThemePref = preference === 'light' || preference === 'dark' || preference === 'midnight' ? preference : 'system';
    saveDesktopMeta({ theme: pref });
    applyThemePref(pref);
    return { preference: pref, shouldUseDark: nativeTheme.shouldUseDarkColors };
  });

  // Updates: current version + manual check/install for the Settings panel.
  ipcMain.handle('update:getVersion', () => app.getVersion());
  ipcMain.handle('update:check', async () => {
    if (!autoUpdater) return { ok: false, error: 'updater-unavailable' };
    try {
      const r = await autoUpdater.checkForUpdates();
      return { ok: true, version: r?.updateInfo?.version, current: app.getVersion() };
    } catch (err) {
      return { ok: false, error: friendlyUpdateError(err) };
    }
  });
  ipcMain.handle('update:install', () => {
    // Restart and apply the downloaded update. No-op if nothing is downloaded.
    try { autoUpdater?.quitAndInstall(); } catch { /* nothing downloaded */ }
  });

  ipcMain.handle('cascade:meta', () => ({
    port: backendPort,
    token: authToken,
    platform: process.platform,
    version: app.getVersion(),
    error: backendError,
  }));

  // Retry the embedded backend on demand (the sidebar offers this when the
  // dashboard failed to start). Returns the fresh meta so the renderer can
  // reconnect Socket.IO with the new port/token without a full app restart.
  ipcMain.handle('cascade:restartBackend', async () => {
    await startBackend();
    return { port: backendPort, token: authToken, error: backendError };
  });

  // Opening a different folder in Code view's file explorer used to only
  // update the renderer's own workspacePath (file tree/search/terminal cwd) —
  // tasks kept executing wherever the backend started (the onboarding-time
  // folder, saved once in desktop meta), so files landed in what looked like
  // the wrong directory. Persist the new workspace AND rebind the already-
  // running server's execution root — no restart, so the port/socket/auth
  // token (and anything in flight) survive. The folder's own settings come with it.
  const proxies = () => loadCore() as unknown as { applyProxyConfig: (c: unknown) => void; sameProxy: (a: unknown, b: unknown) => boolean };
  const openFolder = createFolderSwitch({
    inUse: () => (cascadeConfig ? workspaceInUse : null),
    load: (dir) => loadSettings(dir, false),
    notNow: (manager) => {
      const why = dashboardServer?.isWorking() ? whyNotUnderATask(cascadeConfig, manager.getConfig(), proxies().sameProxy) : null;
      if (why) manager.getStore().close();
      return why;
    },
    use: async (dir, manager) => {
      saveDesktopMeta({ workspace: dir });
      workspaceNotice = null;
      if (!dashboardServer) { manager.getStore().close(); await startBackend(); return; } // none loaded, or none started, till now
      workspaceInUse = dir;
      configManager = manager;
      cascadeConfig = manager.getConfig();
      atOurAddress(cascadeConfig);
      proxies().applyProxyConfig(cascadeConfig);
      dashboardServer.setWorkspacePath(dir, cascadeConfig, manager.getStore()); // which closes it in the end
      syncBrowserGates(cascadeConfig);
      await syncChromiumProxy();
    },
  });
  ipcMain.handle('cascade:setWorkspace', async (_e, dir: string) => {
    const opened = await openFolder(dir);
    if (!opened.ok) await dialog.showMessageBox({ type: 'error', message: 'This folder could not be opened', detail: opened.error, noLink: true });
    return opened;
  });

  // PTY (terminal) — node-pty runs in main process, data ferried via IPC
  let pty: import('node-pty').IPty | null = null;
  ipcMain.handle('pty:spawn', (_e, cwd: string) => {
    try {
      const nodePty = require('node-pty');
      const shell = process.platform === 'win32' ? 'cmd.exe' : (process.env.SHELL ?? '/bin/bash');
      const term: import('node-pty').IPty = nodePty.spawn(shell, [], { cwd, env: process.env, cols: 80, rows: 24 });
      pty = term;
      term.onData((data: string) => mainWindow?.webContents.send('pty:data', data));
      term.onExit(() => mainWindow?.webContents.send('pty:exit'));
      return { ok: true };
    } catch (err) {
      return { ok: false, error: String(err) };
    }
  });
  ipcMain.on('pty:write', (_e, data: string) => pty?.write(data));
  ipcMain.on('pty:resize', (_e, cols: number, rows: number) => pty?.resize(cols, rows));
  ipcMain.on('pty:kill', () => { pty?.kill(); pty = null; });

  // File system
  ipcMain.handle('fs:readDir', async (_e, dirPath: string) => {
    const { readdir, stat } = require('node:fs/promises');
    const entries = await readdir(dirPath);
    return Promise.all(entries.map(async (name: string) => {
      const fullPath = join(dirPath, name);
      const s = await stat(fullPath);
      return { name, fullPath, isDirectory: s.isDirectory() };
    }));
  });
  ipcMain.handle('fs:readFile', async (_e, filePath: string) => {
    const { readFile } = require('node:fs/promises');
    return readFile(filePath, 'utf8');
  });
  // File previews (Code view). Reading has the same reach as fs:readFile.
  // Handing a file to the OS is new, so that is limited to the open workspace,
  // and a program or script is never opened that way (file-access.ts).
  // The classifier lives in the renderer (app/src/lib/file-kind.ts; the main
  // process build cannot import from app/src), so fileInfo returns the first
  // bytes for it to sniff.
  const inWorkspace = (filePath: string) => insideWorkspace(getWorkspacePath(), filePath);
  ipcMain.handle('fs:chatFile', (_e, folder: string, href: unknown) =>
    folder && folder === workspaceInUse && typeof href === 'string' ? chatFile(folder, href) : null);
  ipcMain.handle('fs:fileInfo', async (_e, filePath: string) => {
    const { open, stat } = require('node:fs/promises');
    const size: number = (await stat(filePath)).size;
    const fh = await open(filePath, 'r');
    try {
      const buf = Buffer.alloc(Math.min(size, 8192));
      const { bytesRead } = await fh.read(buf, 0, buf.length, 0);
      return { size, head: new Uint8Array(buf.subarray(0, bytesRead)) };
    } finally { await fh.close(); }
  });
  // Per-kind size caps for in-app previews (data URLs are held in memory twice).
  ipcMain.handle('fs:readFileDataUrl', async (_e, filePath: string, mime: string) => {
    const { readFile, stat } = require('node:fs/promises');
    if (!/^(image|audio|video)\/[\w.+-]+$|^application\/pdf$/.test(mime)) return { ok: false, error: 'unsupported type' };
    const limit = (mime.startsWith('video/') ? 100 : 50) * 1024 * 1024;
    const size: number = (await stat(filePath)).size;
    if (size > limit) return { ok: false, error: 'too-large', limit };
    const data: Buffer = await readFile(filePath);
    return { ok: true, url: `data:${mime};base64,${data.toString('base64')}` };
  });
  // A picture a Markdown file names, shown with it (file-access.ts).
  ipcMain.handle('fs:readPicture', (_e, filePath: unknown) => (typeof filePath === 'string' ? readPicture(getWorkspacePath(), filePath) : null));
  ipcMain.handle('fs:openPath', async (_e, filePath: string) => {
    if (!(await inWorkspace(filePath))) return { ok: false, error: 'Only files in the workspace can be opened from here.' };
    if (isRunnable(filePath)) return { ok: false, error: 'Programs and scripts are not opened from here. Use Show in folder.' };
    const { shell } = require('electron');
    const error: string = await shell.openPath(filePath);
    return error ? { ok: false, error } : { ok: true };
  });
  ipcMain.handle('fs:showInFolder', async (_e, filePath: string) => {
    if (!(await inWorkspace(filePath))) return { ok: false, error: 'Only files in the workspace can be shown from here.' };
    const { shell } = require('electron');
    shell.showItemInFolder(filePath);
    return { ok: true };
  });
  // The editor's own changes to the workspace: a run in progress must not answer
  // from what it read before them (knowledge/run-memory.ts).
  const noteChanged = (...paths: string[]): void => {
    try {
      const { noteWorkspaceChange } = loadCore() as { noteWorkspaceChange?: (root: string, changed: string) => void };
      for (const p of paths) noteWorkspaceChange?.(getWorkspacePath(), p);
    } catch { /* the change itself is done; this only keeps runs fresh */ }
  };
  ipcMain.handle('fs:writeFile', async (_e, filePath: string, content: string) => {
    const { writeFile } = require('node:fs/promises');
    await writeFile(filePath, content, 'utf8');
    noteChanged(filePath);
    return { ok: true };
  });
  ipcMain.handle('fs:mkdir', async (_e, dirPath: string) => {
    const { mkdir } = require('node:fs/promises');
    await mkdir(dirPath, { recursive: true });
    noteChanged(dirPath);
    return { ok: true };
  });
  ipcMain.handle('fs:createFile', async (_e, filePath: string) => {
    const { writeFile, access } = require('node:fs/promises');
    try { await access(filePath); } catch { await writeFile(filePath, '', 'utf8'); }
    noteChanged(filePath);
    return { ok: true };
  });
  ipcMain.handle('fs:rename', async (_e, oldPath: string, newPath: string) => {
    const { rename } = require('node:fs/promises');
    await rename(oldPath, newPath);
    noteChanged(oldPath, newPath);
    return { ok: true };
  });
  ipcMain.handle('fs:delete', async (_e, targetPath: string) => {
    const { shell } = require('electron');
    await shell.trashItem(targetPath); // OS trash (recoverable)
    noteChanged(targetPath);
    return { ok: true };
  });
  // Bounded recursive text search across the workspace.
  ipcMain.handle('fs:search', async (_e, root: string, query: string) => {
    if (!query || !query.trim() || !root) return [];
    const { readdir, stat, readFile } = require('node:fs/promises');
    const IGNORE = new Set(['node_modules', '.git', 'dist', 'dist-electron', 'build', '.next', 'out', 'coverage', '.cache']);
    const results: Array<{ file: string; line: number; text: string }> = [];
    const MAX = 500, MAX_BYTES = 512 * 1024;
    const q = query.toLowerCase();
    async function walk(dir: string): Promise<void> {
      if (results.length >= MAX) return;
      let names: string[];
      try { names = await readdir(dir); } catch { return; }
      for (const name of names) {
        if (results.length >= MAX) return;
        if (IGNORE.has(name)) continue;
        const full = join(dir, name);
        let s; try { s = await stat(full); } catch { continue; }
        if (s.isDirectory()) { await walk(full); }
        else if (s.size <= MAX_BYTES) {
          let text: string; try { text = await readFile(full, 'utf8'); } catch { continue; }
          const lines = text.split(/\r?\n/);
          for (let i = 0; i < lines.length; i++) {
            if (lines[i].toLowerCase().includes(q)) {
              results.push({ file: full, line: i + 1, text: lines[i].slice(0, 200).trim() });
              if (results.length >= MAX) break;
            }
          }
        }
      }
    }
    await walk(root);
    return results;
  });

  // Config — read/write provider API key + workspace for onboarding.
  // Desktop-only meta (provider, workspace, onboarding flag) lives in a JSON file
  // under userData; the actual API keys live in the shared Cascade workspace
  // config so the embedded backend (and the CLI) can use them.
  ipcMain.handle('cascade:getConfig', async () => {
    try {
      const meta = loadDesktopMeta();
      const provider = (meta.provider as string) ?? '';
      const workspace = workspaceNotice ? '' : (meta.workspace as string) ?? '';
      // Derived, not just read back. The stored flag records that onboarding
      // was COMPLETED once; it says nothing about whether the provider chosen
      // then still exists. A retirement migration can empty the list under a
      // finished install, and trusting the flag alone opens the app with no
      // provider, no wizard and no explanation. Asking the same question the
      // CLI asks (hasUsableProvider) reopens onboarding exactly when there is
      // nothing to run with, whatever emptied it.
      const { hasUsableProvider } = loadCore();
      // With the settings not loaded, whether there is a provider is not known: the app opens and
      // says why (backendError), rather than asking for everything again as if there were none.
      const onboardingDone = Boolean(meta.onboarding_done)
        && (!cascadeConfig || hasUsableProvider(cascadeConfig.providers));
      // Surfaced here because the Electron main process has no UI of its own:
      // ConfigManager only logs the migration to a console nobody reads, so
      // the renderer has to be told why the provider vanished.
      const notices = [workspaceNotice, configManager?.takeRetiredNotice?.()].filter(Boolean);
      const migrationNotice = notices.length ? notices.join(' ') : undefined;
      // Whether a credential exists — never the credential. The renderer reads
      // only onboardingDone, migrationNotice and workspace from this; the secret
      // was passed across the bridge for nothing, where any renderer script or
      // DevTools session could read it. Widening it to cover `authToken` would
      // have put a bearer token on that same wire, in a change whose whole
      // subject is not leaking them.
      const { type } = mapProvider(provider);
      const entry = type && cascadeConfig?.providers
        ? cascadeConfig.providers.find(
          (p: { type: string; apiKey?: string; authToken?: string }) => p.type === type,
        )
        : undefined;
      const hasCredential = Boolean(entry?.apiKey || entry?.authToken);
      return { provider, hasCredential, workspace, onboardingDone, migrationNotice };
    } catch {
      return { provider: '', hasCredential: false, workspace: '', onboardingDone: false };
    }
  });

  ipcMain.handle('cascade:setConfig', async (_e, cfg: { provider: string; apiKey: string; workspace: string; baseUrl?: string; endpointOffered?: boolean }) => {
    try {
      // `onboarding_done` is written AFTER the provider write below, not
      // before, and only when something usable actually landed. Marking it
      // done unconditionally claimed success for a wizard run that saved
      // nothing — the user picked Ollama, no provider was written, and the
      // wizard simply returned on the next launch with no explanation.
      // Write the key into the live Cascade config (same object the running
      // DashboardServer holds), then persist it — the next chat run picks it up
      // immediately with no backend restart.
      const mapped = mapProvider(cfg.provider);
      const type = mapped.type;
      const chosen = cfg.workspace?.trim();
      const problem = chosen ? folderProblem(chosen) : null;
      if (problem) return { ok: false, onboardingDone: false, field: 'workspace', error: problem };
      // Settings belong to a folder. Another one was chosen: start over in it, with its own, before
      // anything is written, or this folder's would be saved over them. The same when none loaded
      // at start: in another folder, or with whatever was wrong put right since, they may now.
      if (!cascadeConfig || !configManager || (chosen && chosen !== workspaceInUse)) {
        if (chosen) saveDesktopMeta({ workspace: chosen });
        await startBackend();
        if (!cascadeConfig || !configManager) {
          return { ok: false, onboardingDone: false, field: 'workspace', error: `Cascade's settings could not be loaded, so nothing was saved${backendError ? `: ${backendError}` : '.'} Try another folder, or restart the app; if it happens again, reinstall it.` };
        }
      }
      // Onboarding with a plan (ChatGPT, GitHub Copilot): the sign-in already happened, and IS the provider. Take it
      // into the live config so the usable-provider check below sees it, and so the wizard can finish.
      if (cfg.provider === 'chatgpt' || cfg.provider === 'copilot' || cfg.provider === 'huggingface') syncPlanRow(cascadeConfig, (loadCore() as unknown as { withPlans: PlanRowFn }).withPlans);
      // Prefer a user-supplied base URL (Azure / OpenAI-compatible endpoint) over
      // the provider's built-in default — onboarding used to drop it entirely.
      const baseUrl = cfg.baseUrl?.trim() || mapped.baseUrl;
      // Ollama and a bare openai-compatible endpoint are legitimately
      // KEYLESS — the wizard advertises Ollama as "no API key needed" — so
      // requiring cfg.apiKey silently discarded exactly the two choices a
      // user with no keys can make. This mirrors the SDK's own
      // KEY_OPTIONAL_PROVIDER_TYPES.
      const keyOptional = type === 'ollama' || type === 'openai-compatible';
      if (type && (cfg.apiKey || keyOptional)) {
        if (!Array.isArray(cascadeConfig.providers)) cascadeConfig.providers = [];
        const existing = cascadeConfig.providers.find((p: { type: string }) => p.type === type);
        const { applyProviderCredential, applyEndpointEdit, explainRefusal } = loadCore();
        // Which providers the wizard renders a base-URL input for — mirrors
        // `needsBaseUrl` in OnboardingView, which shows it for
        // `openai-compatible` alone. A blank field the user was SHOWN is a
        // statement; a field that was never rendered is not, and reading the
        // second as the first moved a rotated gateway key onto the provider's
        // public API.
        // `endpointOffered` comes from the screen that renders the field, not
        // from a second list of provider ids kept in step with it here. That
        // duplication is the sibling-drift this release keeps finding, and the
        // renderer is the only place that actually knows.
        //
        // Older renderers (a packaged app updated out of step with the core)
        // send nothing, and the conservative reading of silence is `preserve`:
        // it never moves a credential to a host the user did not name.
        const endpoint = baseUrl
          ? { kind: 'at' as const, baseUrl }
          : cfg.endpointOffered ? { kind: 'cleared' as const } : { kind: 'preserve' as const };

        if (cfg.apiKey) {
          // Whether or not a row already exists. Creating one used to bypass
          // this rule entirely and push `{ type, apiKey }` straight in — so an
          // OpenAI-compatible key entered with the URL box empty was stored
          // scoped to nothing, and `OpenAICompatibleProvider` hands an absent
          // `baseUrl` to the OpenAI SDK, which falls back to api.openai.com.
          // A first-run Groq key went to OpenAI.
          const outcome = applyProviderCredential(cascadeConfig.providers, type, cfg.apiKey, endpoint);
          if (!outcome.written) {
            // Nothing was stored, so the wizard must not advance as though it
            // had been.
            return { ok: false, onboardingDone: false, error: explainRefusal(type, outcome.reason) };
          }
        } else if (existing) {
          // The SAME rule the Settings save uses. This path bypassed it, so a
          // key-optional provider could have its endpoint changed here with a
          // blank key field and keep the previous host's key attached — the
          // provider then sent that key to the new host.
          applyEndpointEdit(existing, baseUrl, cfg.apiKey);
        } else {
          // Genuinely keyless, which is a real choice: Ollama, or a compatible
          // endpoint on the user's own hardware. It still needs somewhere to
          // send — a compatible row with neither key nor URL is not "local", it
          // is an uncredentialed request to api.openai.com.
          if (type === 'openai-compatible' && !baseUrl) {
            return {
              ok: false, onboardingDone: false,
              error: 'An OpenAI-compatible provider needs its Base URL — without one the request '
                + 'goes to api.openai.com rather than your endpoint.',
            };
          }
          cascadeConfig.providers.push({ type, ...(baseUrl ? { baseUrl } : {}) });
        }
        await configManager.save();
      }

      // Only now, and only if the config can actually serve a run. "Auto" maps
      // to no provider type at all, so completing on it would leave an empty
      // list behind a "setup finished" flag — the exact combination that used
      // to open the app into a dead state.
      const { hasUsableProvider } = loadCore();
      const onboardingDone = hasUsableProvider(cascadeConfig?.providers);
      // Persisted either way: the choice is remembered so the wizard is not
      // re-answered from scratch, but onboarding stays OPEN when nothing
      // usable landed.
      // A BLANK workspace is omitted, not written. saveDesktopMeta merges, so
      // leaving the key out keeps whatever the install already had. The wizard
      // calls setConfig twice — once from handleVerify, BEFORE the workspace
      // step is even shown — so an unconditional write erased the existing
      // directory the moment a reopened setup verified a key, and the next
      // launch silently fell back to the home directory.
      saveDesktopMeta({
        provider: cfg.provider,
        ...(chosen ? { workspace: chosen } : {}),
        onboarding_done: onboardingDone,
      });
      // RETURNED, not just persisted. The renderer holds onboarding state in
      // its own Redux store and was closing the wizard regardless — so this
      // guard previously took effect only after an app restart, and the
      // current window walked straight into providerless chat.
      return { ok: true, onboardingDone };
    } catch (err) {
      console.warn('[main] setConfig failed:', err);
      // TOTAL contract: every exit carries `ok`. Returning only
      // `{ onboardingDone: false }` here meant a thrown save read as success to
      // a renderer branching on `ok === false`, so Verify advanced past a
      // failure and blamed it on the provider choice a step later.
      return {
        ok: false, onboardingDone: false,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  });

  // Settings panel — a backend-independent path to read/write keys, per-tier
  // models, and budget. The renderer previously saved ONLY via the Socket.IO
  // backend; if that backend failed to start (e.g. a missing native binding or a
  // failed cascade-core build), the Save button silently no-op'd. Routing through
  // the same ConfigManager the backend uses guarantees Settings can always
  // persist, even when there is no socket.
  /**
   * The redacted Settings snapshot, from the SDK's builder.
   *
   * It used to be written out here, and the socket's `config:current` was a
   * shorter hand-written sibling — which the panel could not tell apart, since
   * it keeps its own defaults for whatever a snapshot omits and serializes them
   * on the next save. One builder, so a section cannot go missing from one
   * surface and take the user's configuration with it.
   */
  function settingsSnapshot(): ReturnType<ReturnType<typeof loadCore>['settingsSnapshot']> {
    return loadCore().settingsSnapshot(cascadeConfig ?? {});
  }

  ipcMain.handle('cascade:getSettings', async () => settingsSnapshot());

  // List the user's REAL available models (Ollama tags, OpenAI-compatible /
  // llama.cpp models, cloud catalog) so the desktop pickers aren't limited to a
  // hardcoded cloud list. Runs a fresh router init over the loaded config — this
  // works independently of the dashboard socket, so it's available even when the
  // live backend isn't. Defensive: any failure returns an empty list and the UI
  // falls back to its built-in options + free-text entry.
  ipcMain.handle('cascade:listModels', async () => {
    try {
      if (!cascadeConfig) return { ok: false, error: 'config-unavailable', models: [] };
      const { CascadeRouter } = loadCore();
      const router = new CascadeRouter();
      // A pinned tier model whose provider is momentarily unreachable makes
      // init() throw — but discovery (which populates the model list) runs first,
      // so swallow that and still return whatever was discovered. Otherwise the
      // Models dropdown can never fill the very models needed to fix the pin.
      try { await router.init(cascadeConfig); } catch { /* keep discovered models */ }
      // Also query cloud providers' LIVE model catalogs (Gemini/OpenAI/Anthropic
      // listings) so the pickers show every model the key can actually use, not
      // just the bundled snapshot. Best-effort — failures keep local results.
      try { await router.refreshLiveData?.(); } catch { /* keep local results */ }
      let models: Array<{ id: string; provider: string; isLocal: boolean; supportsToolUse?: boolean; contextWindow?: number; isVisionCapable?: boolean }> = [];
      try {
        // Pass capability facts through — the picker shows tool/vision/context
        // badges so users can see WHY a model is/isn't suited to agentic work.
        models = (router.getAvailableModels() as Array<{ id: string; provider: string; isLocal?: boolean; supportsToolUse?: boolean; contextWindow?: number; isVisionCapable?: boolean }>)
          .map((m) => ({
            id: m.id, provider: m.provider, isLocal: Boolean(m.isLocal),
            supportsToolUse: m.supportsToolUse, contextWindow: m.contextWindow, isVisionCapable: m.isVisionCapable,
          }));
      } catch { /* selector unavailable */ }
      // If an OpenAI-compatible endpoint is configured but produced no models,
      // probe it directly so the real reason is visible (status / count / error).
      let ocProbe: { status?: number; count?: number; error?: string } | undefined;
      try {
        const ocp = (cascadeConfig.providers ?? []).find((p: { type: string; baseUrl?: string }) => p.type === 'openai-compatible' && p.baseUrl);
        if (ocp?.baseUrl && !models.some((m) => m.provider === 'openai-compatible')) {
          ocProbe = await probeModelsEndpoint(ocp.baseUrl);
        }
      } catch (e) { ocProbe = { error: e instanceof Error ? e.message : String(e) }; }
      return { ok: true, models, ocProbe };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err), models: [] };
    }
  });

  ipcMain.handle('cascade:updateSettings', async (_e, data: {
    keys?: Record<string, string | undefined>;
    models?: Record<string, string | undefined>;
    budget?: { maxCostPerRun?: number; autoBias?: string; dailyBudgetUsd?: number; sessionBudgetUsd?: number; maxTokensPerRun?: number; warnAtPct?: number };
    endpoints?: Record<string, string | undefined>;
    azureDeployments?: Array<{ label?: string; apiKey?: string; baseUrl?: string; deploymentName?: string; apiVersion?: string }>;
    webSearch?: { searxngUrl?: string; braveApiKey?: string; tavilyApiKey?: string };
    proxy?: { url?: string; username?: string; password?: string; clearPassword?: boolean; noProxy?: string };
    advanced?: Record<string, unknown>;
  }) => {
    try {
      if (!cascadeConfig || !configManager) return { ok: false, error: 'backend-unavailable' };
      if (!Array.isArray(cascadeConfig.providers)) cascadeConfig.providers = [];
      // Both halves in one call, because the ORDER matters: keys are written
      // first, so the endpoint step has to know a key it might retire could be
      // the one just installed. Split across two loops here, it deleted it.
      // The WHOLE payload, through the one function the live socket handler
      // also runs. Both surfaces receive the identical object from the panel,
      // and keeping two implementations of "apply it" is what let the socket
      // path quietly support four fields fewer.
      const { commitSettings, explainRefusal } = loadCore();
      // The SAME transaction the socket handler runs. This path applied the
      // payload to the live config and persisted afterwards, so a failed write
      // left the embedded backend running settings the panel had just reported
      // as unsaved — and it is the path Settings tries FIRST, so the desktop
      // had the bug on its normal route while the fallback did not.
      const committed = await commitSettings(cascadeConfig, data, (next) => configManager!.save(next).then(
        () => ({ ok: true as const }),
        (err: unknown) => ({ ok: false as const, error: err instanceof Error ? err.message : String(err) }),
      ));
      if (!committed.ok) return { ok: false, error: committed.error };
      // The browser module enforces this flag on every action, so it has to be
      // told when the flag moves. `commitSettings` mutates the live config the
      // backend already holds, which is why no restart is needed here — but
      // nothing pushes that value across to the module on its own.
      // The desktop panel's PRIMARY route. Every browser-module gate derived
      // from config goes through the one helper, because this handler and the
      // socket path are two independent writers and a gate added to only one of
      // them silently does nothing on the other — which happened to
      // agentBrowserControl, and then again to the approval-wait ceiling.
      syncBrowserGates(cascadeConfig);
      const credentials = { refused: committed.refused };
      // Reported through the response the panel already renders as an error. A
      // key that was typed and not stored has to say so; the alternative is a
      // save that looks identical to one that worked.
      const refusals = credentials.refused.map((r) => explainRefusal(r.type, r.reason));
      // `ok` stays true — models, budget and every other key DID save. The
      // refusal rides alongside so the panel can name what it declined and
      // why, rather than reporting a clean success over a key it dropped.
      return { ok: true, ...settingsSnapshot(), ...(refusals.length ? { error: refusals.join(' ') } : {}) };
    } catch (err) {
      console.warn('[main] updateSettings failed:', err);
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  });

  // Directory picker dialog
  // The onboarding "Use home directory" button: the renderer has no Node, so
  // it cannot read the home folder itself.
  ipcMain.handle('cascade:homeDir', () => require('node:os').homedir() as string);

  ipcMain.handle('dialog:selectDirectory', async () => {
    const { dialog } = require('electron');
    const result = await dialog.showOpenDialog(mainWindow!, {
      properties: ['openDirectory', 'createDirectory'],
    });
    return result.canceled ? null : result.filePaths[0];
  });

  // Save/open dialogs for chat/memory export bundles. The renderer fetches or
  // posts the bundle itself (REST /api/export | /api/import); main only owns
  // the native dialogs and the disk read/write.
  ipcMain.handle('dialog:saveJson', async (_e, defaultName: string, content: string) => {
    try {
      const { dialog } = require('electron');
      const result = await dialog.showSaveDialog(mainWindow!, {
        defaultPath: defaultName,
        filters: [{ name: 'JSON', extensions: ['json'] }],
      });
      if (result.canceled || !result.filePath) return { ok: false, canceled: true };
      const { writeFile } = require('node:fs/promises');
      await writeFile(result.filePath, content, 'utf-8');
      return { ok: true, path: result.filePath };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  });

  ipcMain.handle('dialog:openJson', async () => {
    try {
      const { dialog } = require('electron');
      const result = await dialog.showOpenDialog(mainWindow!, {
        properties: ['openFile'],
        filters: [{ name: 'JSON', extensions: ['json'] }],
      });
      if (result.canceled || !result.filePaths[0]) return { ok: false, canceled: true };
      const { readFile } = require('node:fs/promises');
      const content = await readFile(result.filePaths[0], 'utf-8');
      return { ok: true, path: result.filePaths[0], content };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  });

  // Optional Cascade Cloud sign-in (loopback OAuth + encrypted token storage) so
  // the user can browse/continue their web chats, plus E2E key sync. Reuses the
  // same core loader; sync applies onto the live config so it takes effect at once.
  cloudAuth = registerCloudAuthIpc(loadCore, {
    getConfig: () => cascadeConfig,
    persistConfig: () => (configManager ? configManager.save() : Promise.resolve()),
  });

  registerBrowserHandlers(() => mainWindow);
  // This app as one of the user's devices, for their cloud runs: off until turned on in Settings.
  let workspace: ReturnType<typeof registerWorkspaceIpc> | null = null;
  registerRelayIpc({ loadCore, cloudAuth: () => cloudAuth, mainWindow: () => mainWindow, onForgotten: () => workspace?.deviceChanged() });
  // The person's own plans: the sign-in runs here, in the main process; the window sees names and states.
  const plans = {
    loadCore,
    mainWindow: () => mainWindow,
    // A sign-in or sign-out changes whether a plan is a usable provider: the live config follows,
    // and the next run (each builds its own Cascade over this object) sees it.
    onChanged: () => {
      if (!cascadeConfig) return;
      syncPlanRow(cascadeConfig, (loadCore() as unknown as { withPlans: PlanRowFn }).withPlans);
    },
  };
  registerChatGptIpc(plans);
  registerCopilotIpc(plans);
  registerConnectionsIpc({
    ...plans, config: () => cascadeConfig,
    persist: async () => {
      if (!configManager) throw new Error('Settings unavailable.');
      await configManager.save();
    },
  });
  registerOpenRouterIpc({
    loadCore,
    mainWindow: () => mainWindow,
    key: () => cascadeConfig?.providers?.find((p: { type: string; apiKey?: string }) => p.type === 'openrouter')?.apiKey,
    keep: async (key) => {
      if (!cascadeConfig || !configManager) throw new Error("Cascade's settings could not be loaded, so nothing was saved. Restart the app and try again.");
      await keepOpenRouterKey(cascadeConfig, key, {
        apply: (rows, value) => loadCore().applyProviderCredential(rows, 'openrouter', value, { kind: 'cleared' }),
        save: (next) => configManager!.save(next),
      });
    },
  });
  // A folder on this computer as a cloud run's workspace: serves with the same pairing; off until turned on.
  workspace = registerWorkspaceIpc({ loadCore, cloudAuth: () => cloudAuth, mainWindow: () => mainWindow, ensureWindow: () => { if (!mainWindow && app.isReady()) createWindow(); } });
}

// ─── Desktop meta store (persistent JSON in userData) ─────────────────────────
// Replaces the previous electron-store path — that package was never bundled, so
// `require('electron-store')` always threw and fell back to an in-memory Map that
// was wiped on every launch (the cause of onboarding re-appearing every time).
// A plain JSON file has no native deps and persists reliably across launches.
function desktopMetaPath(): string {
  return join(app.getPath('userData'), 'cascade-desktop.json');
}

function loadDesktopMeta(): Record<string, unknown> {
  try {
    const { readFileSync } = require('node:fs');
    return JSON.parse(readFileSync(desktopMetaPath(), 'utf8')) as Record<string, unknown>;
  } catch {
    return {};
  }
}

function saveDesktopMeta(patch: Record<string, unknown>): void {
  try {
    const { writeFileSync, mkdirSync } = require('node:fs');
    const next = { ...loadDesktopMeta(), ...patch };
    mkdirSync(app.getPath('userData'), { recursive: true });
    writeFileSync(desktopMetaPath(), JSON.stringify(next, null, 2), 'utf8');
  } catch (err) {
    console.warn('[main] saveDesktopMeta failed:', err);
  }
}

// The Cascade workspace for the embedded backend: the directory chosen during
// onboarding, or the user's home directory as a sensible default.
function getWorkspacePath(): string {
  if (workspaceInUse) return workspaceInUse;
  const ws = loadDesktopMeta().workspace;
  return typeof ws === 'string' && ws.trim() ? ws : app.getPath('home');
}

// ─── Window ───────────────────────────────────────────────────────────────────
function createWindow(): void {
  const isMac = process.platform === 'darwin';
  const dark = nativeTheme.shouldUseDarkColors;
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 900,
    minHeight: 600,
    backgroundColor: dark ? '#0e1117' : '#f7f6f2', // --bg-base, before the page is there
    // Frameless-style chrome on every platform: macOS keeps inset traffic
    // lights, Windows/Linux get themed window controls via titleBarOverlay.
    // The app draws its own draggable title strip (see TitleBar.tsx).
    titleBarStyle: isMac ? 'hiddenInset' : 'hidden',
    ...(isMac
      ? {}
      : { titleBarOverlay: titleBarOverlayColors() }),
    autoHideMenuBar: true, // no in-window menu bar; shortcuts stay via roles
    webPreferences: {
      preload: join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false, // node-pty in preload needs this off
      plugins: true, // Chromium's built-in PDF viewer (file previews in the Code view)
    },
  });

  // Before anything is loaded: only the app's own page may be shown where its preload is.
  keepOnPage(mainWindow.webContents, appPage(isDev), (url) => { void shell.openExternal(url); });

  if (isDev) {
    mainWindow.loadURL('http://localhost:5173');
    mainWindow.webContents.openDevTools();
  } else {
    // Renderer files are served via the registered app:// protocol handler.
    mainWindow.loadURL('app://./index.html');
  }

  mainWindow.webContents.on('will-frame-navigate', (event) => { if (leavesRunner(event.frame?.url ?? '', event.url)) event.preventDefault(); });

  // Only this window's closing clears it: an older one closing later never forgets a newer one.
  const win = mainWindow;
  win.on('closed', () => { if (mainWindow === win) mainWindow = null; });
  // The page holds on to edits that are not saved (lib/open-files.ts). Electron would then not close, and not say why.
  win.webContents.on('will-prevent-unload', (event) => {
    const choice = dialog.showMessageBoxSync(win, {
      type: 'question', message: 'There are changes in the editor that are not saved', detail: 'They are lost when Cascade is closed now.',
      buttons: ['Stay', 'Close without saving'], defaultId: 0, cancelId: 0, noLink: true,
    });
    if (choice === 1) event.preventDefault();
  });
}

// Title-bar overlay (Windows/Linux native window controls) colors for the
// current theme, kept in sync when the OS or preference flips.
function titleBarOverlayColors(): Electron.TitleBarOverlay {
  const dark = nativeTheme.shouldUseDarkColors;
  return {
    color: dark ? '#0a0d12' : '#efede7', // --side: they are on the title strip
    symbolColor: dark ? '#a2a8b4' : '#555a63',
    height: 38,
  };
}

function updateTitleBarOverlay(): void {
  if (process.platform === 'darwin' || !mainWindow) return;
  try { mainWindow.setTitleBarOverlay(titleBarOverlayColors()); } catch { /* overlay may be unavailable */ }
}

// ─── Application menu ───────────────────────────────────────────────────────
// The window has no visible menu bar (autoHideMenuBar + hidden title bar), but
// a role-based menu is still installed so standard keyboard shortcuts
// (copy/paste/undo, reload, devtools, zoom, quit) keep working.
function buildAppMenu(): void {
  const isMac = process.platform === 'darwin';
  const template: Electron.MenuItemConstructorOptions[] = [
    ...(isMac ? [{ role: 'appMenu' as const }] : []),
    { role: 'fileMenu' },
    { role: 'editMenu' },
    { role: 'viewMenu' },
    { role: 'windowMenu' },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

// ─── Tray ─────────────────────────────────────────────────────────────────────
function createTray(): void {
  const iconPath = join(__dirname, '../assets/tray.png');
  const icon = nativeImage.createFromPath(iconPath);
  tray = new Tray(icon.isEmpty() ? nativeImage.createEmpty() : icon);
  tray.setToolTip('Cascade AI');
  const menu = Menu.buildFromTemplate([
    { label: 'Show', click: () => mainWindow?.show() },
    { label: 'Hide', click: () => mainWindow?.hide() },
    { type: 'separator' },
    { label: 'Quit', click: () => app.quit() },
  ]);
  tray.setContextMenu(menu);
  tray.on('double-click', () => mainWindow?.show());
}

// ─── App lifecycle ─────────────────────────────────────────────────────────────
const RUNNER_DIR = join(__dirname, '../dist-runner');
protocol.registerSchemesAsPrivileged([
  { scheme: 'app', privileges: { secure: true, standard: true, supportFetchAPI: true } },
  { scheme: RUNNER_SCHEME, privileges: { secure: true, standard: true, supportFetchAPI: true } },
]);

// Diagnostic: GET {baseUrl}/models via the core's nodeHttpFetch — the SAME path
// discovery uses (Node http stack, IPv4-preferring, redirect-following, gzip/br
// decoding), so the probe's status/count/error reflect the real request rather
// than a divergent raw http.get that would mis-report redirected/compressed
// endpoints. Surfaces a concrete reason for a discovery failure in the UI.
async function probeModelsEndpoint(baseUrl: string): Promise<{ status?: number; count?: number; error?: string }> {
  try {
    const { nodeHttpFetch } = loadCore();
    const target = baseUrl.replace(/\/+$/, '') + '/models';
    const res = await nodeHttpFetch(target, { headers: { Accept: 'application/json' } });
    let count = -1;
    try {
      const j = (await res.json()) as { data?: unknown[]; models?: unknown[] };
      count = Array.isArray(j.data) ? j.data.length : Array.isArray(j.models) ? j.models.length : -1;
    } catch { /* non-JSON body */ }
    return { status: res.status, count };
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
}

app.whenReady().then(async () => {
  // Serve renderer files via app:// scheme
  protocol.handle('app', (request) => {
    const url = request.url.replace('app://.', '');
    const filePath = join(__dirname, '../dist-renderer', url === '/' ? '/index.html' : url);
    return electronNet.fetch(pathToFileURL(filePath).toString());
  });

  // The Python sandbox, on an origin of its own.
  protocol.handle(RUNNER_SCHEME, (request) => serveRunner(request, RUNNER_DIR, isDev ? 'http://localhost:5173' : 'app://.'));

  // Apply the saved appearance preference before the first paint so native
  // chrome (title-bar overlay, scrollbars) opens in the right mode.
  applyThemePref(getThemePref());
  // Forward OS light/dark changes to the renderer so 'System' mode tracks live.
  nativeTheme.on('updated', () => {
    mainWindow?.webContents.send('theme:changed', {
      preference: getThemePref(),
      shouldUseDark: nativeTheme.shouldUseDarkColors,
    });
    updateTitleBarOverlay();
  });

  // A proxy that asks for a login: answered for that proxy only (proxy-session.ts).
  app.on('login', (event, _wc, _request, authInfo, callback) => {
    const answer = proxyLoginAnswer(() => chromiumProxy, authInfo);
    if (!answer) return;
    event.preventDefault();
    callback(answer.username, answer.password);
  });
  buildAppMenu();
  registerIPC();
  await startBackend();
  // A workspace question during startup may have opened it already.
  if (!mainWindow) createWindow();
  createTray();

  setupAutoUpdate();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
