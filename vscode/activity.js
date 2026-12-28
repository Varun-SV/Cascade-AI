'use strict';

// Project each optional progress frame onto a bounded, local per-turn record.
// No event payloads or model summaries go back in the conversation prompt.
const roles = new Set(['T1', 'T2', 'T3', 'Fast']);
const states = new Set(['ACTIVE', 'IDLE', 'COMPLETED', 'FAILED', 'BLOCKED', 'ESCALATED']);
const phases = new Set(['planning', 'analyzing', 'delegating', 'checking', 'checked', 'testing', 'working',
  'revising', 'combining', 'tool', 'waiting', 'writing']);
const validId = id => Number.isInteger(id) && id >= 1 && id <= 60;

function recordActivity(turn, frame, now = Date.now()) {
  if (!frame || !validId(frame.id) || !roles.has(frame.role) || !states.has(frame.status)) return false;
  const agents = turn.agents ??= [];
  let agent = agents.find(a => a.id === frame.id);
  const at = Math.max(0, now - turn.startedAt);
  if (!agent) {
    agent = { id: frame.id, role: frame.role, started: at, steps: [] };
    agents.push(agent);
  }
  if (validId(frame.parent) && frame.parent !== agent.id) agent.parent = frame.parent;
  agent.status = frame.status;
  agent.thinking = frame.thinking === true && frame.status === 'ACTIVE';
  if (typeof frame.model === 'string' && frame.model.length <= 140) agent.model = frame.model;
  if (phases.has(frame.phase) && agent.steps.at(-1)?.phase !== frame.phase) {
    agent.steps.push({ phase: frame.phase, at });
    if (agent.steps.length > 12) agent.steps.shift();
  }
  if (agent.thinking && typeof frame.summaryDelta === 'string') {
    agent.summary = ((agent.summary || '') + frame.summaryDelta.slice(0, 4000)).slice(0, 4000);
  }
  if (agent.status === 'ACTIVE' || agent.status === 'IDLE') delete agent.ended;
  else agent.ended ??= at;
  return true;
}

function finishActivity(turn, now = Date.now()) {
  turn.durationMs = Math.max(0, now - turn.startedAt);
  for (const agent of turn.agents || []) {
    agent.thinking = false;
    if (agent.ended === undefined) {
      agent.ended = turn.durationMs;
      // The stream ending does not prove every individual worker succeeded.
      agent.status = turn.status === 'complete' ? 'ENDED' : turn.status === 'stopped' ? 'STOPPED' : 'INTERRUPTED';
    }
  }
}

module.exports = { recordActivity, finishActivity };
