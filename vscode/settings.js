'use strict';

const { CascadeError } = require('./cascade');

// Provider keys stay in VS Code's secret storage. A request carries them to Cascade,
// which uses them for that run and does not keep them. The sidebar only learns how many.
const keysName = 'cascadeAi.providerKeys.v1';
const bearer = key => ({ Authorization: 'Bearer ' + key });
const providers = [
  { type: 'anthropic', label: 'Anthropic', begins: 'sk-ant-', page: 'https://platform.claude.com/settings/keys',
    list: key => ['https://api.anthropic.com/v1/models', { 'x-api-key': key, 'anthropic-version': '2023-06-01' }] },
  { type: 'openai', label: 'OpenAI', page: 'https://platform.openai.com/api-keys',
    list: key => ['https://api.openai.com/v1/models', bearer(key)] },
  { type: 'gemini', label: 'Google Gemini', begins: 'AIza', page: 'https://aistudio.google.com/apikey',
    list: key => ['https://generativelanguage.googleapis.com/v1beta/models', { 'x-goog-api-key': key }] },
  { type: 'openrouter', label: 'OpenRouter', begins: 'sk-or-', page: 'https://openrouter.ai/settings/keys',
    list: key => ['https://openrouter.ai/api/v1/key', bearer(key)], models: key => ['https://openrouter.ai/api/v1/models/user', bearer(key)] },
  { type: 'openai-compatible', label: 'Another service', detail: 'Groq, DeepSeek, Mistral and others that work like OpenAI', address: true,
    list: (key, base) => [base + '/models', bearer(key)] },
];
/** All that Cascade can use, also on this computer. */
const providerNames = { huggingface: 'Hugging Face', chatgpt: 'ChatGPT plan', copilot: 'GitHub Copilot', anthropic: 'Anthropic', openai: 'OpenAI', gemini: 'Google Gemini',
  openrouter: 'OpenRouter', ollama: 'Ollama', azure: 'Azure OpenAI', 'openai-compatible': 'Another service' };
const kindOf = type => providers.find(p => p.type === type);

/** The address of a service, as Cascade can reach it: over the internet, and nothing hidden in it. */
function serviceAddress(value) {
  let url;
  try { url = new URL(String(value).trim()); } catch { throw new CascadeError('Enter the whole address, like https://api.groq.com/openai/v1.'); }
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) {
    throw new CascadeError('Use an address that begins with https:// and has no name, password or parameters in it.');
  }
  const host = url.hostname.toLowerCase();
  if (host === 'localhost' || !host.includes('.') || /\.(?:local|internal|lan|home)$/.test(host) || host.startsWith('[') ||
      /^(?:0|10|127|169\.254|192\.168|172\.(?:1[6-9]|2\d|3[01]))\./.test(host)) {
    throw new CascadeError('Cascade’s server has to reach this address, so one on your own computer or network does not work here.');
  }
  return url.origin + url.pathname.replace(/\/+$/, '');
}

const thinkingLevels = ['auto', 'off', 'low', 'medium', 'high'];
const tokensOf = characters => Math.ceil(characters / 3.5);

/** Whether the agents may search the web while they read a project. */
const searches = config => (config.get('webSearch') ?? true) === true;
const searchesWithProject = config => searches(config) && config.get('webSearchWithProject') === true;

/** Whether the user has set this, be it to what it is anyway. */
const isSet = (config, name) => config.inspect?.(name)?.globalValue !== undefined;

/** The settings as a request takes them. A limit that Cascade cannot keep is said, not left out: it would cost more than was allowed. */
function runOptions(config, characters = 0, project = false, carried = false, { local = false, service } = {}) {
  // On this computer the terminal program has settings of its own. Automatic, once chosen here, goes before them;
  // what was never set here leaves them as they are. The website has none, and Automatic is what it does anyway.
  const said = name => local && isSet(config, name);
  const thinking = config.get('thinking');
  const limit = config.get('spendingLimit') ?? 0;
  if (limit !== 0 && !(typeof limit === 'number' && limit >= 0.05 && limit <= 25)) {
    throw new CascadeError('Your spending limit has to be between 0.05 and 25 US dollars, or 0 for Cascade’s usual one. Change it in the Cascade AI settings.');
  }
  const day = config.get('dailyLimit') ?? 0;
  if (day !== 0 && !(typeof day === 'number' && day >= 0.05 && day <= 1000)) {
    throw new CascadeError('Your limit for a day has to be between 0.05 and 1,000 US dollars, or 0 for none. Change it in the Cascade AI settings.');
  }
  const prefer = config.get('prefer');
  const chosen = Object.entries({ plan: 'modelPlan', manage: 'modelManage', work: 'modelWork' })
    .map(([role, name]) => [role, config.get(name), name]).filter(([, id, name]) => id && (id !== 'auto' || said(name))).map(([role, id]) => [role, id]);
  const only = config.get('onlyUse');
  // Several agents read what is attached, or look through the project. The usual 200,000 tokens of a run are gone at once with that.
  const tokens = Math.min(2_000_000, Math.max(project ? 1_000_000 : 0, tokensOf(characters) * 8));
  // With the project open a search could carry the user's code, so it takes a setting of its own.
  // What is only carried along gets none at all: such a run has nothing to look up, and no word of its own to the user.
  const web = project ? searchesWithProject(config) : carried ? false : searches(config) ? undefined : false;
  return {
    ...((thinking !== 'auto' || said('thinking')) && thinkingLevels.includes(thinking) ? { thinking } : {}),
    ...(['quality', 'cost'].includes(prefer) || (prefer === 'balanced' && said('prefer')) ? { prefer } : {}),
    ...(chosen.length ? { models: Object.fromEntries(chosen) } : {}),
    ...(config.get('automaticSkills') === true ? { skills: 'auto' } : {}),
    ...(limit ? { max_cost_usd: limit } : {}),
    ...(day ? { max_cost_per_day_usd: day } : {}),
    ...(web === undefined ? {} : { web_search: web }),
    ...(service && web !== false ? { web_search_service: service } : {}),
    ...(config.get('extendedContext') === false ? {} : { extended_context: true }),
    ...(tokens > 200_000 ? { max_tokens_per_run: tokens } : {}),
    ...(project ? { workspace: true } : {}),
    // What this computer has besides is of no use on the website.
    ...(local && Array.isArray(only) && only.length ? { use: only } : {}),
  };
}

/** `searchService`: the user's own, as a request takes it (options.js). */
function runSettings({ secrets }, { window, workspace, env, Uri, ProgressLocation }, send = fetch, searchService = async () => undefined) {
  // Without keys here Cascade uses other ones, those saved for apps. So keys that are
  // here and cannot be read must never look like none: another provider would get the code.
  async function read() {
    try {
      const raw = await secrets.get(keysName);
      const list = raw === undefined ? [] : JSON.parse(raw);
      if (list.every(p => kindOf(p.type) && typeof p.apiKey === 'string' && p.apiKey && !kindOf(p.type).address === !p.baseUrl)) return list;
    } catch { /* said below, without anything of what is stored */ }
    throw new CascadeError('VS Code could not read your provider keys, so nothing was sent. Try again. If that does not help, start over with Cascade AI: Provider Keys.');
  }
  const write = list => list.length ? secrets.store(keysName, JSON.stringify(list)) : secrets.delete(keysName);

  /** What goes with a request beside its messages. Without keys here Cascade takes the ones saved for apps. */
  /** `project`: the agents read it. `carried`: a file of it goes along, and nobody reads the project. */
  /** `local`: for the program on this computer, which uses keys from here only when it has none of its own. */
  async function forRequest(characters, project, carried, local) {
    const keys = await (local ? read().catch(() => []) : read());
    const config = workspace.getConfiguration('cascadeAi');
    // Its key goes along only where something may be searched.
    const service = runOptions(config, 0, project, carried).web_search === false ? undefined : await searchService();
    return {
      ...(keys.length ? { providers: keys.map(({ type, apiKey, baseUrl }) => ({ type, apiKey, ...(baseUrl ? { baseUrl } : {}) })) } : {}),
      cascade: runOptions(config, characters, project, carried, { local, service }),
    };
  }

  // Asked of the provider itself, from this computer: a list, which costs nothing.
  async function check({ type, apiKey, baseUrl }) {
    const kind = kindOf(type);
    return window.withProgress({ location: ProgressLocation.Notification, title: 'Asking ' + kind.label + ' about the key…' }, async () => {
      try {
        const [url, headers] = kind.list(apiKey, baseUrl);
        const res = await send(url, { method: 'GET', redirect: 'error', headers, signal: AbortSignal.timeout(12000) });
        await res.body?.cancel?.();
        return res.ok ? 'fine' : [400, 401, 403].includes(res.status) ? 'refused' : 'unclear';
      } catch { return 'unclear'; }
    });
  }

  async function enter(kind, old) {
    let baseUrl = old?.baseUrl;
    if (kind.address) {
      const given = await window.showInputBox({
        title: 'Cascade AI · Address of the service', value: baseUrl, placeHolder: 'https://api.groq.com/openai/v1', ignoreFocusOut: true,
        prompt: 'The address its documentation gives for OpenAI clients. It usually ends with /v1.',
        validateInput: value => { try { serviceAddress(value); } catch (err) { return err.message; } },
      });
      if (!given) return;
      baseUrl = serviceAddress(given);
    }
    const apiKey = (await window.showInputBox({
      title: 'Cascade AI · ' + kind.label + ' key', password: true, ignoreFocusOut: true,
      placeHolder: kind.begins ? kind.begins + '…' : 'The key',
      prompt: 'It is kept in VS Code’s secret storage. It goes to cascadeai.in with each request, is used for that run and is not saved there.',
      validateInput: value => {
        if (!value.trim() || /\s/.test(value.trim())) return 'Paste the key, without spaces.';
        const other = providers.find(p => p.begins && value.trim().startsWith(p.begins));
        if (other && other !== kind && !kind.address) return 'This looks like a key of ' + other.label + '.';
      },
    }))?.trim();
    if (!apiKey) return;
    const entry = { type: kind.type, apiKey, ...(baseUrl ? { baseUrl } : {}) };
    const answer = await check(entry);
    if (answer === 'refused') {
      const choice = await window.showWarningMessage(kind.label + ' refused this key. Check that it was copied in full and is still active.', 'Save anyway');
      if (choice !== 'Save anyway') return;
    }
    await write([...(await read()).filter(p => p.type !== kind.type), entry]);
    window.setStatusBarMessage('Cascade AI · ' + kind.label + ' key saved' + (answer === 'unclear' ? ', but it could not be checked' : ''), 5000);
  }

  async function add(taken) {
    const picked = await window.showQuickPick(providers.map(kind => ({
      label: kind.label, kind, description: taken.some(p => p.type === kind.type) ? 'replaces the one you have' : '', detail: kind.detail,
    })), { title: 'Cascade AI · Whose key is it?' });
    if (!picked) return;
    const { kind } = picked;
    if (kind.page) {
      const next = await window.showQuickPick([
        { label: 'I have a key', go: true }, { label: 'Get one', description: new URL(kind.page).hostname },
      ], { title: 'Cascade AI · ' + kind.label });
      if (!next) return;
      if (!next.go) await env.openExternal(Uri.parse(kind.page));
    }
    await enter(kind);
  }

  async function edit(entry) {
    const kind = kindOf(entry.type);
    const next = await window.showQuickPick(['Check', 'Replace', 'Remove'].map(label => ({ label })), { title: 'Cascade AI · ' + kind.label });
    if (next?.label === 'Replace') return enter(kind, entry);
    if (next?.label === 'Remove') return write((await read()).filter(p => p.type !== entry.type));
    if (next?.label === 'Check') {
      const answer = await check(entry);
      await window.showInformationMessage(answer === 'fine' ? kind.label + ' accepted the key.'
        : answer === 'refused' ? kind.label + ' refused the key. Replace it, or check it on their website.'
        : kind.label + ' could not be reached. The key is still saved.');
    }
  }

  /** Add, check, replace and remove, until it is closed. */
  async function manage() {
    for (;;) {
      let keys;
      try { keys = await read(); } catch {
        const again = 'Remove them and start over';
        if (await window.showWarningMessage('VS Code could not read your provider keys.', again) !== again) return;
        await secrets.delete(keysName);
        continue;
      }
      const picked = await window.showQuickPick([
        ...keys.map(entry => ({
          label: kindOf(entry.type).label, entry,
          description: '…' + entry.apiKey.slice(-4) + (entry.baseUrl ? ' · ' + new URL(entry.baseUrl).hostname : ''),
        })),
        { label: '$(add) Add a key', add: true },
      ], {
        title: 'Cascade AI · Provider keys',
        placeHolder: keys.length ? 'Choose one to check, replace or remove it' : 'Cascade works with your own AI providers. Add the first one.',
      });
      if (!picked) return;
      if (picked.add) await add(keys); else await edit(picked.entry);
    }
  }

  /** How many, for the sidebar. Null: they cannot be read. */
  const count = () => read().then(keys => keys.length, () => null);

  return { count, forRequest, manage, read };
}

module.exports = { isSet, keysName, providerNames, providers, runOptions, runSettings, searchesWithProject, serviceAddress, tokensOf };
