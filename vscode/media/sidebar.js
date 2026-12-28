'use strict';

(() => {
  const host = acquireVsCodeApi();
  const el = id => document.getElementById(id);
  const tasks = {
    review: ['Review selection', 'Optional focus, e.g. empty inputs'],
    explain: ['Explain selection', 'Optional focus, e.g. how state changes'],
    tests: ['Suggest tests', 'Optional framework, e.g. Vitest'],
    ask: ['Ask Cascade', 'What do you want to know about this code?'],
  };
  const routes = {
    'cascade': 'Balance quality and cost across agents.',
    'cascade-fast': 'Use one mid-tier model for a quick answer.',
    'cascade-quality': 'Favor quality. Multiple agents can cost more.',
  };
  const form = el('composer');
  const mode = el('mode');
  const question = el('question');
  const prefs = host.getState() || {};
  if (Object.hasOwn(tasks, prefs.task)) form.elements.task.value = prefs.task;
  if (Object.hasOwn(routes, prefs.mode)) mode.value = prefs.mode;
  let state = { selection: {} };

  function render() {
    const task = form.elements.task.value;
    el('run').textContent = tasks[task][0];
    question.placeholder = tasks[task][1];
    el('description').textContent = routes[mode.value];
    el('run').disabled = !state.selection.ready || state.busy || (task === 'ask' && !question.value.trim());
    el('run').hidden = state.running;
    el('cancel').hidden = !state.running;
    el('tasks').disabled = question.disabled = mode.disabled = !!state.busy;
    el('status').textContent = state.running ? 'Waiting for Cascade…' :
      state.busy ? 'Complete the prompts in VS Code.' : "You'll confirm before anything is sent.";
    document.body.classList.toggle('running', !!state.running);
  }

  form.addEventListener('change', () => {
    host.setState({ task: form.elements.task.value, mode: mode.value });
    render();
  });
  question.addEventListener('input', render);
  form.addEventListener('submit', event => {
    event.preventDefault();
    if (!el('run').disabled) host.postMessage({ type: 'run', task: form.elements.task.value, mode: mode.value, question: question.value });
  });
  question.addEventListener('keydown', event => {
    if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
      event.preventDefault();
      form.requestSubmit();
    }
  });
  for (const button of document.querySelectorAll('[data-action]')) {
    button.addEventListener('click', () => host.postMessage({ type: button.dataset.action }));
  }
  window.addEventListener('message', ({ data }) => {
    if (!data?.selection) return;
    if (state.completed !== undefined && data.completed !== state.completed) question.value = '';
    state = data;
    el('filename').textContent = el('filename').title = state.selection.name;
    el('range').textContent = state.selection.detail;
    el('selection').classList.toggle('ready', !!state.selection.ready);
    el('key').classList.toggle('saved', state.hasKey);
    el('key').textContent = state.hasKey ? 'Key saved' : 'Add key';
    el('check').hidden = el('forget').hidden = !state.hasKey;
    el('recent').hidden = !state.recent;
    el('latest').textContent = state.recent?.title || '';
    el('meta').textContent = state.recent?.meta || '';
    render();
  });
  render();
  host.postMessage({ type: 'ready' });
})();
