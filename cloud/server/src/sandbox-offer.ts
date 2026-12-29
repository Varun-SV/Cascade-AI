// ─────────────────────────────────────────────
//  Cascade Cloud — a sandbox that a run asks for
// ─────────────────────────────────────────────
//
//  "Auto", where a chat works: a run starts without a sandbox, and one small call says whether the
//  request needs something to be run (the SDK's `workspaceOffer`). Only then the tab shows what it
//  is for, with a button to turn it on. Without an answer, or with a no, the run goes on without:
//  a sandbox takes memory and a download, so it is never started unasked.

import { randomUUID } from 'node:crypto';
import type { RunWorkspace } from './workspace-relay.js';
import type { SandboxRuntime, SandboxTransport } from './browser-sandbox.js';

/** What each can do, for the call that decides which one a request needs. */
export const SANDBOX_CAN: Record<SandboxRuntime, string> = {
  python: 'Python 3 with numpy, pandas, scipy, matplotlib, Pillow and scikit-learn, and a small shell. For data, calculations, charts, pictures and files, and for trying code. No internet.',
  linux: 'a small Linux with bash, grep, sed, awk, find, tar, jq and Python 3 without extra packages. For shell scripts and command-line tools only, as it starts slowly. No internet.',
};

/** Someone who is not at their screen gets the answer that can be given without it. */
const ANSWER_LIMIT_MS = 180_000;

export type OfferOutcome = 'on' | 'off' | 'timeout' | 'stopped';

/** Asks in the tab whether to turn it on, and says there what became of the question. */
export function offerSandbox(
  transport: SandboxTransport,
  about: { conversationId: string; runId?: string; runtime: SandboxRuntime; why: string },
  opts: { signal?: AbortSignal; limitMs?: number } = {},
): Promise<OfferOutcome> {
  const requestId = randomUUID();
  return new Promise((resolve) => {
    const end = (outcome: OfferOutcome) => {
      clearTimeout(timer);
      transport.off('sandbox:answer', onAnswer);
      opts.signal?.removeEventListener('abort', onAbort);
      transport.emit('sandbox:offer-closed', { conversationId: about.conversationId, runId: about.runId, requestId, outcome });
      resolve(outcome);
    };
    // By its id: one socket carries the answers for every run on it.
    const onAnswer = (msg: unknown) => {
      const m = msg as { requestId?: unknown; on?: unknown } | null;
      if (m?.requestId === requestId && typeof m.on === 'boolean') end(m.on ? 'on' : 'off');
    };
    const onAbort = () => end('stopped');
    const timer = setTimeout(() => end('timeout'), opts.limitMs ?? ANSWER_LIMIT_MS);
    timer.unref?.();
    transport.on('sandbox:answer', onAnswer);
    opts.signal?.addEventListener('abort', onAbort, { once: true });
    if (opts.signal?.aborted) { onAbort(); return; }
    transport.emit('sandbox:offer', { ...about, requestId });
  });
}

/** Files whose text is the file. Of any other, what goes in the sandbox is the text that was read from it. */
const TEXT_FILE = /\.(?:txt|md|markdown|csv|tsv|json|jsonl|ya?ml|xml|html?|css|log|ini|toml|sql|sh|py|js|jsx|ts|tsx|java|c|h|cpp|go|rs|rb|php|r)$/i;
/** What one file_write takes, with room for the rest of the call (the workspace protocol's 2 MB). */
const MAX_FILE_CHARS = 1_900_000;

/**
 * Puts the documents the user attached where the code can open them, as `attached/<name>`, and
 * returns the paths. The request has their text already, but a run that is to work through a list
 * would have to type all of it out again. One that doesn't fit, or that the tab refuses, is left out.
 */
export async function putDocuments(remote: Pick<RunWorkspace['remote'], 'request'>, docs: ReadonlyArray<{ filename: string; text: string }>): Promise<string[]> {
  const put: string[] = [];
  for (const doc of docs) {
    const base = (doc.filename.split(/[\\/]/).pop() ?? '').replace(/[^\p{L}\p{N}._ -]+/gu, '-').replace(/^[-. ]+/, '').slice(0, 100) || 'document';
    let name = TEXT_FILE.test(base) ? base : `${base}.txt`;
    for (let n = 2; put.includes(`attached/${name}`); n++) name = name.replace(/(?: \(\d+\))?(\.[^.]+)$/, ` (${n})$1`);
    if (Buffer.byteLength(doc.text) > MAX_FILE_CHARS) continue;
    try {
      await remote.request('file_write', { path: `attached/${name}`, content: doc.text });
      put.push(`attached/${name}`);
    } catch { /* the run has the text in its request */ }
  }
  return put;
}
