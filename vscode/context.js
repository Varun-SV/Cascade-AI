'use strict';

const path = require('node:path');
const { realpath } = require('node:fs/promises');
const { randomUUID } = require('node:crypto');
const { CascadeError, maxSelection, validateSelection } = require('./cascade');

const maxChars = 1000000;
const maxParts = 20;
const ignored = /(^|\/)(?:\.|node_modules\/|vendor\/|dist\/|out\/|coverage\/|build\/|__pycache__\/|target\/|package-lock\.json$|yarn\.lock$|pnpm-lock\.yaml$)/i;
const privateNames = ['.env', '.npmrc', '.netrc', 'credential', 'credentials', 'secret', 'secrets',
  'id_rsa', 'id_dsa', 'id_ed25519', 'id_ecdsa'];
const privateExtensions = new Set(['pem', 'key', 'crt', 'p12', 'pfx', 'keystore', 'kdbx']);
const binary = /\.(?:png|jpg|gif|jpeg|webp|zip|ico|pdf|mp4|wav|gz|bin|so|wasm|exe|dll|class|woff2?|sqlite|db)$/i;

function privateFile(name) {
  const base = path.posix.basename(name).toLowerCase();
  return privateNames.some(stem => base === stem || base.startsWith(stem + '.')) ||
    privateExtensions.has(path.posix.extname(base).slice(1));
}

function eligible(name) {
  return name && !path.isAbsolute(name) && !name.includes('..' + '/') &&
    !ignored.test(name) && !privateFile(name) && !binary.test(name) && !/[\r\n\0]/.test(name);
}

async function workspacePath(workspace, uri) {
  const root = workspace.getWorkspaceFolder(uri);
  if (!root || root.uri.scheme !== 'file' || uri.scheme !== 'file') {
    throw new CascadeError('Choose a file in a local workspace, or attach selected text.');
  }
  const relative = workspace.asRelativePath(uri, workspace.workspaceFolders.length > 1).replaceAll('\\', '/');
  if (!eligible(relative)) throw new CascadeError('Choose a regular source file without credentials.');
  const [base, file] = await Promise.all([realpath(root.uri.fsPath), realpath(uri.fsPath)]);
  const within = path.relative(base, file);
  if (path.isAbsolute(within) || !eligible(within.replaceAll('\\', '/'))) {
    throw new CascadeError('That path resolves outside the project or to an excluded file.');
  }
  return relative;
}

function snapshot(name, text) {
  if (text.includes('\0')) throw new CascadeError('Binary files cannot be shared.');
  if (text.length > maxSelection) throw new CascadeError('This file is too large. Select the part you need, up to 400,000 characters, and add that.');
  validateSelection(text);
  return { id: randomUUID(), name, text };
}

async function filePart(workspace, uri) {
  const name = await workspacePath(workspace, uri);
  const stat = await workspace.fs.stat(uri);
  if (stat.size > 4 * maxSelection) throw new CascadeError('This file is too large. Select the part you need, up to 400,000 characters, and add that.');
  const doc = await workspace.openTextDocument(uri);
  return snapshot(name, doc.getText());
}

async function chooseContext({ workspace, window }, kind) {
  const editor = window.activeTextEditor;
  if (!workspace.isTrusted) throw new CascadeError('Open a trusted workspace to attach context.');
  if (kind === 'selection') {
    if (!editor || editor.selection.isEmpty || editor.selections.length !== 1) throw new CascadeError('Highlight one block of code in the editor.');
    const { document: doc, selection } = editor;
    const base = doc.fileName.split(/[\\/]/).pop();
    if (privateFile(base)) throw new CascadeError('Choose a source file without credentials.');
    const from = selection.start.line + 1;
    const to = Math.max(from, selection.end.line + (selection.end.character ? 1 : 0));
    return [snapshot(`${base}:${from}–${to}`, doc.getText(selection))];
  }
  if (!workspace.workspaceFolders?.length) throw new CascadeError('Open a folder in VS Code to share project files.');
  if (kind === 'file') {
    if (!editor) throw new CascadeError('Open a source file first.');
    return [await filePart(workspace, editor.document.uri)];
  }
  const uris = await workspace.findFiles('**/*', '**/{node_modules,.git,dist,build,coverage,target,vendor,out}/**', 2000);
  const items = uris.filter(uri => uri.scheme === 'file').map(uri => ({
    label: workspace.asRelativePath(uri, workspace.workspaceFolders.length > 1).replaceAll('\\', '/'), uri,
  })).filter(item => eligible(item.label)).sort((a, b) => a.label.localeCompare(b.label));
  if (!items.length) throw new CascadeError('No eligible local project files were found.');
  if (kind === 'outline') {
    // A bounded list of relative names. No file contents are read here.
    const names = [];
    let left = 23000;
    for (const item of items.slice(0, 300)) {
      if (item.label.length + 1 > left) break;
      names.push(item.label);
      left -= item.label.length + 1;
    }
    return [snapshot(`Workspace outline · ${names.length} paths`, names.join('\n'))];
  }
  if (kind !== 'files') throw new CascadeError('Choose a context source.');
  const selected = await window.showQuickPick(items, {
    title: 'Choose project files', canPickMany: true, placeHolder: 'Search by relative path · up to 20 files',
  });
  if (!selected?.length) return [];
  if (selected.length > maxParts) throw new CascadeError('Choose at most 20 files.');
  return Promise.all(selected.map(item => filePart(workspace, item.uri)));
}

function addParts(current, added) {
  const all = new Map(current.map(part => [part.name, part]));
  for (const part of added) all.set(part.name, part);
  const parts = [...all.values()];
  if (parts.length > maxParts || parts.reduce((n, p) => n + p.text.length, 0) > maxChars) {
    throw new CascadeError('Attach up to 20 items and 1,000,000 characters. Remove an item or choose a smaller part.');
  }
  return parts;
}

module.exports = { addParts, chooseContext, eligible, snapshot, workspacePath };
