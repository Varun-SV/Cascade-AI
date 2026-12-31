'use strict';

const fs = require('node:fs/promises');
const { join } = require('node:path');
const { openFolders } = require('./access');
const { CascadeError } = require('./cascade');

// A website of the open project, live beside the editor, as it is typed. The page is put together and
// shown by media/preview.js (src/preview/browser): in a frame without an origin and without a network.

/** What a site is made of. Nothing hidden, and nothing that packages brought along. */
const kinds = 'html,htm,css,js,mjs,json,csv,tsv,txt,md,xml,geojson,svg,png,jpg,jpeg,gif,webp,avif,ico,woff,woff2,ttf,otf,mp4,webm,mp3,wav,ogg,vtt,glb,gltf,bin,wasm';
const excluded = new Set(['node_modules', 'bower_components', 'vendor', 'venv', 'env', '__pycache__', 'target', 'site-packages']);
const notThese = '**/{' + [...excluded, '.*'].join(',') + '}/**';
const most = 4000, mostBytes = 24 * 1024 * 1024;
const isPage = path => /\.html?$/i.test(path);

const escape = text => String(text).replace(/[&<>"]/g, c => '&#' + c.charCodeAt(0) + ';');
/** Nothing in it comes from the project but the name of the page to begin with. The frames have stricter rules of their own. */
function pageHtml({ script, start, cspSource }) {
  const far = "data: blob: https:";
  // The nested srcdoc frames inherit this policy. Their additional framePolicy limits HTTPS
  // and secure WebSockets to hosts the user approved, initially none.
  const policy = `default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval' ${cspSource} ${far}; style-src 'unsafe-inline' ${far}; img-src ${far}; media-src ${far}; font-src ${far}; connect-src ${far} wss:; worker-src blob:`;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${escape(policy)}"><title>Website preview</title>
<style>html,body,#site{height:100%;margin:0;padding:0}body{--cp-text:var(--vscode-foreground);--cp-ground:var(--vscode-editor-background);--cp-line:var(--vscode-panel-border,#8884);--cp-button:var(--vscode-button-secondaryBackground,transparent);--cp-accent:var(--vscode-focusBorder)}</style></head>
<body data-start="${escape(start)}"><div id="site"></div><script src="${escape(script)}"></script></body></html>`;
}

/** `ask`: puts words into the message box of the chat. */
function sitePreview(context, vscode, { ask }) {
  const { window, workspace, env, Uri, ViewColumn, RelativePattern } = vscode;
  let current;

  const pathOf = uri => workspace.asRelativePath(uri, false).replaceAll('\\', '/');
  const post = (owner, message) => {
    if (owner === current) void Promise.resolve(owner.panel.webview.postMessage(message)).catch(() => {});
  };
  const missing = () => new Error('There is no such file in the project.');

  /** Check both the list and each subsequent read. An entry or one of its parents can change in between. */
  async function inspect(owner, uri, path) {
    const base = owner.folder.uri;
    const parts = path.split('/');
    if (owner !== current || parts.some(part => !part || part.startsWith('.') || excluded.has(part)) || path.includes('\0')) return;
    if (workspace.getWorkspaceFolder(uri)?.uri.toString() !== base.toString() || Uri.joinPath(base, ...parts).toString() !== uri.toString()) return;
    if (owner.root) {
      const root = await owner.root;
      if (!root) return;
      const full = join(root, path);
      if (await fs.realpath(uri.fsPath) !== full) return;
      const stat = await fs.lstat(full, { bigint: true });
      return stat.isFile() ? { full, stat, size: Number(stat.size) } : undefined;
    }
    // A virtual provider knows its own files. SymbolicLink is combined with File or Directory.
    let at = base;
    for (const [i, part] of parts.entries()) {
      at = Uri.joinPath(at, part);
      const stat = await workspace.fs.stat(at);
      if (i === parts.length - 1) return stat.type === vscode.FileType.File ? { size: stat.size } : undefined;
      if (stat.type !== vscode.FileType.Directory) return;
    }
  }

  async function files(owner) {
    const request = ++owner.request;
    const pattern = glob => new RelativePattern(owner.folder, glob);
    const uris = await workspace.findFiles(pattern('**/*.{' + kinds + '}'), pattern(notThese), most);
    const all = (await Promise.all(uris.map(async uri => {
      const path = pathOf(uri);
      const stat = await inspect(owner, uri, path).catch(() => undefined);
      return stat && { uri, path, size: stat.size };
    }))).filter(Boolean);
    if (request === owner.request) owner.listed = new Map(all.map(f => [f.path, f.uri]));
    // The page budgets for these bytes before it asks read() for the editor's version.
    const dirty = new Map(workspace.textDocuments.filter(d => d.isDirty).map(d => [d.uri.toString(), d]));
    return all.map(({ uri, path, size }) => {
      const typed = dirty.get(uri.toString());
      return { path, size: typed ? Buffer.byteLength(typed.getText()) : size };
    });
  }

  async function read(owner, path) {
    const uri = owner.listed.get(path);
    const found = uri && await inspect(owner, uri, path).catch(() => undefined);
    if (!found || owner !== current) throw missing();
    const typed = workspace.textDocuments.find(d => d.isDirty && d.uri.toString() === uri.toString());
    const large = () => new Error(path + ' is too large for the preview.');
    if (!typed && found.size > mostBytes) throw large();
    if (typed || !found.full) {
      const bytes = typed ? new TextEncoder().encode(typed.getText()) : await workspace.fs.readFile(uri);
      if (bytes.length > mostBytes) throw large();
      return bytes;
    }
    // Read only the ordinary file we just checked, even if the path was replaced while opening.
    const { O_RDONLY, O_NOFOLLOW = 0, O_NONBLOCK = 0 } = fs.constants;
    const file = await fs.open(found.full, O_RDONLY | O_NOFOLLOW | O_NONBLOCK).catch(() => { throw missing(); });
    try {
      const stat = await file.stat({ bigint: true });
      if (!stat.isFile() || stat.ino !== found.stat.ino || stat.dev !== found.stat.dev || await fs.realpath(uri.fsPath) !== found.full) throw missing();
      if (stat.size > mostBytes) throw large();
      const bytes = new Uint8Array(Number(stat.size));
      let at = 0;
      while (at < bytes.length) {
        const { bytesRead } = await file.read(bytes, at, bytes.length - at, at);
        if (!bytesRead) break;
        at += bytesRead;
      }
      return bytes.subarray(0, at);
    } finally { await file.close(); }
  }

  async function heard(owner, message) {
    if (owner !== current) return;
    if (message?.type === 'ask' && typeof message.text === 'string') {
      const { page, text } = message;
      // The preview uses one folder. The chat addresses files by project name when several are open.
      if (workspace.workspaceFolders?.length > 1 && owner.listed.has(page)) {
        const roots = openFolders(workspace);
        const name = owner.folder.uri.scheme === 'file'
          ? roots.length > 1 && roots.find(f => f.path === owner.folder.uri.fsPath)?.name
          : owner.folder.name;
        if (name) return ask(text.replace(page, () => name + '/' + page).slice(0, 4000));
      }
      return ask(text.slice(0, 4000));
    }
    if (message?.type === 'open' && /^https?:\/\//i.test(String(message.url))) return env.openExternal(Uri.parse(message.url));
    if (!Number.isInteger(message?.id) || !['files', 'read'].includes(message.type)) return;
    try {
      post(owner, { type: 'answer', id: message.id, value: message.type === 'files' ? await files(owner) : await read(owner, message.path) });
    } catch (error) {
      post(owner, { type: 'answer', id: message.id, error: error instanceof Error ? error.message.slice(0, 300) : 'The file could not be read.' });
    }
  }

  /** Shows this page, or the one in the editor, or the project's first. */
  async function show(uri) {
    const active = uri?.fsPath ? uri : window.activeTextEditor?.document.uri;
    const its = active && workspace.getWorkspaceFolder(active);
    if (!its && active && isPage(active.fsPath)) throw new CascadeError('Open the folder containing this HTML file to preview it.');
    const folder = its || current?.folder || workspace.workspaceFolders?.[0];
    if (!folder) throw new CascadeError('Open the folder of the website first.');
    const start = its && isPage(pathOf(active)) ? pathOf(active) : '';
    if (current && folder.uri.toString() === current.folder.uri.toString()) {
      current.panel.reveal(current.panel.viewColumn, true);
      if (start) post(current, { type: 'show', page: start });
      return;
    }
    current?.panel.dispose();
    const media = Uri.joinPath(context.extensionUri, 'media');
    const panel = window.createWebviewPanel('cascadeAi.preview', 'Website preview', { viewColumn: ViewColumn.Beside, preserveFocus: true },
      { enableScripts: true, enableCommandUris: false, localResourceRoots: [media], retainContextWhenHidden: true });
    const root = folder.uri.scheme === 'file' ? fs.realpath(folder.uri.fsPath).catch(() => null) : null;
    const owner = current = { panel, folder, root, listed: new Map(), request: 0 };
    const changed = () => post(owner, { type: 'changed' });
    const watcher = workspace.createFileSystemWatcher(new RelativePattern(folder, '**/*.{' + kinds + '}'));
    const watching = [watcher, watcher.onDidChange(changed), watcher.onDidCreate(changed), watcher.onDidDelete(changed),
      workspace.onDidChangeTextDocument(({ document: { uri } }) => { if (owner.listed.get(pathOf(uri))?.toString() === uri.toString()) changed(); }),
      panel.webview.onDidReceiveMessage(message => heard(owner, message))];
    panel.onDidDispose(() => {
      if (current === owner) current = undefined;
      for (const one of watching) one.dispose();
    });
    panel.webview.html = pageHtml({ script: panel.webview.asWebviewUri(Uri.joinPath(media, 'preview.js')), start, cspSource: panel.webview.cspSource });
  }

  return { show, dispose: () => current?.panel.dispose() };
}

module.exports = { pageHtml, sitePreview };
