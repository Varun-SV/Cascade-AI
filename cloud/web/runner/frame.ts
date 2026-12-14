// The runner page (served on a site of its own: cloud/server/src/runner.ts), framed by
// the app. It holds no credential and reaches nothing but its own static files (its
// CSP). It waits for one hello: from the app's origin, from its parent window, carrying
// one port. Then it runs Python in a worker and relays, over that port, only what
// runnerProtocol.ts parses, in both directions. Anything else is dropped.

import { PYTHON_SANDBOX_TOOLS } from '../src/sandbox/tools.js';
import { RUNNER_PROTOCOL, isRunnerHello, parseAppToRunner, parseRunnerToApp, replyId } from '../src/sandbox/runnerProtocol.js';

const appOrigin = document.querySelector<HTMLMetaElement>('meta[name="cascade-app-origin"]')?.content ?? '';
const tools = PYTHON_SANDBOX_TOOLS.map((t) => t.name);
let taken = false;

function start(port: MessagePort): void {
  const worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
  let booted = false;
  worker.onmessage = (e: MessageEvent) => {
    const m = parseRunnerToApp(e.data);
    if (!m) {
      // A reply the bridge cannot carry (too large, or malformed) fails its own call now.
      const id = replyId(e.data);
      if (id) port.postMessage({ type: 'failed', id, error: 'The sandbox\'s reply was too large or malformed to pass on. Its files are unchanged.' });
      return;
    }
    if (m.type === 'ready' || m.type === 'stopped') return;
    if (m.type === 'booted') booted = true;
    if (m.type === 'read') port.postMessage(m, [m.bytes.buffer]);
    else port.postMessage(m);
  };
  worker.onerror = (e) => {
    e.preventDefault?.();
    const error = 'The Python sandbox stopped unexpectedly.';
    port.postMessage(booted ? { type: 'stopped', error } : { type: 'boot-failed', error });
    worker.terminate();
  };
  port.onmessage = (e: MessageEvent) => {
    const m = parseAppToRunner(e.data, tools);
    if (m) worker.postMessage(m);
  };
  port.postMessage({ type: 'ready', protocol: RUNNER_PROTOCOL });
}

window.addEventListener('message', (e: MessageEvent) => {
  if (taken || !appOrigin || e.origin !== appOrigin || e.source !== window.parent || window.parent === window) return;
  if (!isRunnerHello(e.data) || e.ports.length !== 1) return;
  taken = true;
  start(e.ports[0]!);
});
