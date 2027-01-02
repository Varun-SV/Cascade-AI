'use strict';

const { maxQuestion, modes, tasks } = require('./cascade');
const { fits } = require('./options');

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
  if (message.type === 'send') {
    if (!modes.some(m => m.id === message.mode) || typeof message.question !== 'string' ||
        !message.question.trim() || message.question.length > maxQuestion) return;
    return { type: 'send', mode: message.mode, question: message.question };
  }
  if (message.type === 'attach' && ['file', 'files', 'selection', 'outline'].includes(message.kind)) {
    return { type: 'attach', kind: message.kind };
  }
  if (['open', 'delete', 'rename', 'preview', 'unpin', 'keep', 'dismiss'].includes(message.type) &&
      typeof message.id === 'string' && message.id.length <= 64) return { type: message.type, id: message.id };
  if (message.type === 'set' && typeof message.name === 'string' && fits(message.name, message.value)) return { type: 'set', name: message.name, value: message.value };
  if (message.type === 'model' && ['modelPlan', 'modelManage', 'modelWork'].includes(message.name)) return { type: 'model', name: message.name };
  if (message.type === 'copyText' && typeof message.text === 'string' && message.text.length <= 240000) {
    return { type: 'copyText', text: message.text };
  }
  if (message.type === 'run') {
    if (typeof message.task !== 'string' || !Object.hasOwn(tasks, message.task)) return;
    if (!modes.some(m => m.id === message.mode)) return;
    if (typeof message.question !== 'string' || message.question.length > 2000) return;
    if (message.task === 'ask' && !message.question.trim()) return;
    return { type: 'run', task: message.task, mode: message.mode, question: message.question.trim() };
  }
  if (['ready', 'new', 'clearHistory', 'project', 'stop', 'where', 'here', 'usage', 'signIn', 'google', 'github', 'signOut', 'cancelLogin', 'check', 'guide', 'demo', 'dashboard', 'connections', 'keys', 'memory', 'website', 'settings', 'setKey', 'forgetKey', 'cancel', 'latest', 'copy', 'clear'].includes(message.type)) {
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
    .replace('{{activity}}', asset('activity.js'))
    .replace('{{script}}', asset('sidebar.js'));
}

function installSidebar(context, vscode, status, handle) {
  const { window, Uri } = vscode;
  let view;
  let generation = 0;
  let pendingFocus, pendingDraft;
  let ready = false;
  function push(message) {
    if (message.type === 'focus') pendingFocus = message;
    // Words for the message box wait until there is one.
    if (message.type === 'draft' && !(view?.visible && ready)) pendingDraft = message;
    if (view?.visible && ready) {
      void Promise.resolve(view.webview.postMessage(message)).catch(() => {});
      if (message.type === 'focus') pendingFocus = undefined;
    }
  }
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
  // A retained sidebar can become visible without another ready message.
  function shown() {
    update();
    if (!view?.visible || !ready) return;
    if (pendingFocus) push(pendingFocus);
    if (pendingDraft) push(pendingDraft);
    pendingDraft = undefined;
  }

  const provider = {
    resolveWebviewView(next) {
      ready = false;
      view = next;
      const webview = next.webview;
      const media = Uri.joinPath(context.extensionUri, 'media');
      webview.options = { enableScripts: true, localResourceRoots: [media] };
      const events = [
        next.onDidChangeVisibility(shown),
        window.onDidChangeActiveTextEditor(update),
        webview.onDidReceiveMessage(message => {
          const action = actionFor(message);
          if (!action) return;
          if (action.type === 'ready') {
            ready = true;
            shown();
          }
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
  context.subscriptions.push(window.registerWebviewViewProvider('cascadeAi.actions', provider, {
    webviewOptions: { retainContextWhenHidden: true },
  }));
  return { update, push };
}

module.exports = { installSidebar, selectionInfo, actionFor };
