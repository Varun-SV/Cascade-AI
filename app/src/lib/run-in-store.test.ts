// The run going on, as the desktop's store has it: whichever session is on screen, and in a window that was away.
import { beforeEach, describe, expect, it } from 'vitest';
import { answerGrew, finalizeLastMessage, loadTranscript, runEnded, runShown, runStarted, store, type ChatMessage } from '../store/index.js';

const app = () => store.getState().app;
const said = () => app().messages.map((m) => [m.role, m.content, m.streaming ?? false]);
const question: ChatMessage = { id: 'q', role: 'user', content: 'Write a novel', timestamp: 1 };
const open = (sessionId: string, messages: ChatMessage[]) => store.dispatch(loadTranscript({ sessionId, messages }));

beforeEach(() => { store.dispatch(runEnded()); open('other', []); });

describe('the run going on', () => {
  it('keeps its answer while another session is on screen, and shows it when its own is opened again', () => {
    open('novel', [question, { id: 'a', role: 'assistant', content: '', timestamp: 2, streaming: true }]);
    store.dispatch(runStarted({ sessionId: 'novel' }));
    store.dispatch(answerGrew({ sessionId: 'novel', text: 'Chapter one. ' }));
    open('other', []);
    store.dispatch(answerGrew({ sessionId: 'novel', text: 'The rain ' }));
    expect(said()).toEqual([]);
    open('novel', [question]); // as it is saved: the answer is not, yet
    expect(said()).toEqual([['user', 'Write a novel', false], ['assistant', 'Chapter one. The rain ', true]]);
    store.dispatch(answerGrew({ sessionId: 'novel', text: 'had not stopped.' }));
    store.dispatch(finalizeLastMessage({ finalOutput: 'Chapter one. The rain had not stopped.' }));
    store.dispatch(runEnded());
    expect(said().at(-1)).toEqual(['assistant', 'Chapter one. The rain had not stopped.', false]);
    // Over, it is saved: nothing is added to that.
    open('novel', [question, { id: 'a', role: 'assistant', content: 'All of it', timestamp: 2 }]);
    expect(said()).toHaveLength(2);
  });

  it('shows an answer that has not begun as one being worked on, so it has somewhere to arrive', () => {
    store.dispatch(runStarted({ sessionId: 'novel' }));
    open('novel', [question]);
    expect(said()).toEqual([['user', 'Write a novel', false], ['assistant', '', true]]);
  });

  it('is there again in a window that was reloaded, with a Stop button and what it thought', () => {
    open('novel', [question]);
    store.dispatch(runShown({ sessionId: 'novel', text: 'Chapter one.', agents: [{ id: 't1', tier: 'T1', label: 'Administrator', status: 'ACTIVE', sessionId: 'novel' }], thinking: [{ id: 't1', call: 0, text: 'The harbour should ' }] }));
    expect([app().runActive, app().runSessionId]).toEqual([true, 'novel']);
    expect(said().at(-1)).toEqual(['assistant', 'Chapter one.', true]);
    expect(app().agents.find((a) => a.id === 't1')).toMatchObject({ label: 'Administrator', thinking: 'The harbour should' });
    // Told again, as a session opened in the same window is: nothing doubles.
    store.dispatch(runShown({ sessionId: 'novel', text: 'Chapter one.', agents: [], thinking: [{ id: 't1', call: 0, text: 'The harbour should ' }] }));
    expect(app().agents.find((a) => a.id === 't1')!.thinkingCalls).toEqual({ 0: 'The harbour should ' });
    expect(said()).toHaveLength(2);
  });
});
