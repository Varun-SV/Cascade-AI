import { afterEach, describe, expect, it } from 'vitest';
import { saveOAuthReturn, takeOAuthReturn } from './oauthReturn.js';

afterEach(() => sessionStorage.clear());

describe('returning to Sign in with Cascade after signing in', () => {
  it('keeps the consent page once', () => {
    saveOAuthReturn('/oauth/authorize?client_id=a');
    expect(takeOAuthReturn()).toBe('/oauth/authorize?client_id=a');
    expect(takeOAuthReturn()).toBeNull();
  });

  it('never keeps or follows anywhere else', () => {
    for (const v of ['https://evil.example/oauth/authorize?x', '//evil.example/oauth/authorize?x', '/settings', '/oauth/authorize']) {
      saveOAuthReturn(v);
      expect(takeOAuthReturn(), v).toBeNull();
    }
    sessionStorage.setItem('cascade-oauth-return', 'https://evil.example/');
    expect(takeOAuthReturn()).toBeNull();
  });
});
