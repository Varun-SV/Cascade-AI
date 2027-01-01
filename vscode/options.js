'use strict';

const { CascadeError, modes } = require('./cascade');
const { isSet, providerNames, providers } = require('./settings');

// The settings page of the sidebar. It shows and changes VS Code's own settings, the user's and not a
// project's, so that both places always agree. What is said here of each is all the page knows.

const searchKeys = 'cascadeAi.searchKeys.v1';
const services = {
  usual: { label: 'The usual one', detail: 'No key needed' },
  tavily: { label: 'Tavily', page: 'https://app.tavily.com' },
  brave: { label: 'Brave Search', page: 'https://api-dashboard.search.brave.com' },
  searxng: { label: 'SearXNG', detail: 'A server of your own' },
};
const amount = (most, note) => ({ kind: 'amount', most, note });
const choice = (...choices) => ({ kind: 'choice', choices: choices.map(([value, label]) => ({ value, label })) });
const toggle = { kind: 'toggle' };
// `there`: the terminal program has a setting of its own for it, which holds until something is chosen here.
const model = { kind: 'model', there: true };
const asThere = { value: 'inherit', label: 'As in the terminal' };

const table = [
  { group: 'Answers', items: [
    { name: 'startMode', label: 'A new chat starts with', help: 'Fast uses one model. Quality can spend more for a more thorough result.',
      ...choice(['last', 'As last time'], ...modes.map(m => [m.id, m.label])) },
    { name: 'thinking', there: true, label: 'Thinking', help: 'How much the models think before they answer. More takes longer and costs more.',
      ...choice(['auto', 'Automatic'], ['off', 'Off'], ['low', 'A little'], ['medium', 'More'], ['high', 'The most']) },
    { name: 'automaticSkills', label: 'Automatic skills', help: 'Where one fits, an agent works by a skill, such as reviewing code. One small extra call decides it.', ...toggle },
    { name: 'memory', label: 'Send my notes along', help: 'What you keep under Memory, and CASCADE.md once Cascade may read the project.', ...toggle },
    { name: 'extendedContext', label: 'Shorten what is too long', help: 'Without this, a message that is too long for the model fails.', ...toggle },
  ] },
  { group: 'Models', items: [
    { name: 'prefer', there: true, label: 'Automatic picks for', help: 'What counts most when Cascade picks a model. For Balanced.',
      ...choice(['balanced', 'Quality and cost'], ['quality', 'Quality'], ['cost', 'Low cost']) },
    { name: 'modelPlan', label: 'Planning', help: 'Plans a big task and checks the result.', ...model },
    { name: 'modelManage', label: 'Managing', help: 'Leads a part of the work. Fast uses this one, too.', ...model },
    { name: 'modelWork', label: 'Working', help: 'Does the work: reads, writes and answers.', ...model },
    { name: 'onlyUse', label: 'On this computer, use only', help: 'Nothing chosen: all that is set up. With ChatGPT plan alone, no key of yours is ever used.', kind: 'some', local: true },
  ] },
  { group: 'Costs', items: [
    { name: 'spendingLimit', label: 'Most a message may cost', help: 'It then stops with what it has. 0: Cascade’s usual limit.', ...amount(25, 'US$') },
    { name: 'dailyLimit', label: 'Most a day may cost', help: 'All runs of today together, also those outside VS Code. 0: no limit.', ...amount(1000, 'US$') },
  ] },
  { group: 'Web', items: [
    { name: 'webSearch', label: 'Search the web', help: 'While the agents can read your project the web is off, unless you allow it below.', ...toggle },
    { name: 'webSearchWithProject', label: 'Also with my project open', help: 'A search can then contain words from your code.', ...toggle },
    { name: 'searchService', label: 'Search with', help: 'A service of your own can find more. Its key stays in VS Code and goes along with a message that may search.',
      ...choice(...Object.entries(services).map(([value, { label }]) => [value, label])) },
  ] },
  { group: 'Advanced', items: [
    { name: 'commandSummaries', label: 'Explain risky commands', help: 'In new VS Code terminals, Cascade CLI can send shell and Git commands that need approval to your configured model for a short explanation. This may cost extra. CLI settings take priority. Sidebar chat stays read-only.', ...toggle },
  ] },
];
const items = new Map(table.flatMap(({ items: all }) => all.map(item => [item.name, item])));

/** Whether this value can be set there. The page sends it, and nothing it sends is taken on trust. */
function fits(name, value) {
  const item = items.get(name);
  switch (item?.kind) {
    case 'toggle': return typeof value === 'boolean';
    case 'choice': return item.choices.some(c => c.value === value) || (item.there === true && value === asThere.value);
    case 'amount': return value === 0 || (typeof value === 'number' && value >= 0.05 && value <= item.most);
    case 'some': return Array.isArray(value) && value.length <= 20 && value.every(one => Object.hasOwn(providerNames, one));
    default: return false; // a model is picked from a list of its own
  }
}

const isModel = name => /^[a-z][a-z-]{1,40}:\S{1,200}$/.test(name);
const notForChat = /embed|whisper|transcri|(?:^|[-_/])(?:tts|stt)(?:[-_/]|$)|speech|dall-?e|imagen|(?:^|[-_/])image|veo|sora|moderation|rerank|realtime|audio|(?:^|[-_/])(?:davinci|babbage)/i;

function options({ secrets }, vscode, { onComputer, place, local, keys, send }) {
  const { window, workspace, env, Uri, ConfigurationTarget, ProgressLocation } = vscode;
  const config = () => workspace.getConfiguration('cascadeAi');

  /** For the page. */
  async function view() {
    const now = config(), here = onComputer();
    // What the program has, and the keys kept in VS Code, which it is given where it has none.
    const there = here ? [...place()?.providers || [], ...(await keys().catch(() => [])).map(k => k.type)] : [];
    return table.map(({ group, items: all }) => ({ group, items: all.filter(item => !item.local || here).map(item => ({
      ...item, value: here && item.there && !isSet(now, item.name) ? asThere.value : now.get(item.name),
      ...(here && item.there && item.choices ? { choices: [asThere, ...item.choices] } : {}),
      ...(item.kind === 'some' ? { choices: [...new Set([...there, ...now.get(item.name) || []])].filter(p => Object.hasOwn(providerNames, p)).map(value => ({ value, label: providerNames[value] })) } : {}),
    })) }));
  }

  const store = (name, value) => config().update(name, value === asThere.value ? undefined : value, ConfigurationTarget.Global);

  async function set(name, value) {
    if (!fits(name, value)) throw new CascadeError('This setting does not take that value.');
    if (name === 'searchService' && value !== 'usual' && !await searchAccess(value)) return;
    await store(name, value);
  }

  async function kept() {
    try { return JSON.parse(await secrets.get(searchKeys) || '{}'); } catch { return {}; }
  }

  /** Asks for the key or the address of a search service. False: it was left. */
  async function searchAccess(service) {
    const { label, page } = services[service];
    if (service === 'searxng') {
      const url = (await window.showInputBox({ title: 'Cascade AI · Address of your SearXNG', value: config().get('searxngUrl') || '', placeHolder: 'https://search.example.org', ignoreFocusOut: true,
        prompt: onComputer() ? 'As this computer reaches it.' : 'Cascade’s server has to reach it over the internet.',
        validateInput: text => { try { return /^https?:$/.test(new URL(text.trim()).protocol) ? undefined : 'Use an address with http:// or https://.'; } catch { return 'Enter the whole address, like https://search.example.org.'; } } }))?.trim();
      if (!url) return false;
      await store('searxngUrl', url);
      return true;
    }
    const all = await kept();
    if (all[service]) {
      const next = await window.showQuickPick([{ label: 'Use the key I have', description: '…' + all[service].slice(-4), old: true }, { label: 'Enter another key' }], { title: 'Cascade AI · ' + label });
      if (!next) return false;
      if (next.old) return true;
    } else {
      const next = await window.showQuickPick([{ label: 'I have a key', go: true }, { label: 'Get one', description: new URL(page).hostname }], { title: 'Cascade AI · ' + label });
      if (!next) return false;
      if (!next.go) await env.openExternal(Uri.parse(page));
    }
    const key = (await window.showInputBox({ title: 'Cascade AI · ' + label + ' key', password: true, ignoreFocusOut: true,
      prompt: 'It is kept in VS Code’s secret storage and goes along with a message that may search the web.',
      validateInput: text => !text.trim() || /\s/.test(text.trim()) ? 'Paste the key, without spaces.' : undefined }))?.trim();
    if (!key) return false;
    await secrets.store(searchKeys, JSON.stringify({ ...all, [service]: key }));
    return true;
  }

  /** The search service as a request takes it. Undefined: the usual one. A chosen one that has no key is said, not left out. */
  async function searchService() {
    const service = config().get('searchService') ?? 'usual';
    if (service === 'usual' || !services[service]) return undefined;
    const value = service === 'searxng' ? config().get('searxngUrl') : (await kept())[service];
    if (!value) throw new CascadeError('Your settings say to search with ' + services[service].label + ', but its ' + (service === 'searxng' ? 'address' : 'key') + ' is missing. Choose it again in the settings.');
    return { [service === 'searxng' ? 'searxng_url' : service + '_key']: value };
  }

  /** The models that can be chosen: what the program here has, or what the providers of the keys in VS Code list. */
  async function models() {
    if (onComputer()) {
      const own = await local.models();
      // The program is given the keys kept here only where nothing is set up there: the same goes for the list.
      if (own.length || place()?.providers?.length) return own;
    }
    const lists = await Promise.all((await keys()).map(async ({ type, apiKey, baseUrl }) => {
      const kind = providers.find(p => p.type === type);
      try {
        const [url, headers] = (kind.models || kind.list)(apiKey, baseUrl);
        const res = await send(url, { method: 'GET', redirect: 'error', headers, signal: AbortSignal.timeout(12000) });
        if (!res.ok) return [];
        const body = await res.json();
        return (body.data || body.models || []).filter(m => !m.supportedGenerationMethods || m.supportedGenerationMethods.includes('generateContent'))
          .map(m => ({ id: type + ':' + String(m.id || m.name).replace(/^models\//, ''), name: m.display_name || m.displayName || m.name || m.id }));
      } catch { return []; }
    }));
    return lists.flat();
  }

  async function pickModel(name) {
    const item = items.get(name);
    if (item?.kind !== 'model') return;
    const here = onComputer(), unset = here && !isSet(config(), name);
    const now = unset ? asThere.value : config().get(name) || 'auto';
    const named = !['auto', asThere.value].includes(now);
    const found = (await window.withProgress({ location: ProgressLocation.Notification, title: 'Looking for your models…' }, models))
      .filter(m => isModel(m.id) && !notForChat.test(m.id)).sort((a, b) => a.id.localeCompare(b.id));
    const row = ({ id, name: label }) => ({ label: id.slice(id.indexOf(':') + 1), description: providerNames[id.slice(0, id.indexOf(':'))] || '', detail: label && !id.endsWith(label) && !label.startsWith('models/') ? String(label).slice(0, 120) : undefined, id });
    const picked = await window.showQuickPick([
      ...(here ? [{ label: asThere.label, description: unset ? 'in use' : '', detail: 'The model that is set in Cascade’s own settings, if there is one.', id: asThere.value }] : []),
      { label: 'Automatic', description: now === 'auto' ? 'in use' : '', detail: 'Cascade picks for each task, by benchmarks and price.', id: 'auto' },
      ...(named && !found.some(m => m.id === now) ? [{ ...row({ id: now }), detail: 'In use, and not in the list right now' }] : []),
      ...found.map(m => ({ ...row(m), ...(m.id === now ? { detail: 'In use' } : {}) })),
      { label: '$(edit) Type a name…', type: true },
    ], { title: 'Cascade AI · ' + item.label, matchOnDescription: true, matchOnDetail: true, placeHolder: found.length ? found.length + ' models. Type to search.' : 'No list could be had. You can type a name.' });
    if (!picked) return;
    const id = picked.type ? (await window.showInputBox({ title: 'Cascade AI · ' + item.label, value: named ? now : '', placeHolder: 'anthropic:claude-sonnet-5-6', ignoreFocusOut: true,
      prompt: 'The provider, a colon, and the name the provider gives the model.',
      validateInput: text => isModel(text.trim()) ? undefined : 'Like openai:gpt-5.4 or openrouter:maker/model.' }))?.trim() : picked.id;
    if (id) await store(name, id);
  }

  return { view, set, pickModel, searchService };
}

module.exports = { fits, options, searchKeys };
