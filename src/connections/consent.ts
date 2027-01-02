import { randomBytes } from 'node:crypto';
import { proxyFetch } from '../utils/proxy.js';
import { beginWork, finishWork, type WorkClient, type WorkGrant } from './oauth.js';
import { oneDriveChoices, selectWorkFile, type DriveChoice, type DriveFolder } from './read.js';
import type { WorkService } from './catalog.js';

export const WORK_CALLBACK = '/auth/work/callback';
const random = () => randomBytes(32).toString('base64url');
const html = (raw: string) => raw.replaceAll('&', '&amp;').replaceAll('<', '&lt;')
  .replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#39;');
const js = (raw: string) => JSON.stringify(raw).replaceAll('<', '\\u003c');
export type WorkPage = { headers: Record<string, string>; body: string };

export function workPage(title: string, content: string, nonce = random(), picker = false): WorkPage {
  const scripts = picker ? " https://apis.google.com https://www.gstatic.com" : '';
  const policy = "default-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'; " +
    "style-src 'unsafe-inline'; script-src 'nonce-" + nonce + "'" + scripts +
    (picker ? '; frame-src https://docs.google.com https://drive.google.com https://accounts.google.com; ' +
      'connect-src https://*.googleapis.com https://*.google.com; img-src https://*.gstatic.com data:' : '');
  // Same-origin form posts need an Origin header. Never forward the callback path or code.
  const headers = { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store',
    'Content-Security-Policy': policy, 'Referrer-Policy': 'origin', 'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY' };
  const body = '<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">' +
    '<title>Cascade AI · ' + html(title) + '</title><style>body{color-scheme:light dark;color:CanvasText;background:Canvas;' +
    'font:16px/1.55 system-ui;margin:0}main{width:min(90%,32rem);margin:12vh auto}h1{font-size:1.5rem}' +
    'select,input,button{font:inherit;max-width:100%;padding:.6rem;border-radius:.5rem}button{cursor:pointer}' +
    'label{display:grid;gap:.4rem;margin:1rem 0}</style><main><small>Cascade AI · Connections</small><h1>' +
    html(title) + '</h1>' + content + '</main></html>';
  return { headers, body };
}

// The Google Picker runs in a dedicated, non-cacheable callback document.
// It gets a short-lived Drive token only. Never interpolate a refresh token or client secret.
function filePage(g: WorkGrant, c: WorkClient, key: string, folder: DriveFolder, items: DriveChoice[]) {
  const nonce = random();
  const google = g.service === 'google-drive';
  let controls: string;
  if (google) {
    if (!c.pickerKey || !c.project) throw new Error('Picker registration is incomplete.');
    controls = '<input type="hidden" name="item" id="item"><button type="button" id="pick" disabled>Choose in Google Drive</button>' +
      '<script nonce="' + nonce + '" src="https://apis.google.com/js/api.js"></script><script nonce="' + nonce + '">' +
      'gapi.load("picker",function(){const b=document.getElementById("pick"); b.disabled=false;b.onclick=function(){' +
      'new google.picker.PickerBuilder().setAppId(' + js(c.project) + ').setDeveloperKey(' + js(c.pickerKey) + ')' +
      '.setOAuthToken(' + js(g.access) + ').addView(google.picker.ViewId.DOCS).setCallback(function(data){' +
      'if(data.action===google.picker.Action.PICKED && data.docs.length===1){' +
      'document.getElementById("item").value=data.docs[0].id;document.getElementById("choose").submit()}' +
      '}).build().setVisible(true)}})</script>';
  } else {
    controls = '<p><strong>' + html(folder.name) + '</strong></p><div style="display:grid;gap:.5rem">' +
      items.map((item, i) => '<button name="item" style="text-align:left;overflow-wrap:anywhere" value="' +
        i + '">' + ('file' in item ? 'Connect · ' : '') + html(item.name) + '</button>').join('') + '</div>';
    if (!items.some(i => 'file' in i)) controls += '<p>No supported text files on this page.</p>';
  }
  const form = '<p>Select one UTF-8 text file' + (google ? ' or Google Doc' : '') +
    ' up to 256 KiB. During a run its contents may go to the models you use. Reconnect to change files.</p>' +
    '<form method="post" id="choose" action="' + WORK_CALLBACK + '"><input type="hidden" name="choice" value="' +
    key + '">' + controls + '</form>';
  return workPage('Choose one file', form, nonce, google);
}

export interface ModelCheck { count: number; target: string; examples: string[] }
export function catalogSummary(result: ModelCheck): string {
  const examples = result.examples.length ? ' · ' + result.examples.join(', ') : '';
  return result.count + ' catalog entries on the first page' + examples +
    '. No generation or deployment test. No credentials saved.';
}
async function checkModels(g: WorkGrant, ask: typeof fetch): Promise<ModelCheck> {
  const google = g.service === 'gemini-oauth';
  const headers: Record<string, string> = { Authorization: 'Bearer ' + g.access };
  if (google) headers['x-goog-user-project'] = g.project!;
  const url = google ? 'https://generativelanguage.googleapis.com/v1beta/models?pageSize=100'
    : 'https://' + g.resource + '.openai.azure.com/openai/models?api-version=2024-10-21';
  const result = await ask(url, { headers, signal: AbortSignal.timeout(20_000), redirect: 'error' });
  if (!result.ok) throw new Error('Could not list models.');
  const data = await result.json() as { models?: unknown[]; data?: unknown[] };
  const models = google ? data.models : data.data;
  if (!Array.isArray(models)) throw new Error('Could not list models.');
  const examples = models.flatMap(item => {
    if (!item || typeof item !== 'object') return [];
    const label = google ? (item as { name?: unknown }).name : (item as { id?: unknown }).id;
    return typeof label === 'string' && /^[a-z0-9_./:-]{1,120}$/i.test(label) ? [label] : [];
  }).slice(0, 3);
  return { count: models.length, examples, target: google ? g.project! : g.resource! + ' (configured deployment ' + g.deployment + ')' };
}

export type WorkResult = { page: WorkPage } | { grant: WorkGrant } | { check: ModelCheck };

/** Keep the file-selection capability separate from OAuth state, single-use and short-lived. */
export class WorkConsent {
  readonly flow: ReturnType<typeof beginWork>;
  private pending?: { key: string; grant: WorkGrant; choices: DriveChoice[] };
  constructor(service: WorkService, client: WorkClient, redirect: string, private ask: typeof fetch = proxyFetch) {
    this.flow = beginWork(service, client, redirect);
  }

  async callback(code: string, state: string): Promise<WorkResult> {
    const grant = await finishWork(this.flow, code, state, this.ask);
    if (this.flow.service.kind === 'model') return { check: await checkModels(grant, this.ask) };
    if (this.flow.service.kind === 'calendar') return { grant };
    return this.show(grant, { name: 'OneDrive' });
  }

  private async show(grant: WorkGrant, folder: DriveFolder) {
    const key = random();
    const choices = grant.service === 'onedrive' ? await oneDriveChoices(grant, folder, this.ask) : [];
    const page = filePage(grant, this.flow.client, key, folder, choices);
    this.pending = { key, grant, choices };
    return { page };
  }

  matches(choice: string) { return !!choice && this.pending?.key === choice; }

  async choose(choice: string, item: string): Promise<{ grant: WorkGrant } | { page: WorkPage }> {
    if (!this.pending || !this.matches(choice) || Date.now() >= this.flow.until) throw new Error('Selection expired.');
    const { grant, choices } = this.pending;
    this.pending = undefined;
    if (grant.service === 'onedrive') {
      const option = /^\d{1,3}$/.test(item) ? choices[Number(item)] : undefined;
      if (!option) throw new Error('Invalid selection.');
      if ('folder' in option) return this.show(grant, option.folder);
      item = option.file;
    }
    return { grant: { ...grant, file: await selectWorkFile(grant, item, this.ask) } };
  }
}
