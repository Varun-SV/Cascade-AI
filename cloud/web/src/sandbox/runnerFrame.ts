// The app's end of the Python runner: a hidden iframe of the runner page, on a site of
// its own (PYTHON_SANDBOX_ORIGIN), that sandbox.ts drives as it would a worker.
//
// On the frame's load the app sends a hello to the runner's origin only, handing it one
// end of a MessageChannel; from then on the two speak over that port alone, each side
// taking only what runnerProtocol.ts parses. The runner says `ready`, and only then are
// the app's messages sent. No `ready` in time, or the frame loading a second time (its
// state is gone), and the sandbox fails: there is no other place Python runs.

import type { WorkerLike } from './sandbox.js';
import { PYTHON_SANDBOX_TOOLS } from './tools.js';
import { parseAppToRunner, parseRunnerToApp, replyId, runnerHello } from './runnerProtocol.js';

/** How long the runner page has to load and answer the hello. */
export const RUNNER_HANDSHAKE_MS = 30_000;

export const runnerPage = (origin: string) => `${origin}/runner.html`;

/** `value` as an origin the app can frame Python on, or null: another origin, http(s), with no path. */
export function runnerOrigin(value: string | null | undefined, appOrigin: string): string | null {
  if (!value) return null;
  let url: URL;
  try { url = new URL(value); } catch { return null; }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
  if (url.origin !== value.replace(/\/$/, '')) return null;
  if (url.origin === new URL(appOrigin).origin) return null;
  return url.origin;
}

const TOOL_NAMES = PYTHON_SANDBOX_TOOLS.map((t) => t.name);

export function makeRunnerWorker(origin: string, opts: { doc?: Document; handshakeMs?: number } = {}): WorkerLike {
  const doc = opts.doc ?? document;
  const handshakeMs = opts.handshakeMs ?? RUNNER_HANDSHAKE_MS;
  const frame = doc.createElement('iframe');
  // Scripts, and an origin of its own (the runner's, a different site): never the app's.
  frame.setAttribute('sandbox', 'allow-scripts allow-same-origin');
  frame.setAttribute('referrerpolicy', 'no-referrer');
  frame.setAttribute('aria-hidden', 'true');
  frame.setAttribute('tabindex', '-1');
  frame.title = 'Python sandbox';
  frame.style.cssText = 'position:absolute;width:0;height:0;border:0;visibility:hidden';
  frame.src = runnerPage(origin);

  const channel = new MessageChannel();
  const port = channel.port1;
  let ready = false;
  let loads = 0;
  let done = false;
  const queue: unknown[] = [];

  const runner: WorkerLike = {
    onmessage: null,
    onerror: null,
    postMessage(msg: unknown) {
      if (done) return;
      if (!parseAppToRunner(msg, TOOL_NAMES)) {
        const m = msg as { type?: unknown; path?: unknown };
        throw new Error(m?.type === 'read' && typeof m.path === 'string'
          ? `${m.path} cannot be downloaded: its name has characters the sandbox cannot pass on (a backslash, or a .. part). Rename it in the sandbox, then download it.`
          : 'Not a message for the Python runner.');
      }
      if (ready) port.postMessage(msg); else queue.push(msg);
    },
    terminate() { finish(); },
  };

  const deliver = (data: unknown) => runner.onmessage?.({ data } as MessageEvent);

  function finish() {
    if (done) return;
    done = true;
    clearTimeout(timer);
    port.onmessage = null;
    port.close();
    frame.remove();
  }

  /** Before boot the sandbox hears a boot failure; after, an error, as from a worker that died. */
  function fail(error: string) {
    if (done) return;
    const before = !booted;
    finish();
    if (before) deliver({ type: 'boot-failed', error });
    else runner.onerror?.(new Event('error'));
  }

  let booted = false;
  const timer = setTimeout(() => {
    if (!ready) fail('The Python sandbox did not answer. Its page could not be loaded from its own site.');
  }, handshakeMs);

  port.onmessage = (e: MessageEvent) => {
    if (done) return;
    const m = parseRunnerToApp(e.data);
    if (!m) {
      // A reply that does not parse fails its own call at once, when it names one, rather than
      // leaving it to time out (which restarts the sandbox and loses its files).
      const id = ready ? replyId(e.data) : null;
      if (id) deliver({ type: 'failed', id, error: 'The sandbox\'s reply was too large or malformed to use. Its files are unchanged.' });
      return;
    }
    if (m.type === 'ready') {
      if (ready) return;
      ready = true;
      clearTimeout(timer);
      for (const q of queue.splice(0)) port.postMessage(q);
      return;
    }
    if (!ready) return;
    if (m.type === 'stopped') { fail(m.error); return; }
    if (m.type === 'booted') booted = true;
    deliver(m);
  };

  frame.addEventListener('load', () => {
    if (done) return;
    loads += 1;
    if (loads > 1) { fail('The Python sandbox\'s page reloaded, so its files are gone.'); return; }
    frame.contentWindow?.postMessage(runnerHello(), origin, [channel.port2]);
  });
  port.start();
  doc.body.appendChild(frame);
  return runner;
}
