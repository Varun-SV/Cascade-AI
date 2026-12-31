// ─────────────────────────────────────────────
//  Cascade Cloud — a sandbox that a run asks for
// ─────────────────────────────────────────────
//
//  "Auto", where a chat works: a run starts without a sandbox, and one small call says whether the
//  request needs something to be run (the SDK's `workspaceOffer`). Only then the tab shows what it
//  is for, with a button to turn it on. Without an answer, or with a no, the run goes on without:
//  a sandbox takes memory and a download, so it is never started unasked.

import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import { GIVEN_DIRS } from '#cascade-ai';
import { isPlaintextMime } from './documents.js';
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
      // With what it was about: a page that has reloaded meanwhile never saw the question.
      transport.emit('sandbox:offer-closed', { ...about, requestId, outcome });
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

/** What one file_write takes, with room for the rest of the call (the workspace protocol's 2 MB): bytes go as base64. */
const MAX_WRITE_CHARS = 1_900_000;
/** What a sandbox says of a file that is not there. Anything else it says of a path means that the path is taken. */
const NOT_THERE = /no such file|not found|does not exist|ENOENT|FileNotFoundError/i;
/** So many files of one name are looked past before a document is left out. */
const MAX_SAME_NAME = 50;

/** A document as it was uploaded (`path`), and the text that was read from it. */
export interface AttachedDocument { filename: string; mime: string; path: string; text: string }

/**
 * Puts the documents the user attached where the code can open them, as `attached/<name>`, and
 * returns the paths. The request has their text already, but a run that is to work through a list
 * would have to type all of it out again. One that doesn't fit, or that the tab refuses, is left out.
 *
 * A text file is the file, byte by byte: what the request has of it is tidied up, and blank lines in a
 * CSV can be part of a value. Of a PDF or a Word file it is the text that was read from it.
 *
 * Never over a file that is there: a chat keeps its sandbox, so last month's `sales.csv`, or what a run
 * has made of it since, may still be in it. The new one is `sales (2).csv` then.
 */
export async function putDocuments(remote: Pick<RunWorkspace['remote'], 'request'>, docs: readonly AttachedDocument[], signal?: AbortSignal): Promise<string[]> {
  const isFree = async (path: string): Promise<boolean> => {
    try {
      await remote.request('file_read', { path, limit: 1 }, signal);
      return false;
    } catch (e) {
      return NOT_THERE.test(e instanceof Error ? e.message : String(e));
    }
  };
  const put: string[] = [];
  for (const doc of docs) {
    const plain = isPlaintextMime(doc.mime);
    const base = (doc.filename.split(/[\\/]/).pop() ?? '').replace(/[^\p{L}\p{N}._ -]+/gu, '-').replace(/^[-. ]+/, '').slice(0, 100) || 'document';
    const [, stem, ext] = /^(.+?)(\.[^.]*)?$/.exec(plain && base.includes('.') ? base : `${base}.txt`)!;
    try {
      const content = (plain ? await fs.readFile(doc.path) : Buffer.from(doc.text)).toString('base64');
      if (content.length > MAX_WRITE_CHARS) continue;
      let path: string | undefined;
      for (let n = 1; n <= MAX_SAME_NAME && !path && !signal?.aborted; n++) {
        const candidate = `${GIVEN_DIRS.documents}/${stem}${n > 1 ? ` (${n})` : ''}${ext ?? ''}`;
        if (await isFree(candidate)) path = candidate;
      }
      if (signal?.aborted) return put; // The run is over: nothing waits for a tab that may not answer.
      if (!path) continue;
      await remote.request('file_write', { path, content, encoding: 'base64' }, signal);
      put.push(path);
    } catch { /* the run has the text in its request */ }
  }
  return put;
}
