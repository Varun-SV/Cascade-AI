'use strict';

// Cascade on this computer: the terminal program that the user has installed. It is started for
// each request and asked over its input and output, in the frames cascadeai.in sends, so all
// that reads an answer or a project here is the same for both. No port is opened, and what it is
// signed in with (a ChatGPT plan, provider keys) stays in that program.

const { spawn: spawnProcess } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const readline = require('node:readline');
const { CascadeError, endpoint, workspaceEndpoint } = require('./cascade');
const { networkEnv } = require('./network');

// The first version that answers an editor.
const since = '1.9.0';
const packageName = 'cascade-ai';
/** Whoever asks on this computer. There is no account. */
const here = { kind: 'computer', id: 'this-computer', access: '' };
const usagePage = 'https://chatgpt.com/settings/usage';
const signOfLife = 15000;

const isFile = file => { try { return fs.statSync(file).isFile(); } catch { return false; } };
const inside = (dir, folder) => {
  const way = path.relative(folder, dir);
  // A folder can be called "..more", and is inside all the same.
  return !way || (way !== '..' && !way.startsWith('..' + path.sep) && !path.isAbsolute(way));
};

const real = file => { try { return fs.realpathSync.native(file); } catch { return file; } };

/** Whether something is in one of the open folders, as it is named or as it really is. */
function within(folders) {
  const open = folders.flatMap(folder => [folder, real(folder)]);
  return file => [file, real(file)].some(one => open.some(folder => inside(one, folder)));
}

/** The folders of PATH that commands may come from: whole paths, and none in a project that is open. */
function safeDirs(folders, env = process.env) {
  const theirs = within(folders);
  return String(env.PATH ?? env.Path ?? '').split(path.delimiter).map(dir => dir.replace(/^"|"$/g, ''))
    .filter(dir => path.isAbsolute(dir) && !theirs(dir));
}

/**
 * Where the program is, as a command that needs no shell. `chosen` is the path from the user's
 * own settings, which no project can set. Else it is looked for in PATH. An open project could
 * bring its own "cascade", or its own "node" to run it with, also behind a link: neither is used.
 */
function findProgram({ chosen, folders = [], env = process.env, platform = process.platform } = {}) {
  const windows = platform === 'win32';
  const theirs = within(folders);
  const runs = file => {
    if (!isFile(file)) return false;
    if (windows) return true;
    try { fs.accessSync(file, fs.constants.X_OK); return true; } catch { return false; }
  };
  const dirs = safeDirs(folders, env);
  const first = name => dirs.map(dir => path.join(dir, name)).find(file => runs(file) && !theirs(file));
  // npm's program is a script. Its own first line would look for Node once more, so it is given one.
  const viaNode = (script, beside) => {
    const name = windows ? 'node.exe' : 'node';
    const near = path.join(beside, name);
    const node = runs(near) && !theirs(near) ? near : first(name);
    return isFile(script) && node ? { command: node, args: [script] } : undefined;
  };
  const entry = (file, trusted) => {
    if (!trusted && theirs(file)) return undefined;
    // On Windows npm makes a batch file, which only a shell can run. The script it starts stands beside it.
    if (windows && !/\.(?:exe|[cm]?js)$/i.test(file)) {
      const script = path.join(path.dirname(file), 'node_modules', packageName, 'bin', 'cascade.js');
      return trusted || !theirs(script) ? viaNode(script, path.dirname(file)) : undefined;
    }
    return /\.[cm]?js$/i.test(real(file)) ? viaNode(real(file), path.dirname(file)) : { command: file, args: [] };
  };
  if (chosen) return path.isAbsolute(chosen) && isFile(chosen) ? entry(chosen, true) : undefined;
  for (const dir of dirs) {
    const file = path.join(dir, windows ? 'cascade.cmd' : 'cascade');
    const found = runs(file) && entry(file);
    if (found) return found;
  }
}

const parts = version => /^(\d+)\.(\d+)\.(\d+)/.exec(version)?.slice(1).map(Number);
function older(version, than) {
  const a = parts(version), b = parts(than);
  if (!a) return true;
  for (let n = 0; n < 3; n++) if (a[n] !== b[n]) return a[n] < b[n];
  return false;
}

function localCascade(context, { workspace }, { spawn = spawnProcess, find = findProgram, stopAfter = 6000 } = {}) {
  const runs = new Set();
  let checked;

  const folders = () => (workspace.workspaceFolders || []).map(folder => folder.uri.fsPath);
  const program = () => find({ chosen: String(workspace.getConfiguration?.('cascadeAi')?.get('program') || '').trim(), folders: folders() });
  /** For all that is started here: PATH without the open project, and VS Code's way through the network. */
  const environment = () => ({ PATH: safeDirs(folders()).join(path.delimiter), ...networkEnv(workspace) });

  /** The extension's own, to start the program in: it would read settings from the one it is in. VS Code only names it. */
  function folder() {
    const at = context.globalStorageUri.fsPath;
    fs.mkdirSync(at, { recursive: true });
    return at;
  }

  function start({ command, args }, more) {
    const cwd = folder();
    const env = { ...process.env };
    // VS Code's own, which would change what Node does in there.
    for (const name of Object.keys(env)) if (/^(?:ELECTRON_|VSCODE_|NODE_OPTIONS$|PATH$)/i.test(name)) delete env[name];
    Object.assign(env, environment());
    return spawn(command, [...args, ...more], { cwd, env, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
  }

  /** What it says to `more`, whole. For a word it says at once. */
  function output(found, more, input) {
    return new Promise((resolve, reject) => {
      const child = start(found, more);
      const timer = setTimeout(() => { child.kill(); reject(new Error('timeout')); }, 20000);
      let text = '';
      child.stdout.setEncoding('utf8');
      child.stdout.on('data', data => { if (text.length < 1_000_000) text += data; });
      child.on('error', error => { clearTimeout(timer); reject(error); });
      child.on('close', () => { clearTimeout(timer); resolve(text); });
      child.stdin.on('error', () => {});
      if (input) child.stdin.write(input); else child.stdin.end();
    });
  }

  /** The program, once it is known to be new enough. Asked again only where the file has changed. */
  async function ready() {
    const found = program();
    if (!found) throw new CascadeError('Cascade was not found on this computer. Set it up with Cascade AI: Where Cascade Runs.');
    const file = found.args[0] || found.command;
    const key = file + '\n' + fs.statSync(file, { throwIfNoEntry: false })?.mtimeMs;
    if (checked?.key !== key) {
      const said = (await output(found, ['--version']).catch(() => '')).trim().split('\n').at(-1);
      checked = { key, version: parts(said) ? said : '' };
      if (!checked.version) checked.key = '';
    }
    if (!checked.version) throw new CascadeError('Cascade on this computer did not start. Try "cascade doctor" in a terminal.');
    if (older(checked.version, since)) throw new CascadeError('Cascade on this computer is version ' + checked.version + ', and this needs ' + since + ' or newer. Update it with Cascade AI: Where Cascade Runs.');
    return found;
  }

  const line = message => JSON.stringify({ v: 1, ...message }) + '\n';
  const read = text => { try { const m = JSON.parse(text); return m?.v === 1 ? m : undefined; } catch { return undefined; } };

  /** What is set up there: { state: 'missing' | 'old' | 'broken' | 'empty' | 'ready', version?, providers?, message? }. No model is called. */
  async function status() {
    if (!program()) return { state: 'missing' };
    let found;
    try { found = await ready(); } catch (err) {
      return { state: checked?.version ? 'old' : 'broken', version: checked?.version, message: err.message };
    }
    const text = await output(found, ['editor'], line({ t: 'status' })).catch(() => '');
    const said = text.split('\n').map(read).find(m => m?.t === 'status');
    if (!said || !Array.isArray(said.providers)) return { state: 'broken', version: checked.version, message: 'Cascade on this computer did not answer. Try "cascade doctor" in a terminal.' };
    return { state: said.ready === true ? 'ready' : 'empty', version: checked.version, providers: said.providers.filter(p => typeof p === 'string').slice(0, 20) };
  }

  /** Read connection flags only. Labels, URLs and CLI actions are owned by the extension. */
  async function connections() {
    const text = await output(await ready(), ['connections', 'list', '--json']);
    let rows;
    try { rows = JSON.parse(text.trim().split('\n').at(-1)); } catch { /* older CLI */ }
    if (!Array.isArray(rows)) throw new CascadeError('Connections needs Cascade CLI 1.11.0 or newer. Update the CLI on this computer.');
    return new Map(rows.filter(r => typeof r?.id === 'string').map(r => [r.id, r.configured === true]));
  }

  /** The models that can be chosen there, as { id: 'provider:model', name }. None is called. */
  async function models() {
    const text = await output(await ready(), ['editor'], line({ t: 'models' })).catch(() => '');
    const said = text.split('\n').map(read).find(m => m?.t === 'models');
    return Array.isArray(said?.models) ? said.models.filter(m => typeof m?.id === 'string' && typeof m.name === 'string').slice(0, 2000) : [];
  }

  async function* answer(run, signal) {
    const { child } = run;
    const waiting = [];
    let wake = () => {};
    const put = item => { waiting.push(item); wake(); };
    const lines = readline.createInterface({ input: child.stdout, crlfDelay: Infinity });
    lines.on('line', text => {
      const m = read(text);
      if (m?.t === 'end') return put({ end: true });
      if (m?.t !== 'frame') return; // something else that was printed
      const own = m.frame?.cascade?.workspace;
      if (own?.open === true && typeof own.key === 'string') run.key ??= own.key;
      put({ text: 'data: ' + JSON.stringify(m.frame) + '\n\n' });
    });
    child.on('error', () => put({ gone: true }));
    child.on('close', () => put({ gone: true }));
    const stopped = () => put({ stopped: true });
    signal.addEventListener('abort', stopped, { once: true });
    // As cascadeai.in does it: agents can be at work for minutes and have nothing to say.
    const alive = setInterval(() => put({ text: ': working\n\n' }), signOfLife);
    try {
      for (;;) {
        if (signal.aborted) signal.throwIfAborted();
        const item = waiting.shift();
        if (!item) { await new Promise(resolve => { wake = resolve; }); continue; }
        if (item.gone) throw new CascadeError('Cascade on this computer stopped before the answer was done. Try again, or run "cascade doctor" in a terminal.');
        if (item.end) { yield Buffer.from('data: [DONE]\n\n'); return; }
        if (item.text) yield Buffer.from(item.text);
      }
    } finally {
      clearInterval(alive);
      signal.removeEventListener('abort', stopped);
      finish(run);
    }
  }

  /** The end of its input tells it to stop: calls that are under way are given up. One that does not listen is ended. */
  function finish(run) {
    if (!runs.delete(run)) return;
    run.child.stdin.end();
    const timer = setTimeout(() => run.child.kill(), stopAfter);
    run.child.on('close', () => clearTimeout(timer));
  }

  /** In place of `fetch`, for the two addresses a chat uses. */
  async function send(url, { body, signal }) {
    if (url === workspaceEndpoint) {
      const { key, frame } = JSON.parse(body);
      const run = [...runs].find(one => one.key === key);
      run?.child.stdin.write(line({ t: 'workspace', key, frame }));
      return new Response(null, { status: run ? 204 : 404 });
    }
    if (url !== endpoint) throw new CascadeError('Cascade on this computer has no answer to this.');
    const found = await ready();
    signal?.throwIfAborted();
    const run = { child: start(found, ['editor']) };
    runs.add(run);
    run.child.stdin.on('error', () => {});
    const payload = JSON.parse(body);
    delete payload.readApps;
    const enabled = context.globalState?.get('cascade.readApps');
    if (Array.isArray(enabled) && enabled.length) payload.readApps = enabled;
    run.child.stdin.write(line({ t: 'run', body: payload }));
    return { ok: true, status: 200, headers: new Headers({ 'Content-Type': 'text/event-stream' }), body: answer(run, signal || new AbortController().signal) };
  }

  return { connections, environment, folder, models, program, send, status, dispose() { for (const run of [...runs]) finish(run); } };
}

module.exports = { findProgram, here, localCascade, older, packageName, since, usagePage };
