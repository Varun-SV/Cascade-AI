import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SESSION_COOKIE_NAME, createSessionToken } from './auth/session.js';
import { accountFor, borrowHuggingFace, registerHuggingFace } from './huggingface.js';
import { CloudStore } from './db.js';
import type { CloudEnv } from './env.js';
import { HuggingFaceProvider, type ModelInfo } from '#cascade-ai';

describe('Hugging Face sign-in on the web', () => {
  let dir: string, store: CloudStore, web: ReturnType<express.Express['listen']>, host: string;
  const env = { SESSION_SECRET: 'x'.repeat(40), APP_PROVIDER_KEYS_SECRET: 'k'.repeat(48), WEB_ORIGIN: 'https://web.example', OAUTH_REDIRECT_BASE_URL: 'https://web.example' } as CloudEnv;
  const ask = vi.fn<typeof fetch>();
  const user = (name: string) => {
    const { id } = store.upsertUser({ provider: 'dev', providerId: name, email: null, name, avatar: null });
    return { id, cookie: SESSION_COOKIE_NAME + '=' + createSessionToken({userId:id}, env.SESSION_SECRET) };
  };
  const get = (url: string, cookie = '', method = 'GET') => fetch(host+url,{ redirect:'manual',headers:{Cookie:cookie},method });
  async function start(cookie: string) {
    const res = await get('/auth/huggingface',cookie);
    const to = new URL(res.headers.get('location')!);
    expect(to.origin).toBe('https://huggingface.co');
    expect(to.searchParams.get('client_id')).toBe('https://web.example/.well-known/oauth-cimd/huggingface-web');
    expect(to.searchParams.get('code_challenge_method')).toBe('S256');
    const cb = '/auth/huggingface/callback?code=ok&state=' + to.searchParams.get('state');
    return {cb, browser: '; ' + res.headers.get('set-cookie')!.split(';')[0]};
  }
  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(),'hf-test-'));
    store = new CloudStore(join(dir,'cloud.db'));
    const app = express();
    ask.mockReset();
    registerHuggingFace(app,env,store,ask);
    await new Promise<void>(ready => { web = app.listen(0,'127.0.0.1',ready); });
    host = 'http://127.0.0.1:' + (web.address() as AddressInfo).port;
  });
  afterEach(async () => {
    await new Promise<void>(done => web.close(() => done()));
    store.close();
    rmSync(dir,{recursive:true,force:true});
  });
  it('publishes separate metadata with fixed web and native callbacks',async () => {
    expect(await (await get('/.well-known/oauth-cimd')).json()).toMatchObject({redirect_uris:['http://127.0.0.1/auth/callback'],token_endpoint_auth_method:'none'});
    expect(await (await get('/.well-known/oauth-cimd/huggingface-web')).json()).toMatchObject({redirect_uris:['https://web.example/auth/huggingface/callback']});
  });
  it('does not restore a cancelled sign-in when the token exchange completes after disconnect', async () => {
    const a = user('race');
    const { cb, browser } = await start(a.cookie);
    let finish!: (r: Response) => void;
    const token = new Promise<Response>(ok => { finish = ok; });
    ask.mockReturnValueOnce(token).mockResolvedValueOnce(Response.json({ name: 'alice' }));
    const pending = get(cb, a.cookie + browser);
    await vi.waitFor(() => expect(ask).toHaveBeenCalledOnce());
    await get('/api/huggingface', a.cookie, 'DELETE');
    finish(Response.json({ access_token: 'sample-hf', expires_in: 500 }));
    expect((await pending).headers.get('location')).toContain('failed');
    expect(store.huggingFaceBlob(a.id)).toBeUndefined();
  });

  it('binds consent to a browser and user, consumes it once and never shares an account with another run',async () => {
    const a = user('a'), b = user('b');
    const {cb,browser} = await start(a.cookie);
    for (const cookie of [a.cookie,b.cookie+browser]) expect((await get(cb,cookie)).headers.get('location')).toContain('failed');
    expect(ask).not.toHaveBeenCalled();
    ask.mockResolvedValueOnce(Response.json({access_token:'sample-hf',expires_in:500})).mockResolvedValueOnce(Response.json({name:'alice'}));
    expect((await get(cb,a.cookie+browser)).headers.get('location')).toContain('connected');
    expect((await get(cb,a.cookie+browser)).headers.get('location')).toContain('failed');
    expect(await (await get('/api/huggingface',a.cookie)).json()).toEqual({offered:true,ready:true,login:'alice'});
    expect(store.huggingFaceBlob(a.id)).not.toContain('sample-hf');
    store.setHuggingFaceBlob(b.id,store.huggingFaceBlob(a.id));
    expect(accountFor(env,store,b.id).view()).toBeNull();
    expect(() => borrowHuggingFace(env,store,b.id,true)).toThrow();
    expect(() => borrowHuggingFace(env,store,a.id,false)).toThrow();
    const lent = borrowHuggingFace(env,store,a.id,true);
    expect(JSON.stringify(lent.row)).not.toContain('sample-hf');
    const provider = new HuggingFaceProvider(lent.row,{id:'hf',provider:'huggingface'} as ModelInfo,ask);
    expect(await provider.isAvailable()).toBe(true);
    ask.mockResolvedValueOnce(new Response(null));
    expect(await (await get('/api/huggingface',a.cookie,'DELETE')).json()).toEqual({revoked:true});
    expect(store.huggingFaceBlob(a.id)).toBeUndefined();
    await expect(provider.isAvailable()).rejects.toThrow();
    lent.release();
  });
});
