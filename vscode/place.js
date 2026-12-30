'use strict';

const { CascadeError } = require('./cascade');
const { packageName } = require('./local');

const install = 'npm install -g ' + packageName;
const nodePage = 'https://nodejs.org/en/download';
const names = { chatgpt: 'ChatGPT plan', copilot: 'GitHub Copilot', anthropic: 'Anthropic', openai: 'OpenAI', gemini: 'Google Gemini',
  openrouter: 'OpenRouter', ollama: 'Ollama', azure: 'Azure OpenAI', 'openai-compatible': 'another service' };
const namesOf = providers => providers.map(p => names[p] || p).join(', ');

/** Where Cascade runs: on cascadeai.in, or on this computer. Kept in the user's own settings, and not for a project to choose. */
function places(context, vscode, local, { idle, keys, update }) {
  const { window, workspace, commands, env, Uri, ProgressLocation } = vscode;
  const config = () => workspace.getConfiguration?.('cascadeAi');
  const onComputer = () => config()?.get('runOn') === 'computer';
  let known, asking;
  const terminals = new Set();

  /** Looks again what is set up here. The sidebar shows it once it is known. */
  function look() {
    known = undefined;
    const mine = asking = local.status().catch(() => ({ state: 'broken' })).then(found => {
      if (asking === mine) { known = found; asking = undefined; update(); }
      return found;
    });
    return mine;
  }
  /** For the sidebar. Undefined on cascadeai.in. */
  function state() {
    if (!onComputer()) return undefined;
    if (!known && !asking) void look();
    return known || { state: 'looking' };
  }

  async function set(to) {
    if ((onComputer() ? 'computer' : 'cascade') === to) return;
    await config().update('runOn', to, vscode.ConfigurationTarget.Global);
    known = undefined;
    update();
  }

  /** One that stays until it is done, and then what is set up is looked at again. */
  function terminal(options, text) {
    const opened = window.createTerminal({ name: 'Cascade', cwd: local.folder(), env: { PATH: local.searchPath() }, ...options });
    terminals.add(opened);
    opened.show();
    if (text) opened.sendText(text);
  }
  const over = opened => {
    if (terminals.has(opened) && onComputer()) void look();
  };
  context.subscriptions.push(...[
    window.onDidCloseTerminal?.(opened => { over(opened); terminals.delete(opened); }),
    window.onDidEndTerminalShellExecution?.(event => over(event.terminal)),
    workspace.onDidChangeConfiguration?.(event => {
      if (event.affectsConfiguration('cascadeAi.runOn') || event.affectsConfiguration('cascadeAi.program')) { known = undefined; update(); }
    }),
  ].filter(Boolean));

  async function getProgram({ state: now, message }) {
    if (now === 'broken') throw new CascadeError(message || 'Cascade on this computer did not start. Try "cascade doctor" in a terminal.');
    const label = now === 'old' ? 'Update' : 'Install';
    const choice = await window.showInformationMessage(now === 'old' ? 'Cascade on this computer has to be updated first.' : 'This needs the Cascade terminal program.', {
      modal: true, detail: (message ? message + '\n\n' : '') + label + ' runs this in a terminal:\n' + install + '\n\nIt needs Node.js 22.22.2 or newer, which brings npm. If you have the program already, set its path in the Cascade AI settings.',
    }, label, 'Get Node.js');
    if (choice === label) terminal({}, install);
    if (choice === 'Get Node.js') await env.openExternal(Uri.parse(nodePage));
  }

  async function setUp({ providers = [] }) {
    const mark = kind => providers.includes(kind) ? 'in use' : '';
    const picked = await window.showQuickPick([
      { label: 'ChatGPT plan', description: mark('chatgpt'), detail: 'Sign in with ChatGPT in your browser. Eligible use counts against your plan, not as API costs.', run: ['chatgpt', 'signin'] },
      { label: 'GitHub Copilot', description: mark('copilot'), detail: 'Sign in with GitHub. Use counts against your Copilot plan.', run: ['copilot', 'signin'] },
      { label: 'OpenRouter', description: mark('openrouter'), detail: 'Sign in with your browser, no key to copy.', run: ['openrouter', 'signin'] },
      { label: 'A provider key', detail: 'Kept in VS Code, and used when nothing else is set up on this computer.', keys: true },
      { label: 'Look again', detail: providers.length ? 'Set up now: ' + namesOf(providers) : 'Nothing is set up yet.' },
    ], { title: 'Cascade AI · Which models should it use on this computer?' });
    if (!picked) return;
    if (picked.keys) return keys();
    if (!picked.run) return void look();
    const found = local.program();
    if (!found) return;
    // The program itself, without a shell in between: its sign-in says what it does with the account.
    terminal({ shellPath: found.command, shellArgs: [...found.args, ...picked.run] });
  }

  async function use(to) {
    idle();
    await set(to);
    if (to !== 'computer') return;
    const found = await window.withProgress({ location: ProgressLocation.Notification, title: 'Looking for Cascade on this computer…' }, look);
    if (['missing', 'old', 'broken'].includes(found.state)) return getProgram(found);
    if (found.state === 'empty') return setUp(found);
  }

  async function choose() {
    idle();
    const now = onComputer();
    const picked = await window.showQuickPick([
      { label: 'cascadeai.in', description: now ? '' : 'in use', detail: 'Nothing to install. You sign in, and it works with your provider keys.', to: 'cascade' },
      { label: 'This computer', description: now ? 'in use' : '', detail: 'The Cascade terminal program, with your ChatGPT plan, GitHub Copilot or keys. Your messages go to your AI providers and not to cascadeai.in.', to: 'computer' },
      ...(now ? [{ label: '$(gear) Models on this computer…', models: true }] : []),
    ], { title: 'Cascade AI · Where should it run?' });
    if (!picked) return;
    if (!picked.models) return use(picked.to);
    const found = await look();
    return ['ready', 'empty'].includes(found.state) ? setUp(found) : getProgram(found);
  }

  async function check() {
    const found = await look();
    if (!['ready', 'empty'].includes(found.state)) return getProgram(found);
    await window.showInformationMessage('Cascade ' + found.version + ' answers on this computer. ' +
      (found.providers.length ? 'Set up: ' + namesOf(found.providers) + '.' : 'No AI provider is set up there yet.') + ' No model was called.');
  }

  return { onComputer, state, set, use, choose, check };
}

module.exports = { places };
