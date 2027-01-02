import { contextBridge, ipcRenderer } from 'electron';

/** Live state of the built-in browser, pushed on every navigation. */
interface BrowserState {
  open: boolean;
  url: string;
  title: string;
  loading: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
  error?: string;
  /** The Settings toggle: may an agent act on this page at all. */
  agentControlEnabled?: boolean;
  /** Live: an agent is acting on the page right now. Drives the banner. */
  agentDriving?: boolean;
  /** Which run is acting, so Stop targets that one rather than whatever is
   *  driving by the time the click lands. */
  agentDrivingSession?: string;
  /** A run that has acted and is neither stopped nor finished — Stop stays
   *  available for it between actions. */
  agentArmedSession?: string;
  /** How many other workers are queued for the browser behind the one driving.
   *  Shown because a queue nobody can see is indistinguishable from a hung
   *  action, and because Stop clears the queue too. */
  agentQueueDepth?: number;
}

/** A message on a cloud conversation's active path (with branching data). */
interface CloudMsg {
  id?: string;
  parentId?: string | null;
  role: string;
  content: string;
  tier?: string | null;
  model?: string | null;
  costUsd?: number | null;
  siblingIds?: string[];
}

/** The account a cloud request is meant for. */
interface CloudAccount { userId: string; serverUrl: string }

/** A locally-executed turn to persist into the shared cloud conversation. */
interface CloudTurn {
  userContent: string;
  assistant: { content: string; tier?: string | null; model?: string | null; costUsd?: number | null };
  editOfMessageId?: string;
  regenerateFromUserMessageId?: string;
}

contextBridge.exposeInMainWorld('cascade', {
  // Synchronous platform string for first-paint layout (e.g. title-bar insets)
  platform: process.platform,

  // App metadata: backend port, auth token, platform, backend health
  getMeta: () => ipcRenderer.invoke('cascade:meta') as Promise<{
    port: number;
    token: string;
    platform: string;
    version: string;
    error: string | null;
  }>,

  // Retry the embedded backend; resolves with the fresh port/token/error.
  restartBackend: () => ipcRenderer.invoke('cascade:restartBackend') as Promise<{
    port: number;
    token: string;
    error: string | null;
  }>,

  // Live backend health pushes (after an on-demand restart).
  onBackendStatus: (cb: (s: { port: number; token: string; error: string | null }) => void) => {
    ipcRenderer.on('cascade:backendStatus', (_e, s) => cb(s));
  },

  // Rebind the running backend's task-execution workspace to a folder opened
  // in Code view — persists to desktop meta and applies immediately, no restart.
  setWorkspace: (dir: string) => ipcRenderer.invoke('cascade:setWorkspace', dir) as Promise<{ ok: boolean }>,

  // Config: read/write provider key + workspace for onboarding
  getConfig: () => ipcRenderer.invoke('cascade:getConfig') as Promise<{
    provider: string;
    /** Whether a credential is configured — deliberately not the credential. */
    hasCredential: boolean;
    workspace: string;
    onboardingDone: boolean;
  }>,
  setConfig: (cfg: { provider: string; apiKey: string; workspace: string; baseUrl?: string; endpointOffered?: boolean }) =>
    // `ok`/`error` are part of this contract, not an internal detail: the main
    // process can DECLINE to store a key whose host it cannot determine, and a
    // renderer typed to see only `onboardingDone` advanced the wizard as though
    // the key had been saved.
    ipcRenderer.invoke('cascade:setConfig', cfg) as Promise<{ onboardingDone?: boolean; ok?: boolean; error?: string; field?: 'workspace' }>,

  // Settings panel: backend-independent read/write of keys, per-tier models,
  // budget (incl. daily/session caps), and the allowlisted "advanced" knobs.
  getSettings: () => ipcRenderer.invoke('cascade:getSettings') as Promise<{
    models: Record<string, string>;
    budget: { maxCostPerRun?: number; autoBias?: string; dailyBudgetUsd?: number; sessionBudgetUsd?: number; maxTokensPerRun?: number; warnAtPct?: number };
    providersWithKey: string[];
    endpoints: Record<string, string>;
    webSearch?: { searxngUrl?: string; hasBraveKey: boolean; hasTavilyKey: boolean };
    proxy?: { url?: string; username?: string; hasPassword: boolean; noProxy?: string; fromEnv: string };
    advanced?: Record<string, unknown>;
  }>,
  updateSettings: (data: {
    keys?: Record<string, string | undefined>;
    models?: Record<string, string | undefined>;
    budget?: { maxCostPerRun?: number; autoBias?: string; dailyBudgetUsd?: number; sessionBudgetUsd?: number; maxTokensPerRun?: number; warnAtPct?: number };
    endpoints?: Record<string, string | undefined>;
    webSearch?: { searxngUrl?: string; braveApiKey?: string; tavilyApiKey?: string };
    proxy?: { url?: string; username?: string; password?: string; clearPassword?: boolean; noProxy?: string };
    advanced?: Record<string, unknown>;
  }) => ipcRenderer.invoke('cascade:updateSettings', data) as Promise<{
    ok: boolean;
    error?: string;
    models?: Record<string, string>;
    budget?: { maxCostPerRun?: number; autoBias?: string; dailyBudgetUsd?: number; sessionBudgetUsd?: number; maxTokensPerRun?: number; warnAtPct?: number };
    providersWithKey?: string[];
    advanced?: Record<string, unknown>;
  }>,

  // Real available models across configured providers (for the model pickers)
  listModels: () => ipcRenderer.invoke('cascade:listModels') as Promise<{
    ok: boolean;
    error?: string;
    models: Array<{ id: string; provider: string; isLocal: boolean }>;
    ocProbe?: { status?: number; count?: number; error?: string };
  }>,

  // Directory picker dialog
  selectDirectory: () => ipcRenderer.invoke('dialog:selectDirectory') as Promise<string | null>,
  homeDir: () => ipcRenderer.invoke('cascade:homeDir') as Promise<string>,

  // Export/import bundle dialogs (write/read the JSON on the main process)
  saveJson: (defaultName: string, content: string) =>
    ipcRenderer.invoke('dialog:saveJson', defaultName, content) as Promise<{ ok: boolean; path?: string; canceled?: boolean; error?: string }>,
  openJson: () =>
    ipcRenderer.invoke('dialog:openJson') as Promise<{ ok: boolean; path?: string; content?: string; canceled?: boolean; error?: string }>,

  // Appearance: System/Light/Dark preference + resolved dark flag
  theme: {
    get: () => ipcRenderer.invoke('theme:get') as Promise<{ preference: 'system' | 'light' | 'dark' | 'midnight'; shouldUseDark: boolean }>,
    set: (preference: 'system' | 'light' | 'dark' | 'midnight') =>
      ipcRenderer.invoke('theme:set', preference) as Promise<{ preference: 'system' | 'light' | 'dark' | 'midnight'; shouldUseDark: boolean }>,
    onChanged: (cb: (s: { preference: 'system' | 'light' | 'dark' | 'midnight'; shouldUseDark: boolean }) => void) => {
      ipcRenderer.on('theme:changed', (_e, s) => cb(s));
    },
  },

  // Self-update: current version, manual check, install, and live status events
  updates: {
    getVersion: () => ipcRenderer.invoke('update:getVersion') as Promise<string>,
    check: () => ipcRenderer.invoke('update:check') as Promise<{ ok: boolean; error?: string; version?: string; current?: string }>,
    install: () => ipcRenderer.invoke('update:install') as Promise<void>,
    onStatus: (cb: (s: { status: string; version?: string; percent?: number; message?: string }) => void) => {
      ipcRenderer.on('update:status', (_e, s) => cb(s));
    },
  },

  // PTY (terminal)
  pty: {
    spawn: (cwd: string) => ipcRenderer.invoke('pty:spawn', cwd),
    write: (data: string) => ipcRenderer.send('pty:write', data),
    resize: (cols: number, rows: number) => ipcRenderer.send('pty:resize', cols, rows),
    kill: () => ipcRenderer.send('pty:kill'),
    onData: (cb: (data: string) => void) => {
      ipcRenderer.on('pty:data', (_e, data) => cb(data));
    },
    onExit: (cb: () => void) => {
      ipcRenderer.on('pty:exit', () => cb());
    },
  },

  // This app as one of the user's devices for their cloud runs (relay-ipc.ts):
  // turned on in Settings, and every run asked about in this window.
  relay: {
    status: () => ipcRenderer.invoke('relay:status'),
    enable: () => ipcRenderer.invoke('relay:enable'),
    disable: () => ipcRenderer.invoke('relay:disable'),
    forget: () => ipcRenderer.invoke('relay:forget'),
    answer: (id: number, sites: string, anyPublic?: boolean, screenshots?: boolean, maxTabs?: number) => ipcRenderer.invoke('relay:answer', id, sites, anyPublic === true, screenshots === true, typeof maxTabs === 'number' ? maxTabs : 1),
    takeOver: () => ipcRenderer.invoke('relay:take-over'),
    handBack: () => ipcRenderer.invoke('relay:hand-back'),
    onAsk: (cb: (a: { id: number; runId: string; expiresAt: number; sites?: string[] }) => void) => {
      ipcRenderer.on('relay:ask', (_e, a) => cb(a));
    },
    onAskClosed: (cb: (a: { id: number }) => void) => {
      ipcRenderer.on('relay:ask-closed', (_e, a) => cb(a));
    },
    onStatus: (cb: (s: unknown) => void) => {
      ipcRenderer.on('relay:status', (_e, s) => cb(s));
    },
  },

  // The person's own GitHub Copilot plan (copilot-ipc.ts). A name and states only: the token stays in the main process.
  copilot: {
    status: () => ipcRenderer.invoke('copilot:status'),
    connect: () => ipcRenderer.invoke('copilot:connect'),
    cancel: () => ipcRenderer.invoke('copilot:cancel'),
    disconnect: () => ipcRenderer.invoke('copilot:disconnect'),
    quotas: () => ipcRenderer.invoke('copilot:quotas'),
    open: (page: 'usage' | 'consent' | 'code') => ipcRenderer.invoke('copilot:open', page),
    onChanged: (cb: (v: unknown) => void) => {
      const h = (_e: unknown, v: unknown): void => cb(v);
      ipcRenderer.on('copilot:changed', h);
      return () => { ipcRenderer.removeListener('copilot:changed', h); };
    },
  },

  // The person's OpenRouter account (openrouter-ipc.ts). Whether there is a key, never the key.
  openrouter: {
    status: () => ipcRenderer.invoke('openrouter:status'),
    connect: () => ipcRenderer.invoke('openrouter:connect'),
    cancel: () => ipcRenderer.invoke('openrouter:cancel'),
    disconnect: () => ipcRenderer.invoke('openrouter:disconnect'),
    left: () => ipcRenderer.invoke('openrouter:left'),
    open: (page: 'keys' | 'privacy' | 'credits') => ipcRenderer.invoke('openrouter:open', page),
    onChanged: (cb: (v: unknown) => void) => {
      const h = (_e: unknown, v: unknown): void => cb(v);
      ipcRenderer.on('openrouter:changed', h);
      return () => { ipcRenderer.removeListener('openrouter:changed', h); };
    },
  },

  // ChatGPT plan usage (chatgpt-ipc.ts). Accounts as emails and states only: the
  // tokens stay in the main process.
  chatgpt: {
    status: () => ipcRenderer.invoke('chatgpt:status'),
    signIn: (a?: { accountId?: string; enablePlan?: boolean }) => ipcRenderer.invoke('chatgpt:signIn', a),
    cancel: () => ipcRenderer.invoke('chatgpt:cancel'),
    signOut: (a?: { accountId?: string }) => ipcRenderer.invoke('chatgpt:signOut', a),
    switch: (a: { accountId: string }) => ipcRenderer.invoke('chatgpt:switch', a),
    dismissWelcome: () => ipcRenderer.invoke('chatgpt:dismissWelcome'),
    manageUsage: () => ipcRenderer.invoke('chatgpt:manageUsage'),
    // Returns the way to stop listening: several parts of the window listen, and each leaves when it unmounts.
    onChanged: (cb: (v: unknown) => void) => {
      const h = (_e: unknown, v: unknown): void => cb(v);
      ipcRenderer.on('chatgpt:changed', h);
      return () => { ipcRenderer.removeListener('chatgpt:changed', h); };
    },
  },

  // A folder on this computer as a cloud run's workspace (workspace-ipc.ts).
  workspace: {
    status: () => ipcRenderer.invoke('workspace:status'),
    pending: () => ipcRenderer.invoke('workspace:pending'),
    enable: () => ipcRenderer.invoke('workspace:enable'),
    disable: () => ipcRenderer.invoke('workspace:disable'),
    clearDefaults: () => ipcRenderer.invoke('workspace:clear-defaults'),
    pickFolder: () => ipcRenderer.invoke('workspace:pick-folder'),
    answer: (id: number, a: { folder: string; tools: string[]; labelMode: 'device' | 'folder'; completeAutonomous?: boolean } | null) => ipcRenderer.invoke('workspace:answer', id, a),
    answerCall: (id: number, answer: 'allow' | 'deny' | 'all') => ipcRenderer.invoke('workspace:call-answer', id, answer),
    stop: () => ipcRenderer.invoke('workspace:stop'),
    undo: () => ipcRenderer.invoke('workspace:undo'),
    dismissLast: () => ipcRenderer.invoke('workspace:dismiss-last'),
    onAsk: (cb: (a: unknown) => void) => { ipcRenderer.on('workspace:ask', (_e, a) => cb(a)); },
    onAskClosed: (cb: (a: { id: number }) => void) => { ipcRenderer.on('workspace:ask-closed', (_e, a) => cb(a)); },
    onCallAsk: (cb: (a: unknown) => void) => { ipcRenderer.on('workspace:call-ask', (_e, a) => cb(a)); },
    onCallAskClosed: (cb: (a: { id: number }) => void) => { ipcRenderer.on('workspace:call-ask-closed', (_e, a) => cb(a)); },
    onStatus: (cb: (s: unknown) => void) => { ipcRenderer.on('workspace:status', (_e, s) => cb(s)); },
  },

  // Cascade Cloud account: optional sign-in (loopback OAuth, tokens encrypted at
  // rest in the main process) + browsing the chats you started on the web.
  /** Where the Python sandbox runs, or null where this build has none. */
  sandbox: { python: () => ipcRenderer.invoke('sandbox:python') as Promise<string | null> },
  edit: (what: 'cut' | 'copy' | 'paste' | 'selectAll') => ipcRenderer.invoke('edit:do', what) as Promise<void>,
  cloud: {
    status: () => ipcRenderer.invoke('cloud:status') as Promise<{
      signedIn: boolean;
      user: { id: string; email: string | null; name: string | null; plan?: string } | null;
      serverUrl: string;
      storage: 'keychain' | 'encrypted-file';
    }>,
    login: (provider: 'google' | 'github') => ipcRenderer.invoke('cloud:login', provider) as Promise<{
      ok: boolean;
      error?: string;
      signedIn?: boolean;
      user?: { id: string; email: string | null; name: string | null; plan?: string } | null;
      storage?: 'keychain' | 'encrypted-file';
    }>,
    cancelLogin: () => ipcRenderer.invoke('cloud:cancelLogin') as Promise<{ ok: boolean }>,
    logout: () => ipcRenderer.invoke('cloud:logout') as Promise<{ ok: boolean; signedIn?: boolean }>,
    sessions: () => ipcRenderer.invoke('cloud:sessions') as Promise<{
      ok: boolean;
      error?: string;
      conversations: Array<{ id: string; title: string; updatedAt?: number }>;
    }>,
    messages: (id: string) => ipcRenderer.invoke('cloud:messages', id) as Promise<{
      ok: boolean;
      error?: string;
      messages: CloudMsg[];
    }>,
    // Cloud-backed sessions: write a locally-executed turn + branch operations,
    // so desktop chats join the shared cloud session tree (web + CLI too).
    // `account`: the account the request is for. The main process refuses it
    // (`accountChanged`) if another account is signed in by then, or
    // (`syncOff`) if syncing to the cloud is off now.
    createConversation: (title?: string, account?: CloudAccount) => ipcRenderer.invoke('cloud:createConversation', title, account) as Promise<{
      ok: boolean; error?: string; accountChanged?: boolean; syncOff?: boolean; conversation?: { id: string; title: string | null };
    }>,
    appendTurn: (id: string, turn: CloudTurn, account?: CloudAccount) => ipcRenderer.invoke('cloud:appendTurn', id, turn, account) as Promise<{
      ok: boolean; error?: string; accountChanged?: boolean; syncOff?: boolean; messages: CloudMsg[];
    }>,
    recordRunSpend: (run: { conversationId: string | null; outcome: 'answered' | 'failed' | 'stopped'; costUsd: number; why: string; runId?: string; endedAt?: number }, account?: CloudAccount) =>
      ipcRenderer.invoke('cloud:recordRunSpend', run, account) as Promise<{ ok: boolean; error?: string; accountChanged?: boolean; syncOff?: boolean; recorded?: boolean }>,
    selectBranch: (id: string, messageId: string) => ipcRenderer.invoke('cloud:selectBranch', id, messageId) as Promise<{
      ok: boolean; error?: string; messages: CloudMsg[];
    }>,
    deleteMessage: (id: string, messageId: string) => ipcRenderer.invoke('cloud:deleteMessage', id, messageId) as Promise<{
      ok: boolean; error?: string; messages: CloudMsg[];
    }>,
    renameConversation: (id: string, title: string) => ipcRenderer.invoke('cloud:renameConversation', id, title) as Promise<{ ok: boolean; error?: string }>,
    deleteConversation: (id: string) => ipcRenderer.invoke('cloud:deleteConversation', id) as Promise<{ ok: boolean; error?: string }>,
    // Key sync (E2E-encrypted): passphrase stays in the main process; only
    // ciphertext leaves the machine.
    // Whether runs are copied to the cloud, kept by the main process.
    syncOptOut: () => ipcRenderer.invoke('cloud:syncOptOut') as Promise<{ ok: boolean; optedOut?: boolean }>,
    setSyncOptOut: (optedOut: boolean) => ipcRenderer.invoke('cloud:setSyncOptOut', optedOut) as Promise<{ ok: boolean; optedOut?: boolean; error?: string }>,
    adoptSyncSetting: (legacyOptedOut: boolean) => ipcRenderer.invoke('cloud:adoptSyncSetting', legacyOptedOut) as Promise<{ ok: boolean; optedOut?: boolean; error?: string }>,
    syncPush: (passphrase: string) => ipcRenderer.invoke('cloud:syncPush', passphrase) as Promise<{ ok: boolean; error?: string; version?: number }>,
    syncPull: (passphrase: string) => ipcRenderer.invoke('cloud:syncPull', passphrase) as Promise<{ ok: boolean; error?: string; empty?: boolean; applied?: boolean; skipped?: { removed: string[]; clearedPins: string[]; revokedCredentials?: number; unusableCredentials?: number } }>,
  },

  // MCP servers — connect a remote server via OAuth (loopback in the main
  // process), list, and remove. Tokens are stored locally and auto-refreshed.
  connections: {
    status: () => ipcRenderer.invoke('connections:status'),
    change: (id: string, disconnect?: boolean) => ipcRenderer.invoke('connections:change', id, disconnect),
    cancel: () => ipcRenderer.invoke('connections:cancel'),
  },
  mcp: {
    list: () => ipcRenderer.invoke('mcp:list') as Promise<{ servers: Array<{ name: string; target: string; kind: 'oauth' | 'token' | 'local' | 'open' }> }>,
    connectOAuth: (url: string, name?: string) => ipcRenderer.invoke('mcp:connectOAuth', { url, name }) as Promise<{ ok: boolean; error?: string; name?: string }>,
    remove: (name: string) => ipcRenderer.invoke('mcp:remove', name) as Promise<{ ok: boolean }>,
    // Live discovery so Settings can offer per-tool selection; `disabled` is the
    // persisted deny list, so a server that gains tools later exposes them by
    // default rather than staying frozen at its shape on the day this last ran.
    tools: () => ipcRenderer.invoke('mcp:tools') as Promise<{
      servers: Array<{
        server: string;
        tools: Array<{ server: string; tool: string; name: string; description: string }>;
        error?: string;
      }>;
      disabled: string[];
      error?: string;
    }>,
    setToolEnabled: (name: string, enabled: boolean) =>
      ipcRenderer.invoke('mcp:setToolEnabled', { name, enabled }) as Promise<{ ok: boolean; disabled?: string[] }>,
  },

  // Built-in browser. The page renders in a native WebContentsView positioned
  // OVER the renderer at bounds this API supplies — an <iframe> would be
  // refused outright by most real sites' X-Frame-Options.
  browser: {
    open: (url: string | undefined, bounds: { x: number; y: number; width: number; height: number }) =>
      ipcRenderer.invoke('browser:open', { url, bounds }) as Promise<{ ok: boolean; error?: string; state?: BrowserState }>,
    hide: (reason?: 'modal') => ipcRenderer.invoke('browser:hide', { reason }) as Promise<{ ok: boolean }>,
    close: () => ipcRenderer.invoke('browser:close') as Promise<{ ok: boolean }>,
    setBounds: (bounds: { x: number; y: number; width: number; height: number }) =>
      ipcRenderer.invoke('browser:setBounds', bounds) as Promise<{ ok: boolean }>,
    navigate: (url: string) => ipcRenderer.invoke('browser:navigate', url) as Promise<{ ok: boolean; error?: string }>,
    back: () => ipcRenderer.invoke('browser:back') as Promise<{ ok: boolean }>,
    forward: () => ipcRenderer.invoke('browser:forward') as Promise<{ ok: boolean }>,
    reload: () => ipcRenderer.invoke('browser:reload') as Promise<{ ok: boolean }>,
    stop: () => ipcRenderer.invoke('browser:stop') as Promise<{ ok: boolean }>,
    state: () => ipcRenderer.invoke('browser:state') as Promise<BrowserState>,
    readPage: () => ipcRenderer.invoke('browser:readPage') as Promise<{ url: string; title: string; text: string } | null>,
    openExternal: (url: string) => ipcRenderer.invoke('browser:openExternal', url) as Promise<{ ok: boolean }>,
    // The kill switch, and its undo. Separate from the Settings toggle on
    // purpose: stopping the run that is acting now should not make the user go
    // and re-enable a feature they still want.
    stopAgent: (sessionId?: string) => ipcRenderer.invoke('browser:stopAgent', sessionId) as Promise<{ ok: boolean; state: BrowserState }>,
    resumeAgent: (sessionId?: string) => ipcRenderer.invoke('browser:resumeAgent', sessionId) as Promise<{ ok: boolean; state: BrowserState }>,
    // Returns its own unsubscribe. Without one the renderer had no way to
    // detach: every switch to the Browser view added another listener that
    // outlived the component, so navigation events fanned out to every
    // unmounted copy and EventEmitter eventually warned about the pile-up.
    onState: (cb: (s: BrowserState) => void): (() => void) => {
      const handler = (_e: unknown, s: BrowserState) => cb(s);
      ipcRenderer.on('browser:state', handler);
      return () => { ipcRenderer.removeListener('browser:state', handler); };
    },
  },

  // File system (safe subset)
  fs: {
    readDir: (dirPath: string) => ipcRenderer.invoke('fs:readDir', dirPath) as Promise<
      Array<{ name: string; fullPath: string; isDirectory: boolean }>
    >,
    readFile: (filePath: string) => ipcRenderer.invoke('fs:readFile', filePath) as Promise<string>,
    writeFile: (filePath: string, content: string) => ipcRenderer.invoke('fs:writeFile', filePath, content) as Promise<{ ok: boolean }>,
    mkdir: (dirPath: string) => ipcRenderer.invoke('fs:mkdir', dirPath) as Promise<{ ok: boolean }>,
    createFile: (filePath: string) => ipcRenderer.invoke('fs:createFile', filePath) as Promise<{ ok: boolean }>,
    rename: (oldPath: string, newPath: string) => ipcRenderer.invoke('fs:rename', oldPath, newPath) as Promise<{ ok: boolean }>,
    delete: (targetPath: string) => ipcRenderer.invoke('fs:delete', targetPath) as Promise<{ ok: boolean }>,
    search: (root: string, query: string) => ipcRenderer.invoke('fs:search', root, query) as Promise<Array<{ file: string; line: number; text: string }>>,
    fileInfo: (filePath: string) => ipcRenderer.invoke('fs:fileInfo', filePath) as Promise<{ size: number; head: Uint8Array }>,
    chatFile: (folder: string, href: string) => ipcRenderer.invoke('fs:chatFile', folder, href) as Promise<string | null>,
    readPicture: (filePath: string) => ipcRenderer.invoke('fs:readPicture', filePath) as Promise<string | null>,
    readFileDataUrl: (filePath: string, mime: string) => ipcRenderer.invoke('fs:readFileDataUrl', filePath, mime) as Promise<{ ok: true; url: string } | { ok: false; error: string; limit?: number }>,
    openPath: (filePath: string) => ipcRenderer.invoke('fs:openPath', filePath) as Promise<{ ok: boolean; error?: string }>,
    showInFolder: (filePath: string) => ipcRenderer.invoke('fs:showInFolder', filePath) as Promise<{ ok: boolean; error?: string }>,
  },
});
