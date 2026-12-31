'use strict';

const host = acquireVsCodeApi();
const $ = selector => document.querySelector(selector);
const all = selector => document.querySelectorAll(selector);
const post = (type, fields) => host.postMessage({ type, ...fields });
const question = $('#question');
const mode = $('#mode');
const feed = $('#feed');
const drawer = $('#drawer');
const sources = $('#sources');
const paths = {
  done: 'm5 12 4 4L19 6',
  alert: 'M12 8v5m0 3v.1M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0',
  spark: 'm10 4 2.3 6.7L19 13l-6.7 2.3L10 22l-2.3-6.7L1 13l6.7-2.3zM19 2v6m-3-3h6',
  brand: ['M3 6Q12 13.7 21 6', 'M5.9 11.4Q12 16.9 18.1 11.4', 'M9 16.8Q12 19.9 15 16.8'],
  new: 'M12 5v14M5 12h14',
  history: 'M3 11a9 9 0 1 1 2 7M3 5v6h5m4-4v5l3 2',
  user: 'M21.5 12a9.5 9.5 0 1 1-19 0 9.5 9.5 0 1 1 19 0M6 19a6.5 5 0 0 1 12 0M15 9a3 3 0 1 1-6 0 3 3 0 1 1 6 0',
  code: 'm7 7-5 5 5 5m10-10 5 5-5 5M14 4l-4 16',
  file: 'M14 2.5H5V22h14V7.5zM14 3v5h5M9 12h6M9 16h4',
  folder: 'M3 5h6l2 2h10v12H3z',
  tree: 'M3 3h6v5H3zM15 10h6v4h-6zM15 18h6v4h-6zM6 8v12h9m-9-8h9',
  attach: 'm9.5 13.5 6-6a2.1 2.1 0 0 1 3 3l-8 8a4 4 0 0 1-5.7-5.7l9-9a5.7 5.7 0 0 1 8 8l-9 9',
  down: 'M12 4v16m-7-7 7 7 7-7',
  send: 'M12 20V4m-7 7 7-7 7 7',
  stop: 'M6 6h12v12H6z',
  close: 'M6 6l12 12M6 18 18 6',
  external: 'M13 4h7v7M20 4 10 14m0-9H4v15h15v-6',
  exit: 'M10 4H4v16h6m-1-8h12m-5-5 5 5-5 5',
  pulse: 'M2 12h5l3-8 4 16 3-8h5',
  key: 'M13 8a5 5 0 1 1-10 0 5 5 0 0 1 10 0M11.7 11.7 21 21m-4-4 3-3m-6 0 2-2',
  note: 'M5 3h14v18H5zM9 8h6M9 12h6M9 16h3',
  computer: 'M3 4h18v12H3zM8 20h8m-4-4v4',
  gear: 'M4 7h9m5 0h2M4 17h2m5 0h9M18 7a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0M11 17a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0',
  chevron: 'm6 9 6 6 6-6',
  copy: 'M8 8h12v13H8zM4 16V3h11',
  trash: 'M3 6h18M6 6l1 15h10l1-15M9 6V3h6v3m-5 4v7m4-7v7',
  edit: 'm4 15 12-12 5 5L9 20l-6 1zM13 6l5 5',
};

function icon(name) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  const attrs = { viewBox: '0 0 24 24', 'aria-hidden': 'true', fill: name === 'stop' ? 'currentColor' : 'none',
    stroke: 'currentColor', 'stroke-width': name === 'brand' ? '2.4' : '1.7', 'stroke-linecap': 'round', 'stroke-linejoin': 'round' };
  for (const [key, value] of Object.entries(attrs)) svg.setAttribute(key, value);
  if (name === 'brand') svg.classList.add('brand');
  for (const d of [paths[name]].flat()) {
    const path = document.createElementNS(ns, 'path');
    path.setAttribute('d', d);
    svg.append(path);
  }
  return svg;
}

function node(tag, text, cls) {
  const el = document.createElement(tag);
  if (text !== undefined) el.textContent = text;
  if (cls) el.className = cls;
  return el;
}

function tool(label, glyph, action) {
  const button = node('button', '', 'icon');
  button.type = 'button';
  button.title = label;
  button.setAttribute('aria-label', label);
  button.append(icon(glyph));
  button.addEventListener('click', action);
  return button;
}

function copyButton(text, label, showText = false) {
  const button = tool(label, 'copy', () => {
    post('copyText', { text });
    $('#status').textContent = 'Copied to clipboard';
    button.className = '';
    button.textContent = 'Copied';
    setTimeout(() => {
      button.replaceChildren(icon('copy'));
      if (showText) button.append('Copy');
      else button.className = 'icon';
    }, 1600);
  });
  if (showText) {
    button.className = '';
    button.append('Copy');
  }
  return button;
}

// A deliberately small Markdown subset. Model text can never become an
// element name, a URL, a command, an attribute or raw HTML.
function inline(el, line) {
  for (const part of line.split(/(`[^`\n]+`|\*\*[^*\n]+\*\*|\[[^\]\n]+\]\(https?:\/\/(?:[^\s()]|\([^\s()]*\))+\))/g)) {
    // The address of a link is there to be read. It opens nothing.
    const link = /^\[([^\]]+)\]\((https?:.+)\)$/.exec(part);
    if (link) el.append(link[1], node('span', ' (' + link[2] + ')', 'url'));
    else if (part.length > 2 && part.startsWith('`') && part.endsWith('`')) el.append(node('code', part.slice(1, -1)));
    else if (part.length > 4 && part.startsWith('**') && part.endsWith('**')) el.append(node('strong', part.slice(2, -2)));
    else el.append(part);
  }
}

// The cells of a row, without the bars at its ends. A bar in code or behind a backslash is text.
function cells(line) {
  const parts = [''];
  for (const piece of line.trim().replace(/^\|/, '').match(/`[^`]*`|\\\||[^]/g) || []) {
    if (piece === '|') parts.push('');
    else parts[parts.length - 1] += piece === '\\|' ? '|' : piece;
  }
  if (parts.length > 1 && !parts.at(-1).trim()) parts.pop();
  return parts.map(part => part.trim());
}

function table(lines, start) {
  const heads = cells(lines[start]);
  const rule = lines[start + 1] || '';
  if (!lines[start].includes('|') || !/^[\s|:-]+$/.test(rule) || !rule.includes('-') ||
      heads.length < 2 || cells(rule).length !== heads.length || heads.length > 20) return;
  const el = node('table');
  const row = (values, tag) => {
    const tr = node('tr');
    for (let n = 0; n < heads.length; n++) {
      const cell = node(tag);
      inline(cell, values[n] || '');
      tr.append(cell);
    }
    el.append(tr);
  };
  row(heads, 'th');
  let end = start + 2;
  for (; end < lines.length && lines[end].includes('|') && lines[end].trim(); end++) row(cells(lines[end]), 'td');
  const box = node('div', '', 'table');
  box.tabIndex = 0;
  box.append(el);
  return { box, end };
}

function markdown(text) {
  const result = document.createDocumentFragment();
  const lines = text.replaceAll('\r\n', '\n').split('\n');
  let list, paragraph;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const fence = /^\s*```(.*)$/.exec(line);
    const heading = /^#{1,6}\s+(.+)/.exec(line);
    const item = /^\s*([-*+]|\d+[.)])\s+(.+)/.exec(line);
    const rule = /^\s*([-*_])(?:\s*\1){2,}\s*$/.test(line);
    const grid = !fence && line.includes('|') && table(lines, i);
    if (!item) list = undefined;
    if (fence || heading || item || rule || grid || !line.trim()) paragraph = undefined;
    if (fence) {
      const start = ++i;
      while (i < lines.length && !/^\s*```\s*$/.test(lines[i])) i++;
      const code = lines.slice(start, i).join('\n');
      const box = node('section', '', 'fence');
      const bar = node('div', '', 'bar');
      bar.append(node('span', fence[1].trim().slice(0, 40) || 'Code', 'truncate'), copyButton(code, 'Copy code', true));
      const pre = node('pre', code);
      pre.tabIndex = 0;
      box.append(bar, pre);
      result.append(box);
    } else if (grid) {
      result.append(grid.box);
      i = grid.end - 1;
    } else if (rule) {
      result.append(node('hr'));
    } else if (heading) {
      const h = node('h3');
      inline(h, heading[1]);
      result.append(h);
    } else if (item) {
      const type = /^\d/.test(item[1]) ? 'ol' : 'ul';
      if (list?.localName !== type) result.append(list = node(type));
      const li = node('li');
      inline(li, item[2]);
      list.append(li);
    } else if (line.trim()) {
      if (!paragraph) result.append(paragraph = node('p'));
      else paragraph.append('\n');
      inline(paragraph, line);
    }
  }
  return result;
}

function metadata({ info, tokens }) {
  const cost = info?.cost_usd;
  const price = Number.isFinite(cost) ? cost > 0 && cost < .0001 ? '<$0.0001' : '$' + cost.toFixed(4) : '';
  return [info?.model || info?.tier, tokens && tokens.toLocaleString() + ' tokens', price].filter(Boolean).join(' · ');
}

// What a message asked for lastingly, under its reply. Older replies can have one, too, which goes when it is answered.
function renderOffer(article, turn) {
  const shown = article.querySelector('.keep');
  if ((shown?.dataset.note || '') === (turn.keep || '')) {
    for (const button of article.querySelectorAll('.keep button')) button.disabled = busy();
    return;
  }
  if (shown?.contains(document.activeElement)) question.focus({ preventScroll: true });
  shown?.remove();
  if (!turn.keep) return;
  const offer = node('div', '', 'keep');
  offer.dataset.note = turn.keep;
  offer.append(icon('note'), node('span', 'Keep this in mind? “' + turn.keep + '”'));
  for (const [label, type] of [['Keep…', 'keep'], ['No', 'dismiss']]) {
    const button = node('button', label, 'link');
    button.disabled = busy();
    button.onclick = () => post(type, { id: turn.id });
    offer.append(button);
  }
  article.append(offer);
}

function renderTurn(turn) {
  const article = node('article');
  article.append(node('div', turn.question, 'prompt'));
  if (turn.attachments?.length) article.append(node('div', turn.attachments.join(' · '), 'small attached'));
  const header = node('div', '', 'reply-head');
  const route = { cascade: 'Balanced', 'cascade-fast': 'Fast', 'cascade-quality': 'Quality' }[turn.mode];
  header.append(icon('brand'), node('strong', 'Cascade'), node('span', route, 'small'));
  const body = node('div', '', 'answer');
  article.append(header);
  if (turn.startedAt || turn.agents?.length) article.append(activityPanel(turn));
  article.append(body);
  if (turn.status === 'streaming') {
    body.classList.add('streaming');
    body.dataset.turn = turn.id;
    body.textContent = turn.answer;
    return article;
  }
  body.append(markdown(turn.answer));
  if (turn.error) article.append(node('div', turn.error, 'warning'));
  if (turn.info?.partial) article.append(node('div', 'Not all of what you sent was read: it is too long for this model. Ask about a smaller part, or choose Balanced or Quality.', 'warning'));
  const info = node('div', '', 'info');
  info.append(node('span', metadata(turn), 'small'));
  if (turn.error) {
    const edit = node('button', 'Edit & retry', 'link');
    edit.onclick = () => draft(turn.question);
    info.append(edit);
  }
  if (turn.answer) info.append(copyButton(turn.answer, 'Copy reply'));
  article.append(info);
  return article;
}

// Whether the agents can look into the project, and what the button does about it.
function renderProject() {
  const button = $('#project');
  const project = state?.chat.project || 'none';
  const fast = mode.value === 'cascade-fast';
  const on = project === 'on';
  button.hidden = project === 'none';
  button.setAttribute('aria-pressed', String(on));
  button.classList.toggle('off', fast);
  const label = on ? fast ? 'Fast answers without your project. Balanced and Quality can read it.' : 'Agents can read this project. Click to turn it off.' : 'Let agents read this project';
  button.title = label;
  button.setAttribute('aria-label', label);
  $('#reach').textContent = on && !fast ? 'Agents can read this project' : state?.place ? 'Sent to your AI providers' : 'Sent to Cascade';
}

// On this computer: what is in use there, or what is missing. OpenAI asks for the first two of a ChatGPT plan.
function renderPlace() {
  const row = $('#place');
  const { state: now, providers = [], version } = state.place || {};
  const [text, label, action] = now === 'looking' ? ['Looking for Cascade on this computer…'] :
    now === 'ready' ? providers.includes('chatgpt') ? ['Using ChatGPT plan', 'Manage usage', 'usage'] : ['On this computer', 'Models', 'where'] :
    now === 'empty' ? state.keys ? ['On this computer, with your keys in VS Code', 'Change', 'where'] : ['No AI provider is set up on this computer.', 'Set up', 'here'] :
    now === 'missing' ? ['The Cascade terminal program is not installed.', 'Set up', 'here'] :
    now === 'old' ? ['Cascade on this computer is too old.', 'Update', 'here'] :
    now ? ['Cascade on this computer does not answer.', 'Look again', 'here'] : [];
  row.hidden = !text;
  row.firstElementChild.textContent = text || '';
  const button = row.querySelector('button');
  button.hidden = !label;
  button.textContent = label || '';
  button.disabled = busy() && action !== 'usage';
  button.onclick = () => post(action);
  $('#runsOn').textContent = now ? 'On this computer' + (version ? ', with Cascade ' + version : '') + '. Your messages go to your AI providers and not to cascadeai.in.' : 'On cascadeai.in. On this computer it can use your ChatGPT plan.';
}

// The settings, as the extension describes them. One that the user is typing in is left alone.
function field(item) {
  const id = 'option-' + item.name;
  const send = value => post('set', { name: item.name, value });
  if (item.kind === 'toggle') {
    const box = node('input');
    box.type = 'checkbox';
    box.checked = item.value === true;
    box.onchange = () => send(box.checked);
    return { control: box, id };
  }
  if (item.kind === 'choice') {
    const list = node('select');
    for (const { value, label } of item.choices) list.append(new Option(label, value, false, value === item.value));
    list.onchange = () => send(list.value);
    return { control: list, id };
  }
  if (item.kind === 'amount') {
    const box = node('input');
    Object.assign(box, { type: 'number', min: '0', max: String(item.most), step: 'any', value: String(item.value ?? 0) });
    box.onchange = () => {
      const value = box.value.trim() === '' ? 0 : Number(box.value);
      const good = value === 0 || (value >= .05 && value <= item.most);
      box.setCustomValidity(good ? '' : 'From 0.05 to ' + item.most.toLocaleString() + ', or 0.');
      if (good) send(value); else box.reportValidity();
    };
    return { control: box, id, note: item.note };
  }
  if (item.kind === 'model') {
    const name = item.value && !['auto', 'inherit'].includes(item.value) ? item.value : '';
    const button = node('button', name ? name.slice(name.indexOf(':') + 1) : item.value === 'inherit' ? 'As in the terminal' : 'Automatic', 'pick truncate');
    button.type = 'button';
    button.title = name || (item.value === 'inherit' ? 'As it is set in Cascade’s own settings' : 'Cascade picks for each task');
    button.onclick = () => post('model', { name: item.name });
    return { control: button, id };
  }
  const chosen = new Set(item.value || []);
  const group = node('div', '', 'some');
  if (!item.choices.length) group.append(node('span', 'Nothing is set up on this computer yet.', 'small'));
  for (const { value, label } of item.choices) {
    const row = node('label');
    const box = node('input');
    box.type = 'checkbox';
    box.checked = chosen.has(value);
    box.onchange = () => {
      if (box.checked) chosen.add(value); else chosen.delete(value);
      send([...chosen]);
    };
    row.append(box, label);
    group.append(row);
  }
  return { group, id };
}
function renderOptions() {
  const page = $('#options');
  const shown = JSON.stringify(state.settings || []);
  if (page.dataset.shown === shown) {
    for (const el of page.querySelectorAll('input, select, button')) el.disabled = busy();
    return;
  }
  const at = page.contains(document.activeElement) ? document.activeElement.id : '';
  const typing = at && document.activeElement.type === 'number' ? document.activeElement.value : undefined;
  page.dataset.shown = shown;
  page.replaceChildren();
  for (const { group, items } of state.settings || []) {
    page.append(node('h3', group));
    for (const item of items) {
      const { control, group: many, id, note } = field(item);
      const row = node('div', '', 'option' + (many ? ' wide' : ''));
      const label = node(many ? 'div' : 'label', item.label, 'name');
      const help = node('div', item.help, 'small');
      help.id = id + '-help';
      if (many) {
        many.setAttribute('role', 'group');
        many.setAttribute('aria-label', item.label);
        many.setAttribute('aria-describedby', help.id);
        row.append(label, help, many);
      } else {
        control.id = label.htmlFor = id;
        if (item.kind === 'model') control.setAttribute('aria-label', item.label + ': ' + control.textContent);
        control.setAttribute('aria-describedby', help.id);
        const side = node('span', '', 'control');
        if (note) side.append(node('span', note, 'small'));
        side.append(control);
        row.append(label, side, help);
      }
      for (const el of row.querySelectorAll('input, select, button')) el.disabled = busy();
      page.append(row);
    }
  }
  const again = at && document.getElementById(at);
  if (again) {
    if (typing !== undefined) again.value = typing;
    again.focus({ preventScroll: true });
  }
}

let state;
let focusRequest;
let pendingMessage;
let pendingPreview = '';
let previousFocus;
const busy = () => !state || state.chat.busy || state.busy || state.loginPending;
const atBottom = () => feed.scrollHeight - feed.scrollTop - feed.clientHeight < 56;
function scrollDown() { feed.scrollTop = feed.scrollHeight; }
function resize() {
  question.style.height = 'auto';
  question.style.height = question.scrollHeight + 'px';
  $('#send').disabled = busy() || !question.value.trim();
  $('#count').textContent = question.value.length > 90000 ? (100000 - question.value.length).toLocaleString() : '';
}
function draft(text) {
  if (question.value && question.value !== text) question.value += '\n';
  if (question.value !== text) question.value = (question.value + text).slice(0, 100000);
  resize();
  question.focus();
}
function menu(open) {
  sources.hidden = !open;
  $('#attach').setAttribute('aria-expanded', String(open));
  if (open) sources.querySelector('button').focus();
}
function closePage() {
  if (drawer.hidden) return;
  stopPreview();
  drawer.hidden = true;
  for (const el of all('body > :not(#drawer)')) el.inert = false;
  $('#snapshotPage pre').textContent = '';
  previousFocus?.focus();
}
function openPage(name) {
  menu(false);
  if (drawer.hidden) previousFocus = document.activeElement;
  for (const el of all('body > :not(#drawer)')) el.inert = true;
  for (const section of all('#drawer > section')) section.hidden = section.id !== name + 'Page';
  $('#heading').textContent = { history: 'Chat history', snapshot: 'Context preview', account: 'Account and tools', settings: 'Settings', example: 'Activity preview' }[name];
  drawer.hidden = false;
  drawer.scrollTop = 0;
  if (name === 'history') {
    $('#search').value = '';
    renderHistory();
    $('#search').focus();
  } else $('#back').focus();
}

function renderHistory() {
  const filter = $('#search').value.toLocaleLowerCase().trim();
  const threads = $('#threads');
  threads.replaceChildren();
  for (const { id, title, updated } of state.chat.history) {
    if (!title.toLocaleLowerCase().includes(filter)) continue;
    const row = node('div', '', 'thread' + (id === state.chat.id ? ' current' : ''));
    const open = node('button');
    open.title = title;
    open.append(node('span', title, 'truncate'), node('span', new Date(updated).toLocaleString(undefined, {
      month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit',
    }), 'small'));
    open.onclick = () => {
      closePage();
      post('open', { id });
      question.focus();
    };
    row.append(open, tool('Rename chat', 'edit', () => post('rename', { id })),
      tool('Delete chat', 'trash', () => post('delete', { id })));
    for (const button of row.children) button.disabled = busy();
    threads.append(row);
  }
  if (!threads.childElementCount) threads.append(node('p', filter ? 'No matching chats.' : 'Your first conversation will appear here.'));
  $('[data-action="clearHistory"]').hidden = !state.chat.history.length;
}

function renderPins() {
  const pins = $('#pins');
  pins.replaceChildren();
  for (const { name, size, id } of state.chat.pins) {
    const chip = node('div', '', 'pin');
    const preview = node('button');
    preview.type = 'button';
    preview.title = name + ' · ' + size.toLocaleString() + ' characters · Preview';
    preview.append(icon('file'), node('span', name, 'truncate'));
    preview.onclick = () => post('preview', { id });
    chip.append(preview, tool('Remove ' + name, 'close', () => post('unpin', { id })));
    for (const button of chip.children) button.disabled = busy();
    pins.append(chip);
  }
}
function focus() {
  if (!state || !focusRequest) return;
  if (focusRequest === 'history' && state.account) openPage('history');
  else {
    closePage();
    (state.account ? question : $('[data-action="signIn"]')).focus();
  }
  focusRequest = undefined;
}

function updateReply(turn) {
  const body = $('#turns .streaming');
  if (!body || body.dataset.turn !== turn.id) return;
  if (body.textContent !== turn.answer) body.textContent = turn.answer;
  body.closest('article').querySelector('.activity')?.update(turn);
}

let elapsedTimer;
function render(next) {
  const prior = state;
  const changed = prior?.chat.id !== next.chat.id || next.account !== prior?.account;
  const { chat, account, loginPending } = state = next;
  const last = chat.turns.at(-1);
  const newTurn = last && last.id !== prior?.chat.turns.at(-1)?.id;
  const scroll = changed || newTurn || atBottom();
  if (changed) {
    closePage();
    menu(false);
    question.value = '';
    // A new chat can begin with a mode of the user's choice. One that has begun goes on as it was.
    const first = next.settings?.flatMap(({ items }) => items).find(({ name }) => name === 'startMode')?.value;
    if (!last && [...mode.options].some(option => option.value === first)) mode.value = first;
    $('#threads').replaceChildren();
    $('#notice').hidden = true;
  }
  if (pendingMessage && newTurn && last.question === pendingMessage.trim() && question.value === pendingMessage) {
    question.value = '';
  }
  if (!chat.busy || newTurn) pendingMessage = undefined;
  $('#loading').hidden = true;
  $('#welcome').hidden = !!account && !loginPending;
  $('#pending').hidden = !loginPending;
  $('#login').hidden = loginPending;
  $('#chat').hidden = !account || loginPending;
  $('#history').hidden = $('#new').hidden = !account;
  $('#title').textContent = $('#title').title = account && last ? chat.title : 'Cascade AI';
  $('#identity').textContent = account === 'computer' ? 'Cascade on this computer' : account === 'key' ? 'Connected with an app key' : account ? 'Signed in to Cascade' : 'Signed out';
  $('#disconnect').lastChild.textContent = account === 'key' ? 'Remove app key' : 'Sign out';
  $('#disconnect').hidden = $('#keeps').hidden = account === 'computer';
  $('#keyCount').textContent = account === 'computer' ? 'Used on this computer only when nothing else is set up there.' : state.keys === null ? 'VS Code could not read your keys. Nothing is sent until that works again.' : state.keys ? (state.keys === 1 ? 'One provider key is' : state.keys + ' provider keys are') + ' kept in VS Code and used for your requests.'
    : 'None here yet. Cascade then uses the keys you saved for apps on the website, if any.';
  renderOptions();
  $('#report').hidden = !state.recent;
  $('#connected').hidden = !account;
  $('#cancel').hidden = !state.running;
  for (const button of all('[data-action], [data-start], #attach')) {
    button.disabled = busy() && !['stop', 'cancelLogin', 'cancel', 'guide', 'website'].includes(button.dataset.action);
  }
  $('#send').hidden = chat.running;
  $('#stop').hidden = !chat.running;
  if (chat.running && !elapsedTimer) {
    elapsedTimer = setInterval(() => $('#turns .activity[data-status="ACTIVE"]')?.tick(), 1000);
  } else if (!chat.running && elapsedTimer) {
    clearInterval(elapsedTimer);
    elapsedTimer = undefined;
  }
  $('#starters').hidden = !!last;
  $('#status').textContent = chat.running ? 'Responding' : last?.status === 'complete' ? 'Response complete' : last?.error || '';
  if (!account) {
    $('#turns').replaceChildren();
    $('#pins').replaceChildren();
  } else {
    if (changed || newTurn || prior?.chat.turns.at(-1)?.status !== last?.status) {
      const container = $('#turns');
      // Keep previous disclosures and selections intact across follow-ups.
      if (!changed && newTurn && chat.turns.length === container.children.length + 1) {
        container.append(renderTurn(last));
      } else if (!changed && !newTurn && last && chat.turns.length === container.children.length) {
        const previous = container.lastElementChild;
        const replacement = renderTurn(last);
        const keepFocus = previous.contains(document.activeElement);
        const activity = replacement.querySelector('.activity');
        if (activity && last.status !== 'complete') activity.open = !!previous.querySelector('.activity')?.open;
        previous.replaceWith(replacement);
        if (keepFocus) (activity?.querySelector('summary') || question).focus({ preventScroll: true });
      } else container.replaceChildren(...chat.turns.map(renderTurn));
    } else if (chat.running) {
      updateReply(last);
    }
    [...$('#turns').children].forEach((article, n) => chat.turns[n] && renderOffer(article, chat.turns[n]));
    renderPins();
    renderProject();
    renderPlace();
    if (!drawer.hidden && !$('#historyPage').hidden) renderHistory();
    resize();
    if (scroll) scrollDown();
    $('#bottom').hidden = atBottom() || !last;
    if (changed && !loginPending) question.focus();
  }
  // Sign-in can publish an account and then create a new chat before the composer is visible.
  if (account && !loginPending && pendingPreview) {
    draft(pendingPreview);
    pendingPreview = '';
  }
  focus();
}

window.addEventListener('message', ({ data }) => {
  if (data?.type === 'partial') {
    const turn = state?.chat.turns.at(-1);
    if (turn?.id === data.id && turn.status === 'streaming') {
      const scroll = atBottom();
      turn.answer = data.answer;
      if (data.agents) turn.agents = data.agents;
      if (data.looked) turn.looked = data.looked;
      updateReply(turn);
      if (scroll) scrollDown();
    }
  } else if (data?.type === 'draft') {
    closePage();
    const text = String(data.text);
    if (state?.account && !state.loginPending) draft(text);
    else pendingPreview = (pendingPreview ? pendingPreview + '\n' + text : text).slice(0, 100000);
  } else if (data?.type === 'focus') {
    focusRequest = data.destination;
    focus();
  } else if (data?.type === 'notice') {
    closePage();
    $('#notice span').textContent = data.message;
    $('#notice').hidden = false;
  } else if (data?.type === 'snapshot' && state?.account) {
    $('#snapshotPage h3').textContent = data.name;
    $('#snapshotPage pre').textContent = data.text;
    openPage('snapshot');
  } else if (data?.chat) render(data);
});

for (const el of all('[data-icon]')) {
  el.prepend(icon(el.dataset.icon));
  if (el.hasAttribute('aria-label')) el.title = el.getAttribute('aria-label');
}
for (const button of all('[data-action]')) {
  button.onclick = () => {
    const action = button.dataset.action;
    if (!['clearHistory', 'check', 'clear', 'copy'].includes(action)) closePage();
    $('#notice').hidden = true;
    if (action === 'stop') question.focus();
    post(action);
  };
}
for (const button of all('[data-page]')) button.onclick = () => openPage(button.dataset.page);
for (const button of all('[data-kind], [data-start]')) {
  button.onclick = () => {
    menu(false);
    const kind = button.dataset.start || button.dataset.kind;
    if (button.dataset.start && !question.value.trim()) draft({
      selection: 'Explain this selection step by step and walk through one example.',
      file: 'Review this file for bugs. Show a failing input, a minimal fix and a regression test.',
      outline: 'Based on these paths, where should I start reading this project? Identify likely entry points and tests.',
    }[kind]);
    question.focus();
    post('attach', { kind });
  };
}
$('#search').oninput = renderHistory;
$('#back').onclick = closePage;
$('#previewActivity').onclick = previewActivity;
$('#dismiss').onclick = () => { $('#notice').hidden = true; };
$('#attach').onclick = () => menu(sources.hidden);
$('#bottom').onclick = scrollDown;
feed.onscroll = () => { $('#bottom').hidden = atBottom() || !state?.chat.turns.length; };
document.addEventListener('pointerdown', ({ target }) => {
  if (!target.closest('#attach, #sources')) menu(false);
});
document.addEventListener('keydown', event => {
  if (event.key === 'Escape') {
    if (!sources.hidden) { menu(false); $('#attach').focus(); }
    else closePage();
  }
});
sources.onfocusout = event => {
  if (event.relatedTarget && !sources.contains(event.relatedTarget) && event.relatedTarget !== $('#attach')) menu(false);
};
question.oninput = resize;
question.onkeydown = event => {
  if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
    event.preventDefault();
    if (!event.repeat) $('#composer').requestSubmit();
  }
};
$('#composer').onsubmit = event => {
  event.preventDefault();
  if (busy() || pendingMessage || !question.value.trim()) return;
  $('#notice').hidden = true;
  menu(false);
  pendingMessage = question.value;
  post('send', { question: pendingMessage, mode: mode.value });
  question.focus();
};
const savedMode = host.getState()?.mode;
if ([...mode.options].some(option => option.value === savedMode)) mode.value = savedMode;
mode.onchange = () => {
  host.setState({ mode: mode.value });
  renderProject();
};
window.addEventListener('resize', resize);
post('ready');
