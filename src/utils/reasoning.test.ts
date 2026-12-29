import { describe, it, expect } from 'vitest';
import { ReasoningStream, splitReasoning, withoutReasoning } from './reasoning.js';

describe('splitReasoning', () => {
  it('leaves a reply without reasoning exactly as it was', () => {
    expect(splitReasoning('  plain answer  ')).toEqual({ answer: '  plain answer  ', reasoning: '' });
  });

  it('sets a <think> block apart from the answer', () => {
    expect(splitReasoning('<think>\nweigh [a] and [b]\n</think>\n\n["real"]')).toEqual({
      answer: '["real"]',
      reasoning: 'weigh [a] and [b]',
    });
  });

  it('joins the blocks the reply opens with', () => {
    expect(splitReasoning('<think>one</think>\n<THINK>two</THINK> Answer')).toEqual({ answer: 'Answer', reasoning: 'one\n\ntwo' });
  });

  it('leaves a tag after the answer has begun as the answer\'s own text', () => {
    // A text tool call that writes a file containing the tags, or an
    // explanation that shows them: cutting them out would change the call.
    const call = '<tool_call>{"name":"file_write","input":{"path":"a.md","content":"<think>keep this text</think>"}}</tool_call>';
    expect(splitReasoning(call)).toEqual({ answer: call, reasoning: '' });
    expect(splitReasoning('<think>plan</think>A <think>two</think> B')).toEqual({ answer: 'A <think>two</think> B', reasoning: 'plan' });
  });

  it('reads a close with no open as reasoning the template began', () => {
    expect(splitReasoning('first I check the files.\n</think>\n\nDone.')).toEqual({
      answer: 'Done.',
      reasoning: 'first I check the files.',
    });
  });

  it('keeps a lone close tag inside JSON, code or a sentence as the answer\'s text', () => {
    const call = '{"name":"file_write","input":{"path":"a","content":"</think>"}}';
    expect(splitReasoning(call)).toEqual({ answer: call, reasoning: '' });
    expect(withoutReasoning('Use </think> to end a block.')).toBe('Use </think> to end a block.');
    expect(withoutReasoning('`</think>`\nis the closing tag')).toBe('`</think>`\nis the closing tag');
  });

  it('makes the rest of the reply reasoning when a leading block never closes', () => {
    expect(splitReasoning('  <think>ran out of tokens while')).toEqual({ answer: '', reasoning: 'ran out of tokens while' });
    expect(splitReasoning('Partial <think>not leading')).toEqual({ answer: 'Partial <think>not leading', reasoning: '' });
  });

  it('honours a leading <thinking> or <reasoning> block', () => {
    expect(splitReasoning('<thinking>plan</thinking>\nAnswer')).toEqual({ answer: 'Answer', reasoning: 'plan' });
    expect(splitReasoning('<reasoning>r</reasoning>A')).toEqual({ answer: 'A', reasoning: 'r' });
  });

  it('does not take a <thinking> tag in the middle of an answer for reasoning', () => {
    expect(withoutReasoning('Use the <thinking> element sparingly.')).toBe('Use the <thinking> element sparingly.');
  });

  it('gives an empty answer when the reply was only thinking', () => {
    expect(splitReasoning('<think>all thought</think>')).toEqual({ answer: '', reasoning: 'all thought' });
  });
});

describe('ReasoningStream', () => {
  const run = (chunks: string[], unmarked = false) => {
    const s = new ReasoningStream(unmarked);
    let answer = '';
    let reasoning = '';
    for (const c of chunks) {
      const p = s.push(c);
      answer += p.answer;
      reasoning += p.reasoning;
    }
    const e = s.end();
    return { answer: answer + e.answer, reasoning: reasoning + e.reasoning };
  };

  it('splits a stream whose tags arrive whole', () => {
    expect(run(['<think>\n', 'hmm', '\n</think>\n\n', 'Hi'])).toEqual({ answer: '\n\nHi', reasoning: '\nhmm\n' });
  });

  it('holds back a tag cut across chunks', () => {
    expect(run(['<th', 'ink>deep</thi', 'nk>ok'])).toEqual({ answer: 'ok', reasoning: 'deep' });
  });

  it('releases a held tail that turned out not to be a tag', () => {
    expect(run(['a <t', 'able>'])).toEqual({ answer: 'a <table>', reasoning: '' });
  });

  it('stops reading tags once the answer has begun', () => {
    expect(run(['<think>a</think>Hi ', '<think>', 'not this</think>'])).toEqual({ answer: 'Hi <think>not this</think>', reasoning: 'a' });
  });

  it('streams nothing as reasoning before an orphan close, which the final split settles', () => {
    expect(run(['thinking', '</think>', 'answer'])).toEqual({ answer: 'thinking</think>answer', reasoning: '' });
  });

  it('knows the other names a first block can have, and only there', () => {
    expect(run([' <thin', 'king>plan</thin', 'king>\nAnswer'])).toEqual({ answer: ' \nAnswer', reasoning: 'plan' });
    expect(run(['<reasoning>plan</reasoning>', '<think>more</think>', 'Hi'])).toEqual({ answer: 'Hi', reasoning: 'planmore' });
    expect(run(['<think>a</think>', '<reasoning>', 'is a tag'])).toEqual({ answer: '<reasoning>is a tag', reasoning: 'a' });
  });

  describe('of a model whose thinking may have begun before its reply', () => {
    /** What had come out as the answer after each chunk. */
    const shown = (chunks: string[]) => {
      const s = new ReasoningStream(true);
      let text = '';
      return chunks.map((c) => (text += s.push(c).answer));
    };

    it('gives out nothing of it until the close shows what it was', () => {
      const chunks = ['First I ', 'weigh it.\n', '</th', 'ink>', '\n\nThe ', 'answer.'];
      expect(shown(chunks)).toEqual(['', '', '', '', '\n\nThe ', '\n\nThe answer.']);
      expect(run(chunks, true)).toEqual({ answer: '\n\nThe answer.', reasoning: 'First I weigh it.\n' });
      // The line break can also come after the tag, in a chunk of its own.
      expect(run(['weigh it.</think>', '\n', 'Yes'], true)).toEqual({ answer: '\nYes', reasoning: 'weigh it.' });
    });

    it('leaves a closing tag in a code example to the answer, and only there', () => {
      for (const own of ['Example:\n````markdown\n</think>\n```xml\n<x/>\n```\n````\nDone.', 'Like this:\n```xml\n</think>\n```\nDone.', 'Like this:\n~~~~\n~~~\n</think>\n~~~~\nDone.', 'Like this:\n\n    </think>\n\nDone.']) expect(withoutReasoning(own), own).toBe(own);
      // Thinking with an example of its own, or with one that it never closed.
      for (const [reply, answer] of [['Hm:\n````\nx\n</think>\nHere:\n```\ny\n```\nand\n````js\nz\n````', 'Here:\n```\ny\n```\nand\n````js\nz\n````'], ['Look:\n```\nx\n```\nweigh it.\n</think>\nYes', 'Yes'], ['Hm:\n```\nx = 1\n</think>\nHere:\n```js\ny\n```', 'Here:\n```js\ny\n```'], ['Hm:\n```\nx\n</think>\nYes', 'Yes']]) expect(withoutReasoning(reply!), reply).toBe(answer);
    });

    it('agrees with the split of the whole reply, wherever the chunks end', () => {
      for (const text of [
        'weigh it.\n</think>\n\nThe answer.', 'weigh it.</think>\nYes', '</think>\n\nYes', 'a\n</think>\n<think>b</think>\nYes',
        'Use </think> to end a block.\nThat is all.', 'Write <think> first,\nthen\n</think>\nlast.', 'Just an answer.',
        '{"content":"\n</think>\n"}', '`</think>`\nis the closing tag', '<think>a</think>\nYes', '<thinking>a</thinking>\nYes', '<table>\n</think>\n',
        'Example:\n````markdown\n</think>\n```xml\n<x/>\n```\n````\nDone.', 'Hm:\n````\nx\n</think>\nHere:\n```\ny\n```\nand\n````js\nz\n````',
        'Like this:\n```xml\n</think>\n```\nDone.', 'Like this:\n~~~~\n~~~\n</think>\n~~~~\nDone.', 'Like this:\n\n    </think>\n\nDone.', 'Look:\n```\nx\n```\nweigh it.\n</think>\nYes', 'Hm:\n```\nx = 1\n</think>\nHere:\n```js\ny\n```', 'Hm:\n```\nx\n</think>\nYes',
      ]) {
        for (const size of [1, 3, 7, 100]) {
          const s = new ReasoningStream(true);
          let answer = '';
          for (let i = 0; i < text.length; i += size) answer += s.push(text.slice(i, i + size)).answer;
          expect((answer + s.end().answer).trim(), `${size}: ${text}`).toBe(withoutReasoning(text).trim());
        }
      }
    });

    it('lets an answer through as soon as it can only be one', () => {
      expect(shown(['{"a"', ':1}'])).toEqual(['{"a"', '{"a":1}']);
      expect(shown(['Hello', ' there'])).toEqual(['', '']); // may still be a thought
      expect(run(['Hello', ' there'], true)).toEqual({ answer: 'Hello there', reasoning: '' });
      expect(shown(['<think>a</think>', 'Hel', 'lo'])).toEqual(['', 'Hel', 'Hello']); // it marks its thinking
    });
  });
});
