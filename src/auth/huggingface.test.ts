import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { beginHuggingFace, finishHuggingFace, HuggingFaceAccount, nativeHuggingFace, lendHuggingFace, tokenForHuggingFace, type HuggingFaceGrant } from './huggingface.js';
import { huggingFaceModels } from '../providers/huggingface.js';
import { withPlans } from '../config/index.js';

const grant = (): HuggingFaceGrant => ({ id: 'one', clientId: 'client', login: 'alice', access: 'sample', refresh: 'rotate', expires: 1 });
const json = (o: object) => new Response(JSON.stringify(o));
const token = () => json({ access_token: 'new', token_type: 'Bearer', refresh_token: 'next', expires_in: 3600, scope: 'profile inference-api' });
const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

describe('Hugging Face connections', () => {
  it('binds the return to this login, requests only the profile and inference and uses PKCE', async () => {
    const login = beginHuggingFace('client', 'http://127.0.0.1:456/callback');
    const url = new URL(login.url);
    expect(url.origin).toBe('https://huggingface.co');
    expect(url.searchParams.get('scope')).toBe('profile inference-api');
    expect(url.searchParams.get('code_challenge_method')).toBe('S256');
    expect(url.searchParams.get('state')).toBe(login.state);
    expect(login.url).not.toContain(login.verifier);
    const ask = vi.fn<typeof fetch>().mockResolvedValueOnce(token()).mockResolvedValueOnce(json({ name: 'alice' }));
    await expect(finishHuggingFace(login, 'code', 'other', ask)).rejects.toThrow();
    expect(ask).not.toHaveBeenCalled();
    const saved = await finishHuggingFace(login, 'code', login.state, ask);
    expect(saved.login).toBe('alice');
    expect(String(ask.mock.calls[0]![1]!.body)).toContain('code_verifier=' + login.verifier);
    expect(ask.mock.calls.every(c => c[1]?.redirect === 'error')).toBe(true);
  });
  it('keeps rotating tokens out of provider settings, serialized across two local callers', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'hf-local-')); dirs.push(dir);
    const ask = vi.fn<typeof fetch>().mockResolvedValueOnce(token()).mockResolvedValueOnce(new Response(null));
    const first = nativeHuggingFace(dir, ask);
    const other = nativeHuggingFace(dir, ask);
    await first.connect(grant());
    expect(withPlans([], dir)).toMatchObject([{ type: 'huggingface' }]);
    expect(JSON.stringify(withPlans([], dir))).not.toContain('sample');
    expect(await Promise.all([first.access('one'),other.access('one')])).toEqual(['new','new']);
    expect(ask).toHaveBeenCalledTimes(1);
    expect(readFileSync(join(dir, 'huggingface.json'), 'utf8')).toContain('next');
    await first.disconnect();
    expect(withPlans([{ type: 'huggingface' }], dir)).toEqual([]);
    await expect(other.access('one')).rejects.toThrow();
    expect(String(ask.mock.calls[1]![1]!.body)).toContain('token=next');
  });
  it('never switches an active run to another account or lends it after the run ends', async () => {
    let value: HuggingFaceGrant | undefined = { ...grant(), expires: Date.now()+900_000 };
    const account = new HuggingFaceAccount(() => value, v => { value = v; });
    const forRun = lendHuggingFace(account, 'one');
    expect(await tokenForHuggingFace(forRun.row)).toBe('sample');
    value.id = 'two';
    await expect(tokenForHuggingFace(forRun.row)).rejects.toThrow();
    value.id = 'one';
    forRun.release();
    await expect(tokenForHuggingFace(forRun.row)).rejects.toThrow();
    await expect(tokenForHuggingFace({ type: 'huggingface' })).rejects.toThrow();
  });
  it('pins a live tool-capable route with a known price and separates the provider namespace', () => {
    const p = { provider: 'fast', status: 'live', context_length: 32000, max_completion_tokens: 8000, supports_tools: true, pricing: { input: 2, output: 5 } };
    const list = huggingFaceModels({ data: [{ id: 'Org/Model', providers: [{...p,status:'offline'}, {...p,supports_tools:false}, p] }, {id:'Unpriced',providers:[{...p,pricing:{}}]}] });
    expect(list).toMatchObject([{ provider: 'huggingface', id: 'huggingface:Org/Model:fast', isLocal: false, inputCostPer1kTokens: .002, outputCostPer1kTokens: .005, supportsToolUse: true }]);
  });
});
