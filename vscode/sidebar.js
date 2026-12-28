'use strict';

const { modes, tasks } = require('./cascade');

function selectionInfo(editor) {
  if (!editor || editor.selection.isEmpty) return { name: 'Select code in the editor', detail: 'Choose a snippet to get started.' };
  if (editor.selections.length !== 1) return { name: 'Multiple selections', detail: 'Choose one block of code.' };
  const { document, selection } = editor;
  const from = selection.start.line + 1;
  const to = Math.max(from, selection.end.line + (selection.end.character ? 1 : 0));
  const name = document.fileName.split(/[\\/]/).pop();
  const lines = from === to ? 'Line ' + from : 'Lines ' + from + '–' + to;
  return { name, detail: document.languageId + ' · ' + lines, ready: true };
}

// Only these messages can cross from the composer to the extension host.
// Never accept a command name, endpoint, credential or code from the view.
function actionFor(message) {
  if (!message || typeof message.type !== 'string') return;
  if (message.type === 'run') {
    if (typeof message.task !== 'string' || !Object.hasOwn(tasks, message.task)) return;
    if (!modes.some(m => m.id === message.mode)) return;
    if (typeof message.question !== 'string' || message.question.length > 2000) return;
    if (message.task === 'ask' && !message.question.trim()) return;
    return { type: 'run', task: message.task, mode: message.mode, question: message.question.trim() };
  }
  if (['ready', 'check', 'guide', 'demo', 'dashboard', 'setKey', 'forgetKey', 'cancel', 'latest', 'copy', 'clear'].includes(message.type)) {
    return { type: message.type };
  }
}

function sidebarHtml(webview, media, Uri) {
  const { randomBytes } = require('node:crypto');
  const { readFileSync } = require('node:fs');
  const nonce = randomBytes(18).toString('base64');
  const asset = file => webview.asWebviewUri(Uri.joinPath(media, file)).toString();
  return readFileSync(Uri.joinPath(media, 'sidebar.html').fsPath, 'utf8')
    .replaceAll('{{nonce}}', nonce)
    .replace('{{origin}}', webview.cspSource)
    .replace('{{style}}', asset('sidebar.css'))
    .replace('{{script}}', asset('sidebar.js'));
}

function installSidebar(context, vscode, status, handle) {
  const { window, Uri } = vscode;
  let view;
  let generation = 0;
  async function refresh() {
    if (!view?.visible) return;
    const current = ++generation;
    const data = await status();
    if (view?.visible && current === generation) {
      await view.webview.postMessage({ ...data, selection: selectionInfo(window.activeTextEditor) });
    }
  }
  function update() {
    // A pending post can race the disposal of a hidden view.
    void refresh().catch(() => {});
  }

  const provider = {
    resolveWebviewView(next) {
      view = next;
      const webview = next.webview;
      const media = Uri.joinPath(context.extensionUri, 'media');
      webview.options = { enableScripts: true, localResourceRoots: [media] };
      const events = [
        next.onDidChangeVisibility(update),
        window.onDidChangeActiveTextEditor(update),
        window.onDidChangeTextEditorSelection(update),
        webview.onDidReceiveMessage(message => {
          const action = actionFor(message);
          if (!action) return;
          if (action.type === 'ready') update();
          else void handle(action);
        }),
      ];
      next.onDidDispose(() => {
        if (view === next) view = undefined;
        for (const event of events) event.dispose();
      });
      webview.html = sidebarHtml(webview, media, Uri);
    },
  };
  context.subscriptions.push(window.registerWebviewViewProvider('cascadeAi.actions', provider));
  return update;
}

module.exports = { installSidebar, selectionInfo, actionFor };
