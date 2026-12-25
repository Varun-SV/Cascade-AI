import { describe, expect, it } from 'vitest';
import { KEY_PAGES, keyBelongsTo } from './key-pages.js';

describe('where a key comes from', () => {
  it('is a page of the provider\'s own, over https', () => {
    expect(Object.keys(KEY_PAGES)).toEqual(expect.arrayContaining(['openai', 'anthropic', 'gemini', 'azure']));
    for (const page of Object.values(KEY_PAGES)) {
      expect(new URL(page!.url).protocol).toBe('https:');
      expect(page!.how).toMatch(/\.$/);
    }
  });

  it('can be told from how the key begins, and is not guessed when it cannot', () => {
    expect(keyBelongsTo(' sk-ant-api03-abc')?.type).toBe('anthropic');
    expect(keyBelongsTo('sk-or-v1-abc')?.name).toBe('OpenRouter');
    expect(keyBelongsTo('sk-proj-abc')?.type).toBe('openai');
    expect(keyBelongsTo('AIzaSyabc')?.type).toBe('gemini');
    expect(keyBelongsTo('gsk_abc')?.type).toBe('groq');
    for (const key of ['', 'sk-abc', 'something-else']) expect(keyBelongsTo(key)).toBeUndefined();
  });
});
