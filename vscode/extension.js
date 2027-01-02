'use strict';

const { CascadeError, checkConnection, dashboardUrl, modes, tasks, validateSelection } = require('./cascade');
const { complete, patience } = require('./stream');
const { installSidebar, selectionInfo } = require('./sidebar');
const { demo, report, costText } = require('./report');

const { account, keyName: secretName, sessionName } = require('./auth');
const { chatSession } = require('./chat');
const { keysName, runSettings } = require('./settings');
const { here, localCascade, usagePage } = require('./local');
const { options, searchKeys } = require('./options');
const { places } = require('./place');
const { sitePreview } = require('./preview');
const { NetworkError, log, reachable, settingsQuery } = require('./network');
const setupGuide = 'https://cascadeai.in/docs/other-apps';

function activate(context) {
  register(context, require('vscode'));
}

function register(context, vscode, connect = fetch, local = localCascade(context, vscode)) {
  const { window, workspace, commands, env, Uri } = vscode;
  const { secrets, subscriptions } = context;
  let active = false;
  let controller;
  let closed = false;
  let last;
  let panel;
  let completed = 0;
  let login;
  let loginPending = false;
  const trouble = log(vscode, context.extension?.packageJSON?.version);
  const send = reachable(connect, trouble.failed);
  const cloud = account(context, send);
  const settings = runSettings(context, vscode, send, () => page.searchService());
  const idle = () => {
    if (loginPending || active || chat.busy) throw new CascadeError('Finish or cancel your request first.');
  };
  const place = places(context, vscode, local, { idle, keys: settings.manage, update: () => update() });
  const page = options(context, vscode, { onComputer: place.onComputer, place: place.state, local, keys: settings.read, send });
  // Who asks, and where to: an account at cascadeai.in, or this computer.
  const auth = {
    ...cloud,
    read: async () => place.onComputer() ? here : cloud.read(),
    current: async () => place.onComputer() ? here : cloud.current(),
  };
  // For whom something was confirmed, there it goes, to the end of the run. The setting can change at any
  // moment, from another window too: it says who the next one is for, and is not asked again after that.
  const bind = identity => identity.id === here.id ? { send: local.send, current: async () => here } : { send, current: cloud.current };
  const chat = chatSession({
    context, vscode, account: auth, bind, settings,
    update: () => update(), push: message => push(message),
  });
  const { update, push } = installSidebar(context, vscode, async () => {
    const identity = await auth.read();
    return {
      account: identity?.kind, place: place.state(), settings: await page.view(), keys: await settings.count(), loginPending, busy: active, running: !!controller,
      chat: identity ? chat.state(identity.id) : { turns: [], history: [], pins: [] }, completed,
      recent: last ? { title: last.title, meta: last.meta } : null,
    };
  }, action => guarded(async () => {
    if (action.type === 'cancelLogin') return login?.abort();
    if (action.type === 'stop') return chat.handle(action);
    if (action.type === 'cancel') return controller?.abort();
    if (action.type === 'guide') return env.openExternal(Uri.parse(setupGuide));
    if (action.type === 'usage') return env.openExternal(Uri.parse(usagePage));
    if (action.type === 'website') return commands.executeCommand('cascadeAi.website');
    if (action.type === 'copyText') {
      await env.clipboard.writeText(action.text);
      return;
    }
    if (active || loginPending || chat.busy) return;
    if (action.type === 'here') return place.use('computer');
    if (action.type === 'set') return page.set(action.name, action.value).finally(update);
    if (action.type === 'model') return page.pickModel(action.name).finally(update);
    if (action.type === 'run') return review(action.task, action);
    if (['send', 'attach', 'unpin', 'preview', 'new', 'open', 'delete', 'rename', 'clearHistory', 'project', 'keep', 'dismiss'].includes(action.type)) {
      return chat.handle(action);
    }
    await commands.executeCommand('cascadeAi.' + action.type);
  }));
  const website = sitePreview(context, vscode, { ask: async text => {
    await focusChat('composer');
    push({ type: 'draft', text });
  } });
  subscriptions.push(website, commands.registerCommand('cascadeAi.website', uri => guarded(() => website.show(uri))));
  subscriptions.push(secrets.onDidChange(event => {
    if ([secretName, sessionName, keysName, searchKeys].includes(event.key)) update();
  }));
  // Sidebar runs have no shell. Apply the user's choice only to new terminals
  // and read it afresh on startup, even if the sidebar is never opened.
  const terminals = context.environmentVariableCollection;
  function commandSummaries() {
    if (!terminals) return;
    const on = workspace.getConfiguration('cascadeAi').inspect('commandSummaries')?.globalValue === true;
    if (on) terminals.replace('CASCADE_COMMAND_SUMMARIES', '1');
    else terminals.delete('CASCADE_COMMAND_SUMMARIES');
  }
  if (terminals) terminals.persistent = false;
  commandSummaries();
  if (workspace.onDidChangeConfiguration) subscriptions.push(workspace.onDidChangeConfiguration(event => {
    if (event.affectsConfiguration('cascadeAi.commandSummaries')) commandSummaries();
    if (event.affectsConfiguration('cascadeAi')) update();
  }));
  if (workspace.onDidChangeWorkspaceFolders) subscriptions.push(workspace.onDidChangeWorkspaceFolders(() => update()));
  subscriptions.push({ dispose() {
    closed = true;
    controller?.abort();
    login?.abort();
    chat.dispose();
    local.dispose();
    trouble.dispose();
    panel?.dispose();
  } });

  async function guarded(action) {
    if (!workspace.isTrusted) {
      await window.showWarningMessage('Use Cascade AI in a trusted workspace.');
      return;
    }
    try {
      await action();
    } catch (err) {
      if (closed) return;
      const known = err instanceof CascadeError;
      if (!known) trouble.failed('An action', err);
      const message = known ? err.message : 'Could not complete this action. “Details” says what went wrong.';
      push({ type: 'notice', message });
      const keys = message.includes('Provider Keys');
      const network = err instanceof NetworkError;
      const choice = await window.showErrorMessage(message, ...(keys ? ['Add a key'] : network ? ['Network settings', 'Details'] : known ? ['Setup guide'] : ['Details', 'Setup guide']));
      if (choice === 'Network settings') await commands.executeCommand('workbench.action.openSettings', settingsQuery);
      if (choice === 'Details') trouble.show();
      if (choice === 'Add a key') await settings.manage();
      if (choice === 'Setup guide') await env.openExternal(Uri.parse(setupGuide));
    }
  }

  function command(name, action) {
    subscriptions.push(commands.registerCommand('cascadeAi.' + name, () => guarded(action)));
  }

  async function signIn(provider) {
    if (loginPending || chat.busy) return;
    if ((await cloud.read())?.kind === 'oauth') {
      throw new CascadeError('Sign out of the current Cascade account before switching accounts.');
    }
    if (loginPending) return;
    loginPending = true;
    login = new AbortController();
    update();
    const signal = AbortSignal.any([login.signal, AbortSignal.timeout(300000)]);
    try {
      await window.withProgress({
        location: vscode.ProgressLocation.Notification,
        title: 'Complete Cascade sign-in in your browser…', cancellable: true,
      }, async (_progress, token) => {
        const cancel = token.onCancellationRequested(() => login?.abort());
        try {
          await auth.login({ provider, signal, open: url => env.openExternal(Uri.parse(url)) });
        } finally { cancel.dispose(); }
      });
      if (!closed) {
        await place.set('cascade');
        await chat.handle({ type: 'new' });
        window.setStatusBarMessage('Signed in to Cascade AI', 4000);
      }
    } catch (err) {
      if (login.signal.aborted) return;
      if (signal.aborted) throw new CascadeError('Sign-in timed out. Try again and approve access within five minutes.');
      throw err;
    } finally {
      loginPending = false;
      login = undefined;
      update();
    }
  }

  async function focusChat(destination) {
    await commands.executeCommand('cascadeAi.actions.focus');
    push({ type: 'focus', destination });
  }

  async function setKey() {
    if ((await cloud.read())?.kind === 'oauth') throw new CascadeError('Sign out before switching to an app key.');
    const key = (await window.showInputBox({
      title: 'Cascade AI · Set API key',
      prompt: 'Paste an app key from cascadeai.in → Settings → Connected apps. VS Code stores it in SecretStorage.',
      placeHolder: 'csk_…', password: true, ignoreFocusOut: true,
      validateInput: value => /^csk_[A-Za-z0-9_-]+$/.test(value.trim()) ? undefined : 'Use a Cascade app key beginning with csk_.',
    }))?.trim();
    if (!key) return;
    await secrets.store(secretName, key);
    await place.set('cascade');
    update();
    return key;
  }

  // The sign-in to send with, and whose it is.
  async function connected() {
    const saved = await auth.current();
    if (saved) return saved;
    const action = await window.showInformationMessage(
      'Connect Cascade to review code with a provider saved in Connected apps.',
      { modal: true }, 'Sign in', 'Enter key', 'Setup guide', 'Offline demo');
    if (action === 'Sign in') {
      await signIn('cascade');
      return auth.current();
    }
    if (action === 'Enter key') return await setKey() && auth.current();
    if (action === 'Setup guide') await env.openExternal(Uri.parse(setupGuide));
    if (action === 'Offline demo') show(demo);
    return undefined;
  }

  function show(result) {
    const label = result.offline ? 'Demo' : tasks[result.task].label;
    const title = 'Cascade AI · ' + label;
    const meta = result.offline ? 'Offline demo · No charge' :
      [result.source.name, result.source.detail, costText(result.info.cost_usd)].join(' · ');
    last = { title: label, meta, result };
    update();
    if (!panel) {
      panel = window.createWebviewPanel('cascadeAi.report', title, {
        viewColumn: vscode.ViewColumn.Beside, preserveFocus: !result.offline,
      }, { enableScripts: false, enableCommandUris: false, localResourceRoots: [] });
      panel.onDidDispose(() => { panel = undefined; });
    } else {
      panel.title = title;
      panel.reveal(panel.viewColumn, !result.offline);
    }
    panel.webview.html = report(result);
  }

  async function review(task, draft) {
    if (active || loginPending || chat.busy) {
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
    const source = selectionInfo(editor);
    active = true;
    update();
    try {
      let question = draft?.question;
      if (task === 'ask' && !question) {
        question = (await window.showInputBox({
          title: 'Ask Cascade AI about this selection', placeHolder: 'Which edge cases should I test?',
          validateInput: q => q.length > 2000 ? 'Use up to 2,000 characters.' : undefined,
        }))?.trim();
        if (!question) return;
      }
      if (question) validateSelection(question);
      const chosen = await connected();
      if (!chosen) return;
      const route = modes.find(m => m.id === draft?.mode) || await window.showQuickPick(modes, { title: 'Cascade AI · Choose a route', placeHolder: 'How should Cascade handle this request?' });
      if (!route) return;
      const kept = await chat.notes.gather(chat.access.agreed(chosen.id));
      const onHere = chosen.id === here.id;
      const confirmed = await window.showWarningMessage(
        onHere ? 'Send this selection to your AI providers?' : 'Send this selection to cascadeai.in?',
        { modal: true, detail: tasks[task].label + ' · ' + route.label + '\n' + source.name + ' · ' + source.detail + ' · ' + code.length.toLocaleString() + ' characters' +
          (kept.from.length ? '\nWith your notes: ' + kept.from.join(', ') : '') +
          '\n\nThe selected text, language and ' + (question ? 'your prompt' : 'a task prompt') +
          (onHere ? ' go from Cascade on this computer to your AI providers, and can incur charges. Check for secrets before sending.'
            : ' go to Cascade and its model providers. The request can appear in your Cascade history and incur charges. Check for secrets before sending.') },
        'Send selection');
      if (confirmed !== 'Send selection' || closed || !workspace.isTrusted) return;
      // Another window can change the account while this one asks. What was agreed to was for the first.
      const saved = await auth.current();
      if (closed) return;
      if (saved?.id !== chosen.id) throw new CascadeError('The account changed. Review your selection again before sending it.');
      if (document.isClosed || document.version !== version || editor !== window.activeTextEditor ||
          editor.selections.length !== 1 || !editor.selection.isEqual(selection)) {
        throw new CascadeError('Your selection changed. Select the code and try again.');
      }
      const input = { task, code, question, language, mode: route.id, extra: await settings.forRequest(code.length, false, kept.project, onHere), notes: kept.text };
      const result = await window.withProgress({
        location: vscode.ProgressLocation.Notification, title: 'Cascade AI · ' + route.label, cancellable: true,
      }, async (progress, token) => {
        const run = controller = new AbortController();
        update();
        const waiting = patience(run);
        const agents = new Set();
        const listener = token.onCancellationRequested(() => run.abort());
        try {
          if (token.isCancellationRequested || closed) return;
          const output = await complete(input, saved.access, run.signal, bind(saved).send, ({ id }) => {
            if (!Number.isInteger(id) || agents.has(id)) return;
            agents.add(id);
            progress?.report?.({ message: agents.size === 1 ? '1 agent at work' : agents.size + ' agents at work' });
          }, waiting.heard);
          if (!run.signal.aborted) return output;
        } catch (err) {
          if (run.signal.reason === 'timeout') throw new CascadeError('Nothing arrived for five minutes. ' + (onHere ? 'Try again.' : 'Check your Cascade history before retrying to avoid duplicate costs.'));
          if (!run.signal.aborted) throw err;
        } finally {
          listener.dispose();
          waiting.done();
          controller = undefined;
        }
      });
      if (result && !closed) {
        if (draft) completed++;
        show({ ...input, ...result, source });
      }
    } finally {
      active = false;
      update();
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

  for (const task of Object.keys(tasks)) command(task, () => review(task));
  command('openChat', () => focusChat('composer'));
  command('newChat', async () => {
    await chat.handle({ type: 'new' });
    await focusChat('composer');
  });
  command('history', () => focusChat('history'));
  command('attach', async () => {
    if (!await auth.read()) {
      await focusChat('composer');
      throw new CascadeError('Sign in to Cascade before adding your selection to a chat.');
    }
    await chat.handle({ type: 'attach', kind: 'selection' });
    await focusChat('composer');
  });
  command('signIn', () => signIn('cascade'));
  command('google', () => signIn('google'));
  command('github', () => signIn('github'));
  command('signOut', async () => {
    idle();
    try { await cloud.logout(); }
    finally {
      panel?.dispose();
      last = undefined;
      await chat.handle({ type: 'new' });
      update();
    }
    window.setStatusBarMessage('Signed out of Cascade AI', 3000);
  });
  command('demo', () => show(demo));
  command('dashboard', openTree);
  command('where', () => place.choose());
  command('check', async () => {
    if (place.onComputer()) return place.check();
    const key = (await auth.current())?.access;
    if (!key) throw new CascadeError('Sign in to Cascade or use Cascade AI: Set API Key first.');
    await window.withProgress({
      location: vscode.ProgressLocation.Notification, title: 'Checking the Cascade connection…',
    }, () => checkConnection(key, send));
    await window.showInformationMessage('Cascade accepted your credentials and listed all three routes. No code was sent or model run started.');
  });
  command('connections', () => place.connections());
  command('keys', () => settings.manage());
  command('memory', () => chat.notes.manage());
  command('settings', () => commands.executeCommand('workbench.action.openSettings', '@ext:' + (context.extension?.id || 'varunsv.cascade-ai-vscode')));
  command('setKey', async () => {
    if (await setKey()) await window.showInformationMessage('Cascade AI saved your app key in VS Code SecretStorage.');
  });
  command('forgetKey', async () => {
    idle();
    await secrets.delete(secretName);
    if (!await auth.read()) await chat.handle({ type: 'new' });
    update();
    await window.showInformationMessage('Cascade AI removed the local key. Revoke it in Connected apps to invalidate it on the server.');
  });

  command('latest', () => {
    if (last) show(last.result);
    else return window.showInformationMessage('There is no recent answer in this window.');
  });
  command('copy', async () => {
    if (!last) return window.showInformationMessage('There is no answer to copy.');
    await env.clipboard.writeText(last.result.answer);
    window.setStatusBarMessage('Cascade AI · Answer copied', 2500);
  });
  command('clear', () => {
    last = undefined;
    panel?.dispose();
    update();
    window.setStatusBarMessage('Cascade AI · Last answer cleared.', 3000);
  });
}

module.exports = { activate, register };
