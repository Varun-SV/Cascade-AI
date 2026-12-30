'use strict';

const { randomUUID } = require('node:crypto');
const { CascadeError, maxQuestion, validateSelection } = require('./cascade');
const { chooseContext, addParts } = require('./context');
const { patience, streamChat } = require('./stream');
const { recordActivity, finishActivity } = require('./activity');
const { projectAccess, projectSession } = require('./access');
const { memory } = require('./memory');
const { here } = require('./local');
const { NetworkError } = require('./network');

const storageKey = 'cascadeAi.chatHistory.v2';
const empty = () => ({ id: randomUUID(), title: 'New chat', turns: [] });
const historyFirst = 'Check your Cascade history before retrying.';
const titleOf = text => text.trim().replace(/\s+/g, ' ').slice(0, 72);

// Only prompts, answers, context labels and run facts are persisted. Pinned
// file content lives in the extension host while this thread is open.
// `bind` gives the way to an account, and its sign-in as it is later on: for the whole of a turn.
function chatSession({ context, vscode, account, send, bind = () => ({ send, current: account.current }), update, push, settings }) {
  const { window, workspace } = vscode;
  const storage = context.workspaceState;
  const access = projectAccess(context, vscode);
  const notes = memory(context, vscode);
  const saved = storage?.get(storageKey);
  let threads = saved?.threads || [];
  let current = threads.find(t => t.id === saved?.selected) || empty();
  let pins = [];
  let controller, busy = false, closed = false;
  let streamTimer;
  const refresh = () => { if (!closed) update(); };

  /** `owner`: the account that is signed in. */
  function state(owner) {
    return {
      project: access.state(owner),
      id: current.id, title: current.title, turns: current.turns, busy, running: !!controller,
      history: threads.map(({ id, title, updated }) => ({ id, title, updated })),
      pins: pins.map(({ id, name, text }) => ({ id, name, size: text.length })),
    };
  }

  async function persist() {
    // Keep the most recent chats within a predictable workspace-storage budget.
    let space = 2_000_000;
    threads = threads.slice(0, 30).filter(t => {
      let size = JSON.stringify(t).length;
      if (size > space && t === current) {
        while (size > space && t.turns.length > 1) {
          size -= JSON.stringify(t.turns.shift()).length + 1;
        }
      }
      space -= size;
      return space >= 0;
    });
    await storage?.update(storageKey, { selected: current.id, threads });
  }

  function select(thread) {
    current = thread || empty();
    pins = [];
  }

  async function confirm(message, label, detail) {
    return await window.showWarningMessage(message, { modal: true, detail }, label) === label;
  }

  async function run({ question, mode }) {
    const text = question.trim();
    if (!text) throw new CascadeError('Type a message first.');
    const command = /^\/remember(?:\s+([^]*))?$/i.exec(text);
    if (command) return void await (command[1]?.trim() ? notes.keep(command[1]) : notes.manage());
    if (text.length > maxQuestion) throw new CascadeError('Keep your message under 100,000 characters, and attach the rest.');
    validateSelection(text);
    const saved = await account.current();
    if (!saved) throw new CascadeError('Sign in to Cascade or add an app key before sending.');
    // A quick answer uses no tools, so it cannot look into the project.
    let project = false;
    if (mode !== 'cascade-fast') {
      const now = access.state(saved.id);
      project = now === 'ask' ? await access.ask(saved.id) : now === 'on';
      if (project === undefined) return;
    }
    const local = saved.id === here.id;
    const changed = current.owner && current.owner !== saved.id;
    // CASCADE.md is a file of the project: it goes along only where the project may be read, in Fast as well.
    const kept = await notes.gather(access.agreed(saved.id));
    if (pins.length || changed) {
      const detail = [
        !changed ? '' : local ? 'This chat was with cascadeai.in. Continuing sends its recent messages to the AI providers set up on this computer.'
          : 'This chat used a different sign-in. Continuing shares recent messages with the current account.',
        ...pins.map(p => `${p.name} · ${p.text.length.toLocaleString()} characters`),
        pins.reduce((n, p) => n + p.text.length, 0) > 100000 ? 'That is a lot of text. Every agent that reads it costs money, so this can take longer and cost more.' : '',
        kept.from.length ? 'With your notes: ' + kept.from.join(', ') : '',
        (local ? 'Your AI providers' : 'Cascade and your providers') + ' receive these snapshots, your message and recent conversation. Check for secrets. Provider charges may apply.',
      ].filter(Boolean).join('\n');
      if (!await confirm(local ? 'Send this context to your AI providers?' : 'Send this context to Cascade?', 'Send message', detail)) return;
    }
    if (closed || !workspace.isTrusted) return;
    // The question can stay open for longer than an access token lasts, and another window can change the account meanwhile.
    const signedIn = await account.current();
    if (closed) return;
    if (signedIn?.id !== saved.id) throw new CascadeError('The account changed. Review the chat before sending again.');
    const way = bind(signedIn);
    // Another folder may have been opened while a question was. From here on it is these that were agreed to.
    const folders = access.agreed(saved.id);
    if (project && !folders) throw new CascadeError('The open folders changed. Send your message again.');

    const extra = await settings?.forRequest(text.length + pins.reduce((n, p) => n + p.text.length, 0), project, kept.project, local);
    if (closed) return;
    const turn = {
      id: randomUUID(), question: text, mode, status: 'streaming', answer: '', startedAt: Date.now(),
      attachments: pins.map(p => p.name), ...(kept.from.length ? { notes: kept.from } : {}),
    };
    const input = { mode, question: text, turns: current.turns.slice(), context: pins, extra, project, notes: kept.text };
    if (!current.turns.length) current.title = titleOf(text);
    current.owner = saved.id;
    current.turns.push(turn);
    current.updated = Date.now();
    threads = [current, ...threads.filter(item => item.id !== current.id)];
    // A run on this computer leaves nothing in a history elsewhere.
    const again = local ? 'Try again.' : historyFirst;
    const request = controller = new AbortController();
    const waiting = patience(request);
    refresh();
    // Coalesce bursts of answer and activity updates. A restored view always
    // receives the full turn through state(), even if it missed some events.
    let activityChanged = false;
    const reading = project ? projectSession({
      folders, workspace, account: way.current, owner: saved.id, send: way.send, signal: request.signal,
      onSeen: names => {
        turn.looked = [...new Set([...turn.looked || [], ...names])].slice(0, 200);
        activityChanged = true;
        schedule();
      },
    }) : undefined;
    function schedule() {
      if (streamTimer || closed) return;
      streamTimer = setTimeout(() => {
        streamTimer = undefined;
        if (!closed) push({ type: 'partial', id: turn.id, answer: turn.answer,
          ...(activityChanged ? { agents: turn.agents, looked: turn.looked } : {}) });
        activityChanged = false;
      }, 60);
    }
    try {
      const result = await streamChat(input, signedIn.access, request.signal, answer => {
        turn.answer = answer;
        schedule();
      }, way.send, frame => {
        if (recordActivity(turn, frame)) {
          activityChanged = true;
          schedule();
        }
      }, waiting.heard, reading?.take);
      Object.assign(turn, result, { status: 'complete' });
      // Only offered. It is kept once the user has said where.
      const wish = notes.offer(text);
      if (wish) turn.keep = wish;
    } catch (err) {
      const stopped = request.signal.aborted && request.signal.reason !== 'timeout';
      turn.status = stopped ? 'stopped' : 'error';
      turn.error = stopped ? 'Stopped. This reply won’t be used in later messages.'
        : request.signal.aborted ? 'Nothing arrived for five minutes. ' + again
        : err instanceof NetworkError && err.begun ? err.message + ' ' + historyFirst
        : err instanceof CascadeError ? err.message.replace(historyFirst, again) : local ? 'Cascade on this computer could not answer. ' + again : 'Connection lost. Check your network and Cascade history before retrying.';
    } finally {
      waiting.done();
      reading?.dispose();
      clearTimeout(streamTimer);
      streamTimer = undefined;
      controller = undefined;
      finishActivity(turn);
      if (current.turns.length > 60) current.turns.splice(0, current.turns.length - 60);
      if (!closed) await persist();
    }
  }

  async function handle(action) {
    if (action.type === 'stop') return controller?.abort();
    if (busy || closed) return;
    busy = true;
    refresh();
    try {
      const target = threads.find(thread => thread.id === action.id);
      switch (action.type) {
        case 'send': return await run(action);
        case 'attach': {
          const parts = await chooseContext(vscode, action.kind);
          pins = addParts(pins, parts);
          break;
        }
        case 'project': {
          const owner = (await account.read())?.id;
          const now = access.state(owner);
          if (now === 'none') throw new CascadeError('Open a folder on this computer in VS Code first.');
          if (now === 'on') await access.off(owner);
          else await access.ask(owner, '');
          break;
        }
        case 'keep':
        case 'dismiss': {
          const turn = current.turns.find(t => t.id === action.id);
          if (!turn?.keep) break;
          if (action.type === 'keep' && !await notes.keep(turn.keep)) break;
          delete turn.keep;
          await persist();
          break;
        }
        case 'unpin': pins = pins.filter(p => p.id !== action.id); break;
        case 'preview': {
          const part = pins.find(p => p.id === action.id);
          if (part) push({ type: 'snapshot', name: part.name, text: part.text });
          break;
        }
        case 'new':
          select();
          await persist();
          break;
        case 'open':
          if (target && current !== target) { select(target); await persist(); }
          break;
        case 'rename': {
          if (!target) break;
          const value = await window.showInputBox({ title: 'Rename chat', value: target.title });
          if (value?.trim()) { target.title = titleOf(value); await persist(); }
          break;
        }
        case 'delete':
          if (target && await confirm('Delete “' + target.title + '” from this workspace?', 'Delete', 'This leaves any copies in Cascade Cloud unchanged.')) {
            threads = threads.filter(thread => thread !== target);
            if (current === target) select();
            await persist();
          }
          break;
        case 'clearHistory':
          if (await confirm('Clear all local chats in this workspace?', 'Clear chats', 'This permanently removes local history. Cascade Cloud history is separate.')) {
            threads = [];
            select();
            await persist();
          }
          break;
      }
    } finally {
      busy = false;
      refresh();
    }
  }

  return {
    state, handle, notes, access,
    get busy() { return busy; },
    dispose() {
      closed = true;
      controller?.abort();
      clearTimeout(streamTimer);
      pins = [];
    },
  };
}

module.exports = { chatSession };
