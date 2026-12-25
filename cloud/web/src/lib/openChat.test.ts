import { afterEach, describe, expect, it, vi } from 'vitest';
import { keepOpenChat, openChat } from './openChat.js';

afterEach(() => { sessionStorage.clear(); vi.restoreAllMocks(); });

describe('the chat open in this tab', () => {
  it('is known again after a refresh, until another is opened or none is', () => {
    expect(openChat()).toBeNull();
    keepOpenChat('chat-1');
    expect(openChat()).toBe('chat-1');
    keepOpenChat(undefined);
    expect(openChat()).toBeNull();
  });

  it('is simply not known where the browser keeps nothing', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('blocked'); });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('blocked'); });
    expect(() => keepOpenChat('chat-1')).not.toThrow();
    expect(openChat()).toBeNull();
  });
});
