/// <reference lib="webworker" />
// The Linux VM sandbox's worker: v86 (an x86 emulator in WebAssembly) running a small
// Alpine Linux (vm/ in the repository), off the page's thread. The VM's only program is
// vm/agent.py on its serial port: one base64 JSON line per request, and one STX-marked
// line per answer. This worker speaks the same messages to the page as the Python
// sandbox's (runner/worker.ts), so sandbox.ts drives both.

import { V86 } from 'v86';
import { MAX_FRAME, frameOf, planWrite } from './linuxFrames.js';

interface VmImage { wasm: string; bios: string; vgaBios: string; bzimage: string; initrd: string }

type Inbound =
  | { type: 'boot'; image: VmImage; memoryMB: number }
  | { type: 'call'; id: string; tool: string; input: string }
  | { type: 'files'; id: string }
  | { type: 'read'; id: string; path: string };

interface AgentReply { id?: string; ok?: boolean; output?: string; error?: string; ready?: boolean }

const scope = self as unknown as DedicatedWorkerGlobalScope;
/** Quiet, on the VGA console: the serial port is the agent's alone. */
const CMDLINE = 'console=tty0 quiet loglevel=0 rdinit=/init tsc=reliable mitigations=off random.trust_cpu=on';
const STX = '\x02';

let emulator: { serial0_send(s: string): void; add_listener(e: string, fn: (b: number) => void): void } | null = null;
const waiting = new Map<string, (reply: AgentReply) => void>();
let seq = 0;

function ask(tool: string, input: unknown): Promise<AgentReply> {
  if (!emulator) return Promise.reject(new Error('The VM is not running.'));
  const id = `w${++seq}`;
  const line = frameOf(id, tool, input);
  // A longer line loses data on the way in and the call never answers. file_write is split
  // into pieces before it gets here (planWrite), so this is any other tool's input.
  if (line.length > MAX_FRAME) {
    return Promise.resolve({ ok: false, error: `This input is too large to send to the Linux VM in one call (${Math.round(line.length / 1024)} KB encoded; the limit is ${MAX_FRAME / 1024} KB). Write the content to a file with file_write (large files are sent in pieces), then run or read it from there.` });
  }
  return new Promise((resolve) => {
    waiting.set(id, resolve);
    emulator!.serial0_send(`${line}\n`);
  });
}


/** base64 of UTF-8 text, both ways: the agent's lines are UTF-8 JSON. */
function decodeLine(b64: string): AgentReply {
  const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
  return JSON.parse(new TextDecoder().decode(bytes)) as AgentReply;
}

function boot(image: VmImage, memoryMB: number): Promise<void> {
  return new Promise((resolve, reject) => {
    let line = '';
    const vm = new V86({
      wasm_path: image.wasm,
      memory_size: memoryMB * 1024 * 1024,
      vga_memory_size: 2 * 1024 * 1024,
      bios: { url: image.bios },
      vga_bios: { url: image.vgaBios },
      bzimage: { url: image.bzimage },
      initrd: { url: image.initrd },
      cmdline: CMDLINE,
      autostart: true,
      disable_keyboard: true,
      disable_mouse: true,
      disable_speaker: true,
    } as never) as unknown as NonNullable<typeof emulator>;
    vm.add_listener('serial0-output-byte', (byte: number) => {
      if (byte !== 10) { line += String.fromCharCode(byte); return; }
      const at = line.indexOf(STX);
      const payload = at >= 0 ? line.slice(at + 1).trim() : '';
      line = '';
      if (!payload) return;
      let reply: AgentReply;
      try { reply = decodeLine(payload); } catch { return; }
      if (reply.ready) { emulator = vm; resolve(); return; }
      if (reply.id) { waiting.get(reply.id)?.(reply); waiting.delete(reply.id); }
    });
    vm.add_listener('download-error' as never, (() => reject(new Error('The Linux VM image could not be downloaded.'))) as never);
  });
}

/**
 * A file_write too large for one line, sent as _write_chunk pieces that each fit
 * (linuxFrames.ts), with the answer file_write would give. Null when it fits as it is.
 */
async function chunkedWrite(input: Record<string, unknown>): Promise<AgentReply | null> {
  const plan = planWrite(input);
  if (!plan) return null;
  for (const piece of plan.pieces) {
    const r = await ask('_write_chunk', { path: input['path'], data: piece.data, append: piece.append });
    if (!r.ok) return r;
  }
  const content = typeof input['content'] === 'string' ? input['content'] : '';
  // Characters as Python counts them (vm/agent.py says the same for a write in one line): code points.
  const what = input['encoding'] === 'base64' ? `${plan.bytes.length} bytes` : `${[...content].length} characters`;
  return { ok: true, output: `Wrote ${what} to ${String(input['path'])}` };
}

scope.onmessage = async (event: MessageEvent<Inbound>) => {
  const msg = event.data;
  try {
    if (msg.type === 'boot') {
      await boot(msg.image, msg.memoryMB);
      scope.postMessage({ type: 'booted' });
      return;
    }
    if (msg.type === 'call') {
      const input = JSON.parse(msg.input) as Record<string, unknown>;
      const r = (msg.tool === 'file_write' ? await chunkedWrite(input) : null) ?? await ask(msg.tool, input);
      scope.postMessage({ type: 'result', id: msg.id, json: JSON.stringify(r.ok ? { ok: true, output: r.output ?? '' } : { ok: false, error: r.error ?? 'failed' }) });
    } else if (msg.type === 'files') {
      const r = await ask('_files', {});
      if (!r.ok) throw new Error(r.error ?? 'failed');
      scope.postMessage({ type: 'files', id: msg.id, json: r.output ?? '[]' });
    } else if (msg.type === 'read') {
      const r = await ask('_read', { path: msg.path });
      if (!r.ok) throw new Error(r.error ?? 'failed');
      const bytes = Uint8Array.from(atob(r.output ?? ''), (c) => c.charCodeAt(0));
      scope.postMessage({ type: 'read', id: msg.id, bytes }, [bytes.buffer]);
    }
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err);
    scope.postMessage(msg.type === 'boot' ? { type: 'boot-failed', error } : { type: 'failed', id: (msg as { id?: string }).id, error });
  }
};
