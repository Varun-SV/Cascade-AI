'use strict';

// This file is loaded alongside sidebar.js. All dynamic strings are rendered
// as text. Activity is never parsed as Markdown or copied into a reply.
const phaseNames = {
  planning: 'Planning', analyzing: 'Analyzing a section', delegating: 'Assigning work',
  checking: 'Checking results', checked: 'Review passed', testing: 'Writing tests',
  working: 'Working', revising: 'Revising', combining: 'Combining results',
  tool: 'Using a tool', waiting: 'Waiting', writing: 'Writing the answer',
};
const stateNames = {
  IDLE: 'Waiting', ACTIVE: 'Working', COMPLETED: 'Done', FAILED: 'Failed', ESCALATED: 'Escalated',
  BLOCKED: 'Blocked', ENDED: 'Ended', STOPPED: 'Stopped', INTERRUPTED: 'Interrupted',
};
const roleNames = { T1: 'Planner', T2: 'Manager', T3: 'Worker', Fast: 'Fast answer' };

function duration(ms) {
  const sec = Math.max(0, Math.floor(ms / 1000));
  if (sec < 60) return sec + 's';
  return Math.floor(sec / 60) + 'm ' + String(sec % 60).padStart(2, '0') + 's';
}

function stage(agent) {
  if (agent.status !== 'ACTIVE') return stateNames[agent.status] || 'Ended';
  if (agent.thinking) return 'Thinking';
  return phaseNames[agent.steps.at(-1)?.phase] || 'Working';
}

// Orphans and cycles must still be visible, exactly once.
function orderedAgents(agents) {
  const ordered = [], seen = new Set();
  function add(agent, depth = 0) {
    if (seen.has(agent.id)) return;
    seen.add(agent.id);
    ordered.push({ agent, depth });
    for (const child of agents) if (child.parent === agent.id) add(child, depth + 1);
  }
  for (const agent of agents) if (!agents.some(p => p.id === agent.parent)) add(agent);
  for (const agent of agents) add(agent);
  return ordered;
}

function titleFor(agent, agents) {
  const peers = agents.filter(item => item.role === agent.role);
  const number = peers.length > 1 ? ' ' + (peers.indexOf(agent) + 1) : '';
  return roleNames[agent.role] + number;
}

function statusIcon(status) {
  const glyph = { COMPLETED: 'done', FAILED: 'alert', INTERRUPTED: 'alert', BLOCKED: 'alert',
    STOPPED: 'stop', ESCALATED: 'external', ENDED: 'history', IDLE: 'history' }[status];
  if (glyph) return icon(glyph);
  const pulse = node('span', '', 'live-dot');
  pulse.setAttribute('aria-hidden', 'true');
  return pulse;
}

function activityPanel(turn) {
  const panel = node('details', '', 'activity');
  panel.dataset.turn = turn.id;
  const head = node('summary');
  const indicator = node('span', '', 'activity-icon');
  const title = node('span', '', 'activity-title');
  const count = node('span', '', 'agent-count');
  const clock = node('span', '', 'elapsed');
  head.append(indicator, title, count, clock, icon('chevron'));
  const content = node('div', '', 'activity-body');
  const tree = node('div', '', 'agent-tree');
  const summary = node('details', '', 'thinking');
  const label = node('summary', 'Thinking summary');
  label.prepend(icon('spark'));
  label.append(icon('chevron'));
  const notes = node('div', '', 'notes');
  summary.append(label, notes);
  // The files of the project whose text the agents were given.
  const looked = node('details', '', 'looked');
  looked.hidden = true;
  const lookedLabel = node('summary');
  const lookedCount = node('span');
  lookedLabel.append(icon('folder'), lookedCount, icon('chevron'));
  const files = node('div', '', 'files');
  looked.append(lookedLabel, files);
  const facts = node('div', '', 'small activity-facts');
  content.append(tree, summary, looked, facts);
  panel.append(head, content);
  const rows = new Map();
  let current;

  function paint(agents) {
    const ordered = orderedAgents(agents);
    if (!ordered.length) {
      tree.replaceChildren(node('div', current.status === 'streaming'
        ? 'Waiting for agent updates from Cascade.' : 'No agent activity was reported for this reply.', 'small no-events'));
    } else tree.querySelector('.no-events')?.remove();
    let hasNotes = false;
    for (const [i, { agent, depth }] of ordered.entries()) {
      let row = rows.get(agent.id);
      if (!row) {
        const root = node('div', '', 'agent');
        const dot = node('span', '', 'activity-icon');
        const name = node('strong');
        const detail = node('span', '', 'agent-state');
        const time = node('span', '', 'elapsed');
        const model = node('span', '', 'small agent-model');
        root.append(dot, name, detail, time, model);
        const note = node('div');
        const who = node('strong');
        const body = node('div');
        note.append(who, body);
        notes.append(note);
        rows.set(agent.id, row = { root, dot, name, detail, time, model, note, who, body });
      }
      if (tree.children[i] !== row.root) tree.insertBefore(row.root, tree.children[i] || null);
      row.root.style.setProperty('--level', Math.min(depth, 3));
      row.root.classList.toggle('child', depth > 0);
      if (row.root.dataset.status !== agent.status) {
        row.root.dataset.status = agent.status;
        row.dot.replaceChildren(statusIcon(agent.status));
      }
      row.name.textContent = titleFor(agent, agents);
      row.detail.textContent = stage(agent);
      const steps = agent.steps.map(step => phaseNames[step.phase]);
      row.model.textContent = agent.model || '';
      row.model.hidden = !agent.model;
      row.root.title = [agent.model, steps.join(' → ')].filter(Boolean).join('\n');
      row.note.hidden = !agent.summary;
      if (agent.summary) {
        hasNotes = true;
        row.who.textContent = row.name.textContent;
        if (row.body.textContent !== agent.summary) row.body.textContent = agent.summary;
      }
    }
    summary.hidden = !hasNotes;
    const names = current.looked || [];
    looked.hidden = !names.length;
    lookedCount.textContent = names.length === 1 ? 'Looked into 1 file' : 'Looked into ' + (names.length >= 200 ? '200 files or more' : names.length + ' files');
    if (files.children.length !== names.length) files.replaceChildren(...names.map(name => node('div', name, 'path')));
    const details = [current.notes?.length ? 'Kept in mind: ' + current.notes.join(', ') : '', metadata(current)].filter(Boolean).join('\n');
    facts.textContent = details;
    facts.hidden = !details;
    panel.tick();
  }

  panel.tick = () => {
    const elapsed = current.durationMs ?? (Date.now() - current.startedAt);
    clock.textContent = duration(elapsed);
    if (panel.open) {
      for (const agent of current.agents || []) {
        const row = rows.get(agent.id);
        if (row) row.time.textContent = duration((agent.ended ?? elapsed) - agent.started);
      }
    }
  };
  panel.update = next => {
    current = next;
    const agents = current.agents || [];
    const running = current.status === 'streaming';
    const active = agents.filter(a => a.status === 'ACTIVE');
    const last = active.at(-1);
    const status = { complete: 'COMPLETED', error: 'INTERRUPTED', stopped: 'STOPPED', streaming: 'ACTIVE' }[current.status];
    if (panel.dataset.status !== status) {
      panel.dataset.status = status;
      indicator.replaceChildren(statusIcon(status));
    }
    const progress = current.answer ? 'Answering' : active.some(a => a.thinking) ? 'Thinking' :
      last ? stage(last) : agents.length ? 'Working' : 'Waiting for Cascade';
    title.textContent = running ? progress : { complete: 'Completed', error: 'Interrupted', stopped: 'Stopped' }[current.status];
    count.hidden = !agents.length;
    count.textContent = agents.length === 1 ? '1 agent' : agents.length + ' agents';
    head.title = 'View orchestration and model summaries';
    if (panel.open) paint(agents);
    else panel.tick();
  };
  panel.addEventListener('toggle', () => {
    if (panel.open) paint(current.agents || []);
  });
  panel.update(turn);
  return panel;
}

let previewTimer;
function stopPreview() {
  clearInterval(previewTimer);
  previewTimer = undefined;
  $('#replay').disabled = false;
}

// A separate, labelled sample for trying the panel before the cloud update.
// It cannot submit a prompt, contact a provider, or create a history record.
function previewActivity() {
  const turn = {
    id: 'example', status: 'complete', durationMs: 15300, tokens: 642, info: { cost_usd: .0021 },
    agents: [
      { id: 1, role: 'T1', status: 'COMPLETED', model: 'Example model A', started: 0, ended: 15300,
        steps: [{ phase: 'planning', at: 0 }, { phase: 'delegating', at: 1800 }, { phase: 'writing', at: 12100 }] },
      { id: 2, role: 'T2', parent: 1, status: 'COMPLETED', model: 'Example model B', started: 1800, ended: 12100,
        steps: [{ phase: 'delegating', at: 1800 }, { phase: 'combining', at: 10400 }] },
      { id: 3, role: 'T3', parent: 2, status: 'COMPLETED', model: 'Example model C', started: 3200, ended: 8900,
        steps: [{ phase: 'checking', at: 3200 }], summary: 'Checked the empty array case and identified a division by zero.' },
      { id: 4, role: 'T3', parent: 2, status: 'COMPLETED', model: 'Example model C', started: 3500, ended: 10400,
        steps: [{ phase: 'testing', at: 3500 }], summary: 'Proposed two regression tests for empty and single-value inputs.' },
    ],
  };
  function show(sample) {
    const panel = activityPanel(sample);
    $('#example').replaceChildren(panel);
    panel.open = true;
    panel.querySelector('.thinking').open = true;
    return panel;
  }
  show(turn);
  openPage('example');
  $('#replay').onclick = () => {
    $('#replay').disabled = true;
    const start = performance.now();
    const frame = ms => ({
      id: turn.id, status: 'streaming', durationMs: ms,
      agents: turn.agents.filter(a => a.started <= ms).map(a => {
        if (ms >= a.ended) return a;
        const fraction = (ms - a.started) / (a.ended - a.started);
        return { ...a, ended: undefined, status: 'ACTIVE', steps: a.steps.filter(step => step.at <= ms),
          summary: a.summary?.slice(0, Math.floor(a.summary.length * fraction)), thinking: !!a.summary && fraction < .75 };
      }),
    });
    const panel = show(frame(0));
    previewTimer = setInterval(() => {
      const ms = (performance.now() - start) * 2;
      if (ms < turn.durationMs) return panel.update(frame(ms));
      panel.update(turn);
      stopPreview();
    }, 100);
  };
}
