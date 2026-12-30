'use strict';

const path = require('node:path');
const { realpathSync } = require('node:fs');
const { realpath } = require('node:fs/promises');
const { Worker } = require('node:worker_threads');
const { workspaceEndpoint } = require('./cascade');
const { tools } = require('./project');
const { searchesWithProject } = require('./settings');
const { here } = require('./local');

const accessKey = 'cascadeAi.projectAccess.v1';
const callLimit = 25000;

/** The folders that are open, under names that differ, and where each really is. Only those on this computer. */
function openFolders(workspace) {
  const names = new Set();
  return (workspace.workspaceFolders || []).filter(f => f.uri.scheme === 'file').map(f => {
    const own = f.name.replaceAll(/[\\/\r\n]/g, ' ').trim() || 'project';
    let name = own;
    for (let n = 2; names.has(name); n++) name = own + ' ' + n;
    names.add(name);
    let real = f.uri.fsPath;
    try { real = realpathSync.native(real); } catch { /* it is gone, and nothing can be read there */ }
    return { name, path: f.uri.fsPath, real };
  });
}

/** Files that are open and not saved, as they are in the editor. The small ones first: a huge one must not crowd them out. */
async function draftsOf(workspace) {
  const all = {};
  let left = 16_000_000;
  const open = (workspace.textDocuments || []).filter(doc => doc.isDirty && doc.uri.scheme === 'file')
    .map(doc => ({ path: doc.uri.fsPath, text: doc.getText() })).sort((a, b) => a.text.length - b.text.length);
  for (const { path: at, text } of open) {
    const full = await realpath(at).catch(() => undefined);
    // Null: it has changed, and what is on the disk is not what the user sees.
    if (full) all[full] = (left -= text.length) >= 0 ? text : null;
  }
  return all;
}

const threadFor = (folders, file = 'project-worker.js') =>
  new Worker(path.join(__dirname, file), { workerData: { folders }, resourceLimits: { maxOldGenerationSizeMb: 512 } });

/** The text of one file of the project for the extension itself, with the same rules as for a run. Rejects with what is in the way. */
async function projectText(workspace, folders, name) {
  const drafts = await draftsOf(workspace);
  const worker = threadFor(folders);
  let timer;
  try {
    const { ok, output, error } = await new Promise((resolve, reject) => {
      timer = setTimeout(() => reject(new Error('It could not be read in time.')), 10000);
      worker.on('message', resolve);
      worker.on('error', () => reject(new Error('It could not be read.')));
      worker.postMessage({ id: 1, tool: 'text', input: { path: name }, drafts });
    });
    if (!ok) throw new Error(error);
    return output;
  } finally {
    clearTimeout(timer);
    void worker.terminate();
  }
}

/** Whether the agents may read this project: asked once for each project and account, kept in this workspace. */
function projectAccess({ workspaceState }, { workspace, window }) {
  const same = (saved, owner) => saved?.owner === owner && JSON.stringify(saved.folders) === JSON.stringify(places());
  // By where they really are: a path can lead to another folder tomorrow.
  const places = () => openFolders(workspace).map(f => f.real);

  /** 'none' (no folder on this computer is open), 'ask', 'on' or 'off'. */
  function state(owner) {
    if (!openFolders(workspace).length || !workspace.isTrusted) return 'none';
    const saved = workspaceState?.get(accessKey);
    return same(saved, owner) ? saved.on ? 'on' : 'off' : 'ask';
  }
  const set = (on, owner) => workspaceState?.update(accessKey, { on, owner, folders: places() });

  /** Asks, and remembers the answer. Undefined: neither, so nothing is to be sent. */
  async function ask(owner, other = 'Answer without it') {
    const folders = openFolders(workspace);
    const before = JSON.stringify(folders);
    const config = workspace.getConfiguration?.('cascadeAi');
    const choice = await window.showWarningMessage('Let Cascade’s agents read this project?', { modal: true, detail: [
      folders.map(f => '“' + f.name + '”').join(', '),
      '',
      'They list folders, search, and read the files your questions need. What they read goes to ' + (owner === here.id ? '' : 'Cascade and ') + 'your AI providers, and can cost more.',
      '',
      'Left out: hidden files, what .gitignore lists, and files that usually hold secrets. Text that looks like a key is hidden. They cannot change or run anything.',
      '',
      config && searchesWithProject(config)
        ? 'Your settings let them search the web meanwhile. A search goes to a search service and can contain words from your project.'
        : 'The web is off for them while they can read it.',
      '',
      'You are asked once for this project. The folder button under your message turns it off.',
    ].join('\n') }, 'Allow', ...(other ? [other] : []));
    if (!choice || before !== JSON.stringify(openFolders(workspace))) return undefined;
    await set(choice === 'Allow', owner);
    return choice === 'Allow';
  }

  /** The folders that were agreed to, as they are now. Undefined where they were not. */
  const agreed = owner => state(owner) === 'on' ? openFolders(workspace) : undefined;

  return { state, ask, agreed, off: owner => set(false, owner) };
}

/**
 * Answers what one run asks of the project: of `folders`, those that were agreed to, whatever is
 * opened meanwhile. `account()` gives the sign-in of the run's owner, and
 * `onSeen` hears which files were read. Nothing is answered once `signal` has fired.
 */
function projectSession({ folders, workspace, account, owner, send, signal, onSeen = () => {}, limit = callLimit, file = 'project-worker.js' }) {
  const calls = new Map();
  let key, worker, over = false;

  function start() {
    const started = worker = threadFor(folders, file);
    started.on('message', ({ id, ok, output, error, seen }) => {
      if (worker !== started || !calls.has(id)) return;
      if (ok && seen?.length && !calls.get(id).cancelled) onSeen([seen].flat());
      settle(id, ok ? { ok, output } : { ok: false, error });
    });
    // One that broke, for want of memory perhaps: what it has worked on longest is the likely reason.
    const gone = () => { if (worker === started) restart([...calls.values()].find(call => call.ready)?.message.id); };
    started.on('error', gone);
    started.on('exit', gone);
    for (const call of calls.values()) if (call.ready) post(call);
  }
  function restart(culprit) {
    const old = worker;
    worker = undefined;
    void old?.terminate();
    if (over) return;
    // What nobody waits for any more is not begun again.
    for (const [id, call] of calls) if (call.cancelled) settle(id);
    if (culprit) settle(culprit, { ok: false, error: 'This took too long or needed too much memory. Search for something simpler, or in one folder.' });
    if (calls.size) start();
  }
  function post(call) {
    clearTimeout(call.timer);
    call.timer = setTimeout(() => restart(call.message.id), limit);
    worker.postMessage(call.message);
  }
  function settle(id, result) {
    const call = calls.get(id);
    if (!call) return;
    clearTimeout(call.timer);
    calls.delete(id);
    if (!call.cancelled) void answer({ v: 1, t: 'result', id, ...result });
  }

  async function answer(frame) {
    const body = JSON.stringify({ key, frame });
    for (let wait = 500; !over && !signal.aborted; wait *= 3) {
      try {
        // A run can outlast an access token. What was agreed to was for one account.
        const saved = await account();
        if (saved?.id !== owner || over || signal.aborted) return dispose();
        const res = await send(workspaceEndpoint, {
          method: 'POST', redirect: 'error', signal, body,
          headers: { Authorization: 'Bearer ' + saved.access, 'Content-Type': 'application/json' },
        });
        await res.body?.cancel?.();
        if (res.status === 404) return dispose();
        if (res.status !== 429 && res.status < 500) return;
      } catch { /* the network: once more, a little later */ }
      if (wait > 5000) return;
      await new Promise(resolve => setTimeout(resolve, wait));
    }
  }

  async function take(message) {
    if (over || !message || typeof message.key !== 'string') return;
    if (message.open === true && !key) {
      key = message.key;
      return answer({ v: 1, t: 'ready', label: folders.map(f => f.name).join(', ').slice(0, 80), tools });
    }
    if (message.key !== key) return;
    if (message.closed) return dispose();
    let frame;
    try { frame = JSON.parse(message.frame); } catch { return; }
    if (frame?.v !== 1 || typeof frame.id !== 'string') return;
    if (frame.t === 'cancel') {
      // It keeps its time limit: a search that never ends still has to be stopped.
      const call = calls.get(frame.id);
      if (call) call.cancelled = true;
      return;
    }
    if (frame.t !== 'call' || calls.has(frame.id) || calls.size >= 16) return;
    const call = { message: { id: frame.id, tool: String(frame.tool), input: frame.input } };
    calls.set(frame.id, call);
    // Only what was offered.
    if (!tools.some(one => one.name === frame.tool)) return settle(frame.id, { ok: false, error: 'This project can only be read: ' + tools.map(one => one.name).join(', ') + '.' });
    if (['file_read', 'grep'].includes(frame.tool)) call.message.drafts = await draftsOf(workspace);
    if (over || calls.get(frame.id) !== call) return;
    call.ready = true;
    try {
      if (worker) post(call); else start();
    } catch {
      settle(frame.id, { ok: false, error: 'The project could not be read.' });
    }
  }

  function dispose() {
    over = true;
    for (const call of calls.values()) clearTimeout(call.timer);
    calls.clear();
    const old = worker;
    worker = undefined;
    void old?.terminate();
  }

  return { take: message => { void take(message).catch(() => {}); }, dispose };
}

module.exports = { openFolders, projectAccess, projectSession, projectText };
