// The run going on, as the desktop's store has it: whichever session is on screen, and in a window that was away.
import { beforeEach, describe, expect, it } from 'vitest';
import { answerGrew, answerReplaced, appendAgentStream, finalizeLastMessage, loadTranscript, mergeAgentThinking, runEnded, runShown, runStarted, store, upsertAgent, type ChatMessage } from '../store/index.js';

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

  it('shows a corrected answer in the place of the first one', () => {
    open('novel', [question, { id: 'a', role: 'assistant', content: '', timestamp: 2, streaming: true }]);
    store.dispatch(runStarted({ sessionId: 'novel' }));
    store.dispatch(answerGrew({ sessionId: 'novel', text: "I'll look that up." }));
    store.dispatch(answerReplaced({ sessionId: 'novel', text: '' }));
    expect(said().at(-1)![1]).toBe("I'll look that up."); // until there is something else
    store.dispatch(answerGrew({ sessionId: 'novel', text: 'Chapter one.' }));
    expect(said().at(-1)![1]).toBe('Chapter one.');
    store.dispatch(answerReplaced({ sessionId: 'novel', text: 'Chapter one, corrected.' }));
    store.dispatch(answerReplaced({ sessionId: 'other', text: 'Not here.' }));
    expect(said()).toEqual([['user', 'Write a novel', false], ['assistant', 'Chapter one, corrected.', true]]);
  });

  it('ends with the whole answer, also what came under it after it was written out', () => {
    const streamed = (content: string) => open('novel', [question, { id: 'a', role: 'assistant', content, timestamp: 2, streaming: true }]);
    const whole = 'It is built.\n\n---\n\nGone over a second time.';
    streamed('It is built.');
    store.dispatch(finalizeLastMessage({ finalOutput: whole }));
    expect(said().at(-1)).toEqual(['assistant', whole, false]);
    // What the model thought is only in what was written out.
    streamed('<think>First the tests.</think>\n\nIt is built.');
    store.dispatch(finalizeLastMessage({ finalOutput: whole }));
    expect(said().at(-1)![1]).toBe(`<think>First the tests.</think>\n\n${whole}`);
    // One that was stopped keeps what was written out, without the engine's own note.
    streamed('It is bu');
    store.dispatch(finalizeLastMessage({ finalOutput: 'It is bu (cancelled)', stopped: true }));
    expect(said().at(-1)).toEqual(['assistant', 'It is bu', false]);
    streamed('It is built.');
    store.dispatch(finalizeLastMessage({}));
    expect(said().at(-1)).toEqual(['assistant', 'It is built.', false]);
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

  it('is brought up to date in a window whose line was down meanwhile: agents that finished, and what they thought', () => {
    open('novel', [question]);
    store.dispatch(runStarted({ sessionId: 'novel' }));
    const worker = { id: 'w1', tier: 'T3' as const, label: 'Chapter one', sessionId: 'novel' };
    store.dispatch(upsertAgent({ ...worker, status: 'ACTIVE', progressPct: 40, model: 'gpt-6-luna' }));
    store.dispatch(appendAgentStream({ id: 'w1', text: 'The rain ' }));
    const early = 'The harbour should open the book, at night, in the rain. ';
    store.dispatch(mergeAgentThinking({ id: 'w1', call: 0, text: early, done: false }));
    // Of a long thought the server keeps the end: it goes on from where the two meet.
    store.dispatch(runShown({ sessionId: 'novel', text: '', agents: [{ ...worker, status: 'COMPLETED', progressPct: 100 }, { ...worker, id: 'w2', label: 'Chapter two', status: 'ACTIVE' }], thinking: [{ id: 'w1', call: 0, text: '…at night, in the rain. Then the letter.' }, { id: 'w1', call: 1, text: 'Check the names.' }] }));
    expect(app().agents.filter((a) => a.sessionId === 'novel' && a.id.startsWith('w')).map((a) => [a.id, a.status])).toEqual([['w1', 'COMPLETED'], ['w2', 'ACTIVE']]);
    expect(app().agents.find((a) => a.id === 'w1')).toMatchObject({ stream: 'The rain ', model: 'gpt-6-luna', thinking: `${early}Then the letter.\n\nCheck the names.` });
  });
});
