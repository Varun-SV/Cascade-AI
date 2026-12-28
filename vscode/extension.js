'use strict';

const { CascadeError, complete, dashboardUrl, modes, validateSelection } = require('./cascade');
const { demo, report } = require('./report');

const secretName = 'cascadeAi.cascadeai.in.appKey';
const setupGuide = 'https://cascadeai.in/docs/other-apps';

function activate(context) {
  register(context, require('vscode'));
}

function register(context, vscode, send = fetch) {
  const { window, workspace, commands, env, Uri } = vscode;
  const { secrets, subscriptions } = context;
  let active = false;
  let controller;
  let closed = false;
  subscriptions.push({ dispose() { closed = true; controller?.abort(); } });

  function command(name, action) {
    subscriptions.push(commands.registerCommand('cascadeAi.' + name, async () => {
      if (!workspace.isTrusted) {
        await window.showWarningMessage('Use Cascade AI in a trusted workspace.');
        return;
      }
      try {
        await action();
      } catch (err) {
        if (closed) return;
        const message = err instanceof CascadeError ? err.message : 'Could not complete this action. Check your network connection and VS Code settings.';
        const choice = await window.showErrorMessage(message, 'Setup guide');
        if (choice === 'Setup guide') await env.openExternal(Uri.parse(setupGuide));
      }
    }));
  }

  async function setKey() {
    const key = (await window.showInputBox({
      title: 'Cascade AI · Set API key',
      prompt: 'Paste an app key from cascadeai.in → Settings → Connected apps. VS Code stores it in SecretStorage.',
      placeHolder: 'csk_…', password: true, ignoreFocusOut: true,
      validateInput: value => /^csk_[A-Za-z0-9_-]+$/.test(value.trim()) ? undefined : 'Use a Cascade app key beginning with csk_.',
    }))?.trim();
    if (!key) return;
    await secrets.store(secretName, key);
    return key;
  }

  async function getKey() {
    const saved = await secrets.get(secretName);
    if (saved) return saved;
    const action = await window.showInformationMessage(
      'Live review uses a Cascade Connected apps key and a provider configured for apps.',
      { modal: true }, 'Enter key', 'Setup guide', 'Offline demo');
    if (action === 'Enter key') return setKey();
    if (action === 'Setup guide') await env.openExternal(Uri.parse(setupGuide));
    if (action === 'Offline demo') show(demo);
    return undefined;
  }

  function show(result) {
    const title = result.offline ? 'Cascade AI · Demo' : result.question ? 'Cascade AI · Answer' : 'Cascade AI · Review';
    const panel = window.createWebviewPanel('cascadeAi.report', title, vscode.ViewColumn.Beside, {
      enableScripts: false, enableCommandUris: false, localResourceRoots: [],
    });
    panel.webview.html = report(result);
  }

  async function review(ask) {
    if (active) {
      await window.showInformationMessage('Finish or cancel your current Cascade request first.');
      return;
    }
    const editor = window.activeTextEditor;
    if (!editor || editor.selection.isEmpty) throw new CascadeError('Highlight some code in the editor first.');
    if (editor.selections.length !== 1) throw new CascadeError('Choose one contiguous selection for Cascade AI.');
    const { document, selection } = editor;
    const code = document.getText(selection);
    const version = document.version;
    const language = document.languageId;
    validateSelection(code);
    active = true;
    try {
      let question;
      if (ask) {
        question = (await window.showInputBox({
          title: 'Ask Cascade AI about this selection', placeHolder: 'Which edge cases should I test?',
          validateInput: q => q.length > 2000 ? 'Use up to 2,000 characters.' : undefined,
        }))?.trim();
        if (!question) return;
        validateSelection(question);
      }
      const key = await getKey();
      if (!key) return;
      const route = await window.showQuickPick(modes, { title: 'Cascade AI · Choose a route', placeHolder: 'How should Cascade handle this request?' });
      if (!route) return;
      const confirmed = await window.showWarningMessage(
        'Send this selection to cascadeai.in?',
        { modal: true, detail: language + ' · ' + code.length.toLocaleString() + ' characters · ' + route.label +
          '\n\nThe selected text, language and ' + (ask ? 'your question' : 'a review prompt') +
          ' go to Cascade and its model providers. The request can appear in your Cascade history and incur charges. Check for secrets before sending.' },
        'Send selection');
      if (confirmed !== 'Send selection' || closed) return;
      if (document.isClosed || document.version !== version || editor !== window.activeTextEditor ||
          editor.selections.length !== 1 || !editor.selection.isEqual(selection)) {
        throw new CascadeError('Your selection changed. Select the code and try again.');
      }
      const input = { code, question, language, mode: route.id };
      const result = await window.withProgress({
        location: vscode.ProgressLocation.Notification, title: 'Cascade AI · ' + route.label, cancellable: true,
      }, async (_progress, token) => {
        const run = controller = new AbortController();
        let timeout = false;
        const timer = setTimeout(() => { timeout = true; run.abort(); }, 180000);
        const listener = token.onCancellationRequested(() => run.abort());
        try {
          if (token.isCancellationRequested || closed) return;
          const output = await complete(input, key, run.signal, send);
          if (!run.signal.aborted) return output;
        } catch (err) {
          if (timeout) throw new CascadeError('Cascade took over three minutes. Check your history before retrying to avoid duplicate costs.');
          if (!run.signal.aborted) throw err;
        } finally {
          listener.dispose();
          clearTimeout(timer);
          controller = undefined;
        }
      });
      if (result && !closed) show({ ...input, ...result });
    } finally {
      active = false;
    }
  }

  // Use VS Code's built-in Simple Browser for the existing dashboard. The
  // dashboard handles its own login. Never forward a Cascade Cloud credential.
  async function openTree() {
    const port = workspace.getConfiguration('cascadeAi').get('dashboardPort', 4891);
    const url = dashboardUrl(port);
    try {
      const res = await send('http://127.0.0.1:' + port + '/api/runtime?scope=workspace', {
        redirect: 'error', signal: AbortSignal.timeout(3500),
      });
      await res.body?.cancel();
      if (res.status !== 401 && !(res.ok && res.headers.get('content-type')?.includes('application/json'))) {
        throw new Error();
      }
    } catch {
      const start = 'cascade dashboard --port ' + port;
      const choice = await window.showWarningMessage(
        'Start the local dashboard in the intended project with "' + start + '" and open the agent tree again.',
        'Copy command');
      if (choice === 'Copy command') await env.clipboard.writeText(start);
      return;
    }
    try {
      await commands.executeCommand('simpleBrowser.show', url);
    } catch {
      const choice = await window.showInformationMessage('Enable the built-in Simple Browser or open the local dashboard in your browser.', 'Open in browser');
      if (choice === 'Open in browser') await env.openExternal(Uri.parse(url));
    }
  }

  command('review', () => review(false));
  command('ask', () => review(true));
  command('demo', () => show(demo));
  command('dashboard', openTree);
  command('setKey', async () => {
    if (await setKey()) await window.showInformationMessage('Cascade AI saved your app key in VS Code SecretStorage.');
  });
  command('forgetKey', async () => {
    await secrets.delete(secretName);
    await window.showInformationMessage('Cascade AI removed the local key. Revoke it in Connected apps to invalidate it on the server.');
  });

  const actions = require('./package.json').contributes.commands.map(({ title, icon, command }) => {
    const item = new vscode.TreeItem(title);
    item.iconPath = new vscode.ThemeIcon(icon.slice(2, -1));
    item.command = { command, title };
    return item;
  });
  subscriptions.push(window.registerTreeDataProvider('cascadeAi.actions', {
    getTreeItem: item => item,
    getChildren: item => item ? [] : actions,
  }));
}

module.exports = { activate, register };
