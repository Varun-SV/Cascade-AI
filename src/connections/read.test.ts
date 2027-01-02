import { describe, expect, it, vi } from 'vitest';
import { WORK_SERVICES, workApp, workService, type WorkId } from './catalog.js';
import { beginWork, clientFor, finishWork, renewWork, type WorkGrant } from './oauth.js';
import { readWork, selectWorkFile } from './read.js';

const service = (id: string) => workApp(id + '-read')!;
const grant = (id: WorkId): WorkGrant => ({
  service: id, id: 'one', access: 'test-access', clientId: 'test-client', expires: Date.now() + 100_000,
});
const start = '2026-05-01T13:00:00Z', end = '2026-05-01T16:00:00Z';

describe('Separate work app consent', () => {
  it.each(WORK_SERVICES)('only requests $id and refuses an unregistered client', s => {
    expect(clientFor(s, {}, false)).toBeUndefined();
    expect(clientFor(s, {}, true)).toBeUndefined();
    const flow = beginWork(s, { id: 'example', tenant: 'common' }, 'https://example.org/callback');
    const params = new URL(flow.url).searchParams;
    expect(params.get('scope')?.replace(' offline_access', '')).toBe(s.scope);
    expect(params.get('code_challenge_method')).toBe('S256');
    expect(flow.url).not.toContain(flow.verifier);
  });

  it('pins state, consumes each code once and preserves a rotated refresh token', async () => {
    const app = service('google-drive');
    const c = { id: 'client' };
    const flow = beginWork(app, c, 'https://example.org/callback');
    const ask = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ access_token: 'initial', refresh_token: 'old', expires_in: 20, scope: app.scope }))
      .mockResolvedValueOnce(Response.json({ access_token: 'current', refresh_token: 'new', expires_in: 600 }));
    await expect(finishWork(flow, 'code', 'unknown', ask)).rejects.toThrow();
    expect(ask).not.toHaveBeenCalled();
    const g = await finishWork(flow, 'code', flow.state, ask);
    await expect(finishWork(flow, 'code', flow.state, ask)).rejects.toThrow();
    await expect(renewWork(g, { id: 'other' }, ask)).rejects.toThrow();
    const next = await renewWork(g, c, ask);
    expect(next).toMatchObject({ id: g.id, access: 'current', refresh: 'new' });
    expect(ask).toHaveBeenCalledTimes(2);
    expect(ask.mock.calls[0]?.[1]?.body?.toString()).toContain('code_verifier=' + flow.verifier);
  });
  it('rejects missing consent and expired flows', async () => {
    const flow = beginWork(workService('google-calendar')!, { id: 'example' }, 'https://example.org/callback');
    const ask = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ access_token: 'test', expires_in: 600, scope: 'email' }));
    await expect(finishWork({ ...flow, until: 0 }, 'code', flow.state, ask)).rejects.toThrow();
    await expect(finishWork(flow, 'code', flow.state, ask)).rejects.toThrow(/permission/);
    expect(ask).toHaveBeenCalledTimes(1);
  });
});

describe('File reads', () => {
  it('allows only the confirmed Google Doc, with no model-supplied arguments', async () => {
    const g = grant('google-drive');
    const app = service(g.service);
    const doc = { id: 'chosen', name: 'Notes', mimeType: 'application/vnd.google-apps.document' };
    const ask = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json(doc))
      .mockResolvedValueOnce(Response.json(doc)).mockResolvedValueOnce(new Response('meeting notes'));
    await expect(readWork(app, g, { id: 'another' }, ask)).rejects.toThrow();
    await expect(selectWorkFile(g, '..', ask)).rejects.toThrow();
    expect(ask).not.toHaveBeenCalled();
    g.file = await selectWorkFile(g, 'chosen', ask);
    expect(await readWork(app, g, {}, ask)).toBe('meeting notes');
    expect(ask.mock.calls[2]?.[0]).toContain('/chosen/export?mimeType=text%2Fplain');
  });
  it('follows a Microsoft download only without delegated credentials', async () => {
    const g = grant('onedrive');
    const item = { id: 'A!123', name: 'notes.txt', parentReference: { driveId: 'own' }, file: { mimeType: 'text/plain' } };
    const ask = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json(item))
      .mockResolvedValueOnce(Response.json(item)).mockResolvedValueOnce(Response.redirect('https://example.sharepoint.com/download'))
      .mockResolvedValueOnce(new Response('notes'));
    g.file = await selectWorkFile(g, item.id, ask);
    expect(await readWork(service(g.service), g, {}, ask)).toBe('notes');
    expect(ask.mock.calls[3]?.[1]?.headers).toBeUndefined();
    ask.mockResolvedValueOnce(Response.json(item)).mockResolvedValueOnce(Response.redirect('https://sharepoint.com.invalid/test'));
    await expect(readWork(service(g.service), g, {}, ask)).rejects.toThrow();
    expect(ask).toHaveBeenCalledTimes(6);
  });
  it('fails closed on remote, mismatched, binary or oversized files', async () => {
    const g = grant('onedrive');
    const item = { id: 'X', name: 'notes.txt', parentReference: { driveId: 'own' }, file: { mimeType: 'text/plain' } };
    for (const changes of [{ remoteItem: {} }, { id: 'Y' }, { file: { mimeType: 'image/png' } }, { size: 500_000 }]) {
      await expect(selectWorkFile(g, 'X', async () => Response.json({ ...item, ...changes }))).rejects.toThrow();
    }
    g.file = { id: item.id, drive: 'own', name: item.name, format: 'text' };
    const ask = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json(item)).mockResolvedValueOnce(new Response('a'.repeat(262145)));
    await expect(readWork(service(g.service), g, {}, ask)).rejects.toThrow();
  });
});

describe('Availability', () => {
  it('bounds requests and reports merged ranges only', async () => {
    const g = grant('google-calendar');
    const ask = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ calendars: { primary: { busy: [
      { start, end: '2026-05-01T14:00:00Z' }, { start: '2026-05-01T13:45:00Z', end, subject: 'private' },
    ] } } }));
    for (const args of [{ start, end, other: 'id' }, { start, end: '2026-05-09T16:00:00Z' }, { start: end, end }]) {
      await expect(readWork(service(g.service), g, args, ask)).rejects.toThrow();
    }
    expect(ask).not.toHaveBeenCalled();
    expect(JSON.parse(await readWork(service(g.service), g, { start, end }, ask))).toEqual({
      busy: [{ start: '2026-05-01T13:00:00.000Z', end: '2026-05-01T16:00:00.000Z' }],
    });
    expect(JSON.parse(String(ask.mock.calls[0]?.[1]?.body)).items).toEqual([{ id: 'primary' }]);
  });
  it('excludes cancelled and free events and refuses partial Outlook results', async () => {
    const g = grant('outlook-calendar');
    const event = { start: { dateTime: start.slice(0, -1), timeZone: 'UTC' },
      end: { dateTime: end.slice(0, -1), timeZone: 'UTC' }, subject: 'private', showAs: 'busy' };
    const ask = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json({ value: [event] }))
      .mockResolvedValueOnce(Response.json({ value: [{ ...event, showAs: 'free' }, { ...event, isCancelled: true }] }))
      .mockResolvedValueOnce(Response.json({ value: [], '@odata.nextLink': 'https://example.org' }));
    const result = await readWork(service(g.service), g, { start, end }, ask);
    expect(result).not.toContain('private');
    expect(JSON.parse(result).busy).toHaveLength(1);
    expect(new URL(String(ask.mock.calls[0]?.[0])).searchParams.get('$select')).toBe('start,end,showAs,isCancelled');
    expect(JSON.parse(await readWork(service(g.service), g, { start, end }, ask)).busy).toEqual([]);
    await expect(readWork(service(g.service), g, { start, end }, ask)).rejects.toThrow();
  });
});
