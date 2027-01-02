import { proxyFetch } from '../utils/proxy.js';
import type { WorkApp } from './catalog.js';
import type { WorkGrant } from './oauth.js';

const MAX_BYTES = 256 * 1024;
const GRAPH = 'https://graph.microsoft.com/v1.0/me/drive';
const DRIVE = 'https://www.googleapis.com/drive/v3/files';
const invalid = () => new Error('Could not read the selected item. Check access, type and size (256 KiB max).');
const unavailable = () => new Error('Could not verify availability. Try a shorter time range or reconnect.');
const unsupported = () => new Error('Select a single text file or Google Doc.');
const segment = (id: string) => {
  if (typeof id !== 'string' || !/^[a-z0-9_!-]{1,256}$/i.test(id)) throw unsupported();
  return encodeURIComponent(id);
};

async function bounded(r: Response): Promise<string> {
  if (!r.ok || !r.body || Number(r.headers.get('content-length')) > MAX_BYTES) {
    await r.body?.cancel();
    throw invalid();
  }
  const reader = r.body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let size = 0, text = '';
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > MAX_BYTES) throw invalid();
      text += decoder.decode(value, { stream: true });
    }
    text += decoder.decode();
    if (text.includes('\0')) throw invalid();
    return text;
  } finally { await reader.cancel().catch(() => {}); }
}

function auth(g: WorkGrant): RequestInit {
  return { headers: { Authorization: 'Bearer ' + g.access }, redirect: 'error', signal: AbortSignal.timeout(20_000) };
}
type Item = {
  id?: string; name?: string; mimeType?: string; size?: number | string;
  file?: { mimeType?: string }; parentReference?: { driveId?: string }; remoteItem?: unknown;
  deleted?: unknown; trashed?: boolean; folder?: unknown; shortcutDetails?: unknown;
};
function selected(g: WorkGrant, item: Item): NonNullable<WorkGrant['file']> {
  const ms = g.service === 'onedrive';
  const mime = (ms ? item.file?.mimeType : item.mimeType)?.split(';')[0]?.toLowerCase();
  const doc = !ms && mime === 'application/vnd.google-apps.document';
  const drive = item.parentReference?.driveId;
  if (!item.id || !item.name || !mime || item.trashed || item.deleted || item.remoteItem || item.folder ||
    item.shortcutDetails || (ms && !drive) || (!doc && (!/^(?:text\/|application\/(?:json|xml|javascript)$)/.test(mime)
      || Number(item.size) > MAX_BYTES))) throw unsupported();
  segment(item.id);
  return { id: item.id, drive, name: item.name.slice(0, 255), format: doc ? 'doc' : 'text' };
}
export async function selectWorkFile(g: WorkGrant, id: string, ask: typeof fetch = proxyFetch) {
  if (g.service !== 'google-drive' && g.service !== 'onedrive') throw unsupported();
  const url = g.service === 'google-drive'
    ? DRIVE + '/' + segment(id) + '?fields=id,name,mimeType,size,trashed,shortcutDetails'
    : GRAPH + '/items/' + segment(id) + '?$select=id,name,file,folder,remoteItem,size,deleted,parentReference';
  const item = JSON.parse(await bounded(await ask(url, auth(g)))) as Item;
  if (item.id !== id) throw unsupported();
  return selected(g, item);
}

export type DriveFolder = { id?: string; name: string; cursor?: string };
export type DriveChoice = { name: string; file: string } | { name: string; folder: DriveFolder };

export async function oneDriveChoices(g: WorkGrant, folder: DriveFolder, ask: typeof fetch = proxyFetch) {
  if (g.service !== 'onedrive') throw unsupported();
  const path = folder.id ? '/items/' + segment(folder.id) : '/root';
  const query = new URLSearchParams({ '$select': 'id,name,file,folder,remoteItem,size,deleted,parentReference', '$top': '100' });
  if (folder.cursor) query.set('$skiptoken', folder.cursor);
  const url = GRAPH + path + '/children?' + query.toString();
  const page = JSON.parse(await bounded(await ask(url, auth(g)))) as { value: Item[]; '@odata.nextLink'?: string };
  const choices: DriveChoice[] = [];
  if (folder.id || folder.cursor) choices.push({ name: 'Back to OneDrive', folder: { name: 'OneDrive' } });
  for (const item of page.value) {
    if (!item.id || !item.name || item.deleted || item.remoteItem) continue;
    try {
      if (item.folder && !item.file) {
        segment(item.id);
        choices.push({ name: 'Open folder · ' + item.name, folder: { id: item.id, name: item.name } });
      } else {
        const file = selected(g, item);
        choices.push({ name: file.name, file: file.id });
      }
    } catch { /* unsupported file */ }
  }
  // Take only the opaque continuation token. Never send credentials to a returned URL.
  if (page['@odata.nextLink']) {
    const params = new URL(page['@odata.nextLink']).searchParams;
    const cursor = params.get('$skiptoken') ?? params.get('$skipToken');
    if (cursor && cursor.length <= 8192) choices.push({ name: 'Next page', folder: { ...folder, cursor } });
  }
  return choices;
}

async function fileText(g: WorkGrant, ask: typeof fetch) {
  if (!g.file) throw invalid();
  const f = await selectWorkFile(g, g.file.id, ask);
  if (f.drive !== g.file.drive || f.format !== g.file.format) throw invalid();
  const id = segment(f.id);
  if (g.service === 'google-drive') {
    const suffix = f.format === 'doc' ? '/export?mimeType=text%2Fplain' : '?alt=media';
    return bounded(await ask(DRIVE + '/' + id + suffix, auth(g)));
  }
  const r = await ask(GRAPH + '/items/' + id + '/content', { ...auth(g), redirect: 'manual' });
  if (r.status !== 302) return bounded(r);
  await r.body?.cancel();
  const url = new URL(r.headers.get('location') ?? '');
  if (url.protocol !== 'https:' || url.port || url.username || url.password ||
    !/\.(?:sharepoint\.com|files\.1drv\.com|storage\.live\.com|onedrive\.com)$/i.test(url.hostname)) throw invalid();
  // OneDrive supplies a short-lived signed download URL. Never forward the Graph token.
  return bounded(await ask(url.href, { redirect: 'error', signal: AbortSignal.timeout(20_000) }));
}

function utc(value: unknown, graph = false) {
  if (typeof value !== 'string') throw unavailable();
  const raw = graph && !value.endsWith('Z') ? value + 'Z' : value;
  if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,7})?Z$/.test(raw)) throw unavailable();
  const n = Date.parse(raw);
  if (!Number.isFinite(n) || new Date(n).toISOString().slice(0, 19) !== raw.slice(0, 19)) throw unavailable();
  return n;
}
type Times = { start: string; end: string };
type Event = {
  start: { dateTime: string; timeZone: string }; end: { dateTime: string; timeZone: string };
  showAs: string; isCancelled: boolean;
};
async function availability(g: WorkGrant, from: number, to: number, ask: typeof fetch) {
  const start = new Date(from).toISOString(), end = new Date(to).toISOString();
  const slots: [number, number][] = [];
  const request = auth(g);
  if (g.service === 'google-calendar') {
    const result = await ask('https://www.googleapis.com/calendar/v3/freeBusy', {
      ...request, method: 'POST', headers: { ...request.headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ timeMin: start, timeMax: end, timeZone: 'UTC', items: [{ id: 'primary' }] }),
    });
    const data = JSON.parse(await bounded(result)) as { calendars: Record<string, { errors?: unknown[]; busy: Times[] }> };
    const calendar = data.calendars.primary;
    if (!calendar || calendar.errors?.length || !Array.isArray(calendar.busy)) throw unavailable();
    for (const slot of calendar.busy) slots.push([utc(slot.start), utc(slot.end)]);
  } else {
    const query = new URLSearchParams({ startDateTime: start, endDateTime: end,
      '$select': 'start,end,showAs,isCancelled', '$top': '500' });
    const result = await ask('https://graph.microsoft.com/v1.0/me/calendarView?' + query.toString(), {
      ...request, headers: { ...request.headers, Prefer: 'outlook.timezone="UTC"' },
    });
    const data = JSON.parse(await bounded(result)) as { value: Event[]; '@odata.nextLink'?: string };
    if (data['@odata.nextLink'] || !Array.isArray(data.value)) throw unavailable();
    for (const event of data.value) {
      if (event.isCancelled || event.showAs === 'free') continue;
      if (event.start.timeZone !== 'UTC' || event.end.timeZone !== 'UTC') throw unavailable();
      slots.push([utc(event.start.dateTime, true), utc(event.end.dateTime, true)]);
    }
  }
  const merged: [number, number][] = [];
  for (const [a, b] of slots.sort((x, y) => x[0] - y[0])) {
    if (a >= b) throw unavailable();
    if (b <= from || a >= to) continue;
    const last = merged.at(-1);
    if (last && a <= last[1]) last[1] = Math.max(last[1], Math.min(b, to));
    else merged.push([Math.max(a, from), Math.min(b, to)]);
  }
  return JSON.stringify({ busy: merged.map(([a, b]) => ({ start: new Date(a).toISOString(), end: new Date(b).toISOString() })) });
}

export function workSchema(service: WorkApp) {
  const field = { type: 'string', description: 'UTC timestamp, e.g. 2026-09-01T12:00:00Z' };
  return { type: 'object', additionalProperties: false,
    ...(service.kind === 'file' ? { properties: {} } : { properties: { start: field, end: field }, required: ['start', 'end'] }) };
}

export async function readWork(service: WorkApp, grant: WorkGrant, args: Record<string, unknown>, ask: typeof fetch = proxyFetch) {
  if (service.id !== grant.service || !args || Array.isArray(args) || typeof args !== 'object' || !grant.access) throw invalid();
  const keys = Object.keys(args);
  if (service.kind === 'file') {
    if (keys.length) throw new Error('Only the selected file can be read. No arguments are accepted.');
    try { return await fileText(grant, ask); } catch { throw invalid(); }
  }
  if (keys.sort().join(',') !== 'end,start') throw unavailable();
  const start = utc(args.start), end = utc(args.end);
  if (end <= start || end - start > 7 * 86_400_000) throw new Error('Use a positive range up to seven days.');
  try { return await availability(grant, start, end, ask); } catch { throw unavailable(); }
}
