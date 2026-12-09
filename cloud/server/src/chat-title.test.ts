import { describe, expect, it } from 'vitest';
import { defaultChatTitle } from './chat-title.js';

describe('defaultChatTitle', () => {
  it('drops the greeting and the way of asking, as the sidebar showed them', () => {
    expect(defaultChatTitle('Hi, can you create me a pdf file, consisting of short stories for children'))
      .toBe('Pdf file, consisting of short stories for children');
    expect(defaultChatTitle('can you create a picture book for me')).toBe('Picture book for me');
    expect(defaultChatTitle('Hello! Could you please write me a haiku about autumn?')).toBe('Haiku about autumn');
    expect(defaultChatTitle('please help me to plan a trip to Kyoto')).toBe('Plan a trip to Kyoto');
  });

  it('keeps a request that opens with its subject as it is', () => {
    expect(defaultChatTitle('fetch the images of redmi turbo 5 and then annotate on the images where the hardware will be lacking'))
      .toBe('Fetch the images of redmi turbo 5 and…');
    expect(defaultChatTitle('What is a potoo?')).toBe('What is a potoo');
  });

  it('uses the first line, cuts long ones at a word, and is never empty', () => {
    expect(defaultChatTitle('Summarise this\n\nlong pasted text…')).toBe('Summarise this');
    expect(defaultChatTitle('Hi!')).toBe('Hi');
    expect(defaultChatTitle('a'.repeat(100)).length).toBeLessThanOrEqual(61);
  });

  it('stays quick on a long run of spaces and punctuation', () => {
    const start = performance.now();
    const title = defaultChatTitle(`Plan a trip${' ,'.repeat(50_000)}x`);
    expect(performance.now() - start).toBeLessThan(200);
    expect(title.startsWith('Plan a trip')).toBe(true);
  });

  it('never gives a blank title, even for a message of only punctuation', () => {
    expect(defaultChatTitle('?')).toBe('?');
    expect(defaultChatTitle('  ...  ')).toBe('...');
    expect(defaultChatTitle('Hi, can you ?')).toBe('Hi, can you');
    expect(defaultChatTitle('')).toBe('New chat');
    expect(defaultChatTitle(' \n\t ')).toBe('New chat');
  });
});
