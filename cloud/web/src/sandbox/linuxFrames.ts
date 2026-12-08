// The lines the Linux VM's worker sends on the VM's serial port (linuxWorker.ts, vm/agent.py):
// base64 of the UTF-8 JSON request. The serial port drops data on long lines (measured: a
// ~117 KB line arrives, a ~175 KB one does not), so every line is held to MAX_FRAME, by its
// final encoded length, and a file too large for one line is sent in pieces that fit.

/** The longest line sent to the VM, in characters of the final base64 frame. */
export const MAX_FRAME = 96 * 1024;

/** base64 of bytes, in chunks: a spread of a large file's bytes overflows the call stack. */
export function toBase64(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 0x8000) out += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(out);
}

/** The line for one request, as sent (without its newline). */
export function frameOf(id: string, tool: string, input: unknown): string {
  return toBase64(new TextEncoder().encode(JSON.stringify({ id, tool, input })));
}

/** The longest an id gets (`w` and a counter): the budget assumes it, so no piece goes over. */
const ID_BUDGET = 'w9999999999';

/**
 * The pieces a file_write is sent in when its own frame would be longer than MAX_FRAME:
 * the file's bytes (base64-decoded, or the text as UTF-8), cut so that each
 * _write_chunk frame, framing included, fits. Null when the write fits as it is.
 */
export function planWrite(input: Record<string, unknown>): { bytes: Uint8Array; pieces: Array<{ data: string; append: boolean }> } | null {
  if (frameOf(ID_BUDGET, 'file_write', input).length <= MAX_FRAME) return null;
  const content = typeof input['content'] === 'string' ? input['content'] : '';
  const bytes = input['encoding'] === 'base64'
    ? Uint8Array.from(atob(content), (c) => c.charCodeAt(0))
    : new TextEncoder().encode(content);
  // The JSON around a piece's data, in UTF-8 bytes; the path may be long or non-ASCII.
  const framing = new TextEncoder().encode(JSON.stringify({ id: ID_BUDGET, tool: '_write_chunk', input: { path: input['path'], data: '', append: true } })).length;
  // A frame is base64 of the JSON: 4 characters per 3 bytes. The data is base64 of the piece: 4 per 3 again.
  const jsonBudget = Math.floor(MAX_FRAME / 4) * 3 - framing;
  const step = Math.floor(jsonBudget / 4) * 3;
  if (step <= 0) throw new Error('The file path is too long to send to the Linux VM.');
  const pieces: Array<{ data: string; append: boolean }> = [];
  for (let at = 0; at === 0 || at < bytes.length; at += step) {
    pieces.push({ data: toBase64(bytes.subarray(at, at + step)), append: at > 0 });
  }
  return { bytes, pieces };
}
