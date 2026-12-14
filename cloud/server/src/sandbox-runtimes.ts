// Which sandboxes in the browser this server offers, and where the Python one runs.
//
//   BROWSER_SANDBOX=off   turns every sandbox in the browser off (the master switch).
//   PYTHON_SANDBOX=off    turns only Python off.
//   LINUX_SANDBOX=off     turns only the Linux VM off.
//
// Python also needs PYTHON_SANDBOX_ORIGIN: the origin of the runner page it runs in,
// which must be a different SITE from the app (not a subdomain of the app's own site),
// so that code run there has no cookie, storage or same-site request of the app's.
// Without a usable one Python is off: it is never run on the app's own origin.

import type { CloudEnv } from './env.js';

/**
 * Registrable parts shared by many owners (from the Public Suffix List). A site under
 * one of these is the label before it plus the suffix, so two Railway services are two
 * sites, as browsers treat them.
 */
const SHARED_SUFFIXES = [
  'up.railway.app', 'railway.app', 'onrender.com', 'fly.dev', 'vercel.app', 'netlify.app',
  'pages.dev', 'workers.dev', 'herokuapp.com', 'github.io', 'appspot.com', 'web.app', 'firebaseapp.com',
  'co.uk', 'org.uk', 'ac.uk', 'gov.uk', 'co.in', 'com.au', 'net.au', 'org.au', 'co.jp', 'co.nz', 'com.br',
];

/** The site (registrable domain) of a host name, as a browser groups cookies and same-site requests. */
export function siteOf(host: string): string {
  const h = host.toLowerCase().replace(/\.$/, '');
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(h) || h.includes(':') || !h.includes('.')) return h;
  const labels = h.split('.');
  if (labels.at(-1) === 'localhost') return 'localhost';
  for (const suffix of SHARED_SUFFIXES) {
    if (h === suffix) return h;
    if (h.endsWith(`.${suffix}`)) {
      const rest = h.slice(0, -suffix.length - 1).split('.');
      return `${rest.at(-1)}.${suffix}`;
    }
  }
  return labels.slice(-2).join('.');
}

function isLoopback(host: string): boolean {
  return host === 'localhost' || host === '127.0.0.1' || host === '[::1]';
}

/** Why `value` cannot be the Python runner's origin for an app at `appOrigin`, or null when it can. */
export function runnerOriginProblem(value: string | undefined, appOrigin: string): string | null {
  const raw = (value ?? '').trim();
  if (!raw) return 'PYTHON_SANDBOX_ORIGIN is not set';
  let url: URL;
  try { url = new URL(raw); } catch { return 'PYTHON_SANDBOX_ORIGIN is not a URL'; }
  if (url.origin !== raw.replace(/\/$/, '')) return 'PYTHON_SANDBOX_ORIGIN must be an origin only (scheme, host and port), with no path';
  let app: URL;
  try { app = new URL(appOrigin); } catch { return 'WEB_ORIGIN is not a URL'; }
  if (url.origin === app.origin) return 'PYTHON_SANDBOX_ORIGIN is the app\'s own origin';
  if (siteOf(url.hostname) === siteOf(app.hostname)) return 'PYTHON_SANDBOX_ORIGIN is on the app\'s own site; use a separate site';
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && isLoopback(url.hostname))) {
    return 'PYTHON_SANDBOX_ORIGIN must use https (http only on localhost or 127.0.0.1)';
  }
  return null;
}

export interface SandboxRuntimes {
  python: boolean;
  linux: boolean;
  /** The runner origin, only when Python is on. */
  pythonOrigin: string | null;
}

export function sandboxRuntimes(env: Pick<CloudEnv, 'BROWSER_SANDBOX' | 'PYTHON_SANDBOX' | 'LINUX_SANDBOX' | 'PYTHON_SANDBOX_ORIGIN' | 'WEB_ORIGIN'>): SandboxRuntimes {
  const master = env.BROWSER_SANDBOX !== false;
  const originOk = runnerOriginProblem(env.PYTHON_SANDBOX_ORIGIN, env.WEB_ORIGIN) === null;
  const python = master && env.PYTHON_SANDBOX !== false && originOk;
  return {
    python,
    linux: master && env.LINUX_SANDBOX !== false,
    pythonOrigin: python ? new URL(env.PYTHON_SANDBOX_ORIGIN!.trim()).origin : null,
  };
}
