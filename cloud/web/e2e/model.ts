import http from 'node:http';
import type { AddressInfo } from 'node:net';

export const PASS = JSON.stringify({ completeness: 'pass', correctness: 'pass', compliance: 'pass', notes: '' });
interface Call { name: string; args: object }
/** What it says, or the tool it calls, or several at once. */
export type Say = string | Call | Call[];

/**
 * A model on this computer: `answerTo` says what it answers to the last message, or which tool it calls.
 * `wait`: what an answer waits for, by the request.
 */
export function startModel(answerTo: (last: string, tools: string[], all: string) => Say, wait: (body: string) => Promise<void> | undefined = () => undefined): Promise<{ url: string; asked: string[]; bodies: string[]; close: () => Promise<void> }> {
  const asked: string[] = [];
  const bodies: string[] = [];
  const server = http.createServer((req, res) => {
    if (req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ data: [{ id: 'stub-model' }] }));
      return;
    }
    let body = '';
    req.on('data', (d) => { body += d; });
    req.on('end', async () => {
      bodies.push(body);
      await wait(body);
      const { messages, tools = [], stream } = JSON.parse(body) as { messages: Array<{ content: unknown }>; tools?: Array<{ function: { name: string } }>; stream?: boolean };
      const text = (c: unknown): string => (typeof c === 'string' ? c : Array.isArray(c) ? c.map((p: { text?: string }) => p.text ?? '').join('') : '');
      asked.push(text(messages.at(-1)!.content));
      const say = answerTo(text(messages.at(-1)!.content), tools.map((t) => t.function.name), messages.slice(1).map((m) => text(m.content)).join('\n'));
      const call = typeof say === 'string' ? undefined : [say].flat().map((one, index) => ({ index, id: `call_${asked.length}_${index}`, type: 'function', function: { name: one.name, arguments: JSON.stringify(one.args) } }));
      const message = typeof say === 'string' ? { content: say } : { content: null, tool_calls: call };
      const finish = call ? 'tool_calls' : 'stop';
      if (!stream) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ id: 'c', object: 'chat.completion', created: 1, model: 'stub-model', choices: [{ index: 0, message: { role: 'assistant', ...message }, finish_reason: finish }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } }));
        return;
      }
      const chunk = (delta: object, finish_reason: string | null = null) =>
        `data: ${JSON.stringify({ id: 'c', object: 'chat.completion.chunk', created: 1, model: 'stub-model', choices: [{ index: 0, delta, finish_reason }] })}\n\n`;
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.end(`${chunk(message)}${chunk({}, finish)}data: [DONE]\n\n`);
    });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve({
      url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`, asked, bodies, close: () => new Promise((r) => { server.close(() => r()); server.closeAllConnections(); }),
    }));
  });
}

