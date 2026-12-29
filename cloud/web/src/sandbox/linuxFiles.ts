// The files in the Linux VM, for the person's list and for saving them (linuxWorker.ts).
//
// The VM's agent has calls for this of its own (_files, _read in vm/agent.py), but they take
// whatever has a name for a file: a pipe nobody writes to is waited for until the host gives
// the VM up, and its other files go with it. So a script run in the VM looks first. It takes
// only ordinary files, opens them without waiting, and hands over one piece at a time: a
// large file at once would need several times its size of the VM's memory.

import { planWrite } from './linuxFrames.js';
import { MAX_FILE_BYTES, tooLargeToDownload } from './runnerProtocol.js';

/** The VM's agent, asked for one of its tools. */
export type AskAgent = (tool: string, input: unknown) => Promise<{ ok?: boolean | undefined; output?: string | undefined; error?: string | undefined }>;

/** As much of one file as goes over at a time. It takes about a second for each MB. */
const PIECE = 4 * 1024 * 1024;
/** Small files go over together: each run of the script takes half a second. */
const TOGETHER = 256 * 1024;

/**
 * Leaves its answer in a file of its own, for _read: what a tool prints is cut when it is long.
 * The first line says what follows. It starts in the home folder, whose modules are not to be loaded.
 */
const SCRIPT = `
import sys
sys.path[:1] = []
import json, os, stat, tempfile
home = os.getcwd()
def ordinary():
    for folder, inside, names in os.walk(home):
        inside.sort()
        for name in sorted(names):
            at = os.path.join(folder, name)
            try:
                about = os.stat(at)
            except OSError:
                continue
            if stat.S_ISREG(about.st_mode):
                yield os.path.relpath(at, home), about.st_size
def piece(path, start, most):
    with os.fdopen(os.open(path, os.O_RDONLY | os.O_NONBLOCK), "rb") as f:
        about = os.fstat(f.fileno())
        if not stat.S_ISREG(about.st_mode):
            raise OSError("it is not an ordinary file")
        f.seek(start)
        return f.read(most), about.st_size
def answer(said, parts=()):
    fd, name = tempfile.mkstemp(prefix="cascade-")
    with os.fdopen(fd, "wb") as f:
        f.write(json.dumps(said).encode() + b"\\n")
        for part in parts:
            f.write(part)
    print("HERE " + name)
try:
    if sys.argv[1] == "list":
        answer([{"path": p, "size": n} for p, n in sorted(ordinary())])
    else:
        path, start, most, together = sys.argv[2], int(sys.argv[3]), int(sys.argv[4]), int(sys.argv[5])
        data, size = piece(path, start, most)
        said, parts, room = [[path, size, len(data)]], [data], together - len(data)
        if start == 0 and len(data) == size:
            rest = [r for r in ordinary() if r[1] <= together]
            at = next((i for i, r in enumerate(rest) if r[0] == path), -1)
            for other, n in rest[at + 1:] + rest[:max(at, 0)]:
                if n > room:
                    break
                try:
                    data, size = piece(other, 0, n + 1)
                except OSError:
                    continue
                if len(data) == n == size:
                    said.append([other, n, n])
                    parts.append(data)
                    room -= n
        answer(said, parts)
except OSError as e:
    print("NOT " + (e.strerror or str(e)))
`;

export function filesInVm(ask: AskAgent): { list(): Promise<string>; read(path: string): Promise<Uint8Array>; forget(): void } {
  /** Those that came along with another one, until something runs again that may change them. */
  const along = new Map<string, Uint8Array<ArrayBuffer>>();

  const run = async (...args: string[]): Promise<{ said: unknown; rest: Uint8Array<ArrayBuffer> }> => {
    const ran = await ask('run_code', { language: 'python', code: SCRIPT, args });
    const out = ran.output ?? '';
    const name = /^(?:Stdout: )?HERE (\S+)$/m.exec(out)?.[1];
    if (!ran.ok || !name) throw new Error(/^(?:Stdout: )?NOT (.+)$/m.exec(out)?.[1] ?? ran.error ?? 'The Linux VM could not read its files.');
    const got = await ask('_read', { path: name });
    await ask('file_delete', { path: name });
    if (!got.ok) throw new Error(got.error ?? 'failed');
    const bytes = Uint8Array.from(atob(got.output ?? ''), (c) => c.charCodeAt(0));
    const end = bytes.indexOf(10);
    return { said: JSON.parse(new TextDecoder().decode(bytes.subarray(0, end))) as unknown, rest: bytes.slice(end + 1) };
  };

  return {
    list: async () => JSON.stringify((await run('list')).said),
    read: async (path) => {
      const had = along.get(path);
      // Given away with the answer, so it can be given once.
      if (had) { along.delete(path); return had; }
      const parts: Uint8Array[] = [];
      let at = 0;
      for (;;) {
        const { said, rest } = await run('piece', path, String(at), String(PIECE), String(TOGETHER));
        const all = said as Array<[string, number, number]>;
        const [, size, length] = all[0]!;
        if (size > MAX_FILE_BYTES) throw new Error(tooLargeToDownload(path, size));
        parts.push(rest.subarray(0, length));
        let from = length;
        for (const [other, , n] of all.slice(1)) { along.set(other, rest.slice(from, from + n)); from += n; }
        at += length;
        // Its end, or the end of what is taken of one that grows meanwhile.
        if (!length || at >= size || at >= MAX_FILE_BYTES) break;
      }
      const whole = new Uint8Array(at);
      let to = 0;
      for (const part of parts) { whole.set(part, to); to += part.length; }
      return whole;
    },
    forget: () => along.clear(),
  };
}

/** Puts a file that has come over whole in the place it is for, as one written there would be: through a link, and with who may open it. */
const PUT = `
import sys
sys.path[:1] = []
import os, shutil
part, to = sys.argv[1], os.path.realpath(sys.argv[2])
if os.path.exists(to):
    shutil.copymode(to, part)
os.replace(part, to)
`;

/**
 * A file_write too large for one line, sent as _write_chunk pieces that each fit (linuxFrames.ts), with
 * the answer file_write would give. Null when it fits as it is.
 *
 * The pieces go beside the file: one that does not arrive must leave what was there, not half of the new one.
 */
export async function writeInPieces(ask: AskAgent, input: Record<string, unknown>): Promise<Awaited<ReturnType<AskAgent>> | null> {
  // In the same folder, to take its place in one step, under a name that no file there has.
  const to = String(input['path']);
  const part = `${to.slice(0, to.lastIndexOf('/') + 1)}.cascade-${[...crypto.getRandomValues(new Uint8Array(12))].map((b) => b.toString(16).padStart(2, '0')).join('')}`;
  const plan = planWrite({ ...input, path: part });
  if (!plan) return null;
  const failed = async (why: string | undefined) => { await ask('file_delete', { path: part }); return { ok: false, error: why ?? 'failed' }; };
  for (const piece of plan.pieces) {
    const r = await ask('_write_chunk', { path: part, data: piece.data, append: piece.append });
    if (!r.ok) return failed(r.error);
  }
  const put = await ask('run_code', { language: 'python', code: PUT, args: [part, to] });
  if (!put.ok || !put.output?.startsWith('Execution successful')) return failed(put.error ?? put.output?.trim().split('\n').pop());
  const content = typeof input['content'] === 'string' ? input['content'] : '';
  // Characters as Python counts them (vm/agent.py says the same for a write in one line): code points.
  const what = input['encoding'] === 'base64' ? `${plan.bytes.length} bytes` : `${[...content].length} characters`;
  return { ok: true, output: `Wrote ${what} to ${to}` };
}
