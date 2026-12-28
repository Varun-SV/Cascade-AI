import { describe, expect, it } from 'vitest';
import { chatView } from './new-chat.js';

describe('where a chat that is asked for is shown', () => {
  it('stays where there is a message box', () => {
    expect(chatView({ view: 'chat', codeChatVisible: false })).toBeNull();
    expect(chatView({ view: 'code', codeChatVisible: true })).toBeNull();
  });

  it('opens Chat from views with nowhere to type, the code without its chat among them', () => {
    for (const view of ['insights', 'browser', 'onboarding'] as const) expect(chatView({ view, codeChatVisible: true })).toBe('chat');
    expect(chatView({ view: 'code', codeChatVisible: false })).toBe('chat');
  });
});
