// The model on its own: three tools in a plain loop on OpenAI's Responses API. No planner, no
// second worker, and nothing is asked again but when the API is busy.
//
//   OPENAI_API_KEY=… node alone.mjs <prompt.md> <model> <where the result goes>

import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

// Added when this was published: outside a container it doesn't start.
if (!['/.dockerenv', '/run/.containerenv'].some((file) => fs.existsSync(file))) {
  console.error('It runs whatever commands the model writes, so it only runs in a container of its own: start it with run.py.');
  process.exit(1);
}
const [promptFile, model, resultFile] = process.argv.slice(2);
const cwd = process.cwd();
const started = Date.now();
const PRICE = { input: 2 / 1e6, cached: 0.1 / 1e6, output: 10 / 1e6 }; // gpt-6.2-sol
const MOST_STEPS = 120;

const text = { type: 'string' };
const number = { type: 'integer' };
const tool = (name, description, properties, required) => ({ type: 'function', name, description, parameters: { type: 'object', properties, required } });
const tools = [
  tool('shell', 'Run a bash command in the working folder. Output is cut to the last 12,000 characters.', { command: text }, ['command']),
  tool('read_file', 'Read a text file.', { path: text, start: number, end: number }, ['path']),
  tool('write_file', 'Write a whole text file, making its folders.', { path: text, content: text }, ['path', 'content']),
];

const run = {
  shell: ({ command }) => new Promise((done) => {
    execFile('bash', ['-c', command], { cwd, timeout: 180_000, maxBuffer: 1 << 26 }, (error, out, err) => {
      done(`${out}${err}${error ? `\n[exit ${error.code ?? error.signal}]` : ''}`.slice(-12_000) || '(no output)');
    });
  }),
  read_file: ({ path: file, start = 1, end }) => fs.readFileSync(path.resolve(cwd, file), 'utf8').split('\n').slice(start - 1, end ?? start + 799).join('\n').slice(0, 60_000),
  write_file: ({ path: file, content }) => {
    const at = path.resolve(cwd, file);
    fs.mkdirSync(path.dirname(at), { recursive: true });
    fs.writeFileSync(at, content);
    return 'written';
  },
};

async function ask(body) {
  for (let tries = 0; ; tries++) {
    let status = 599;
    let why = '';
    try {
      const res = await fetch('https://api.openai.com/v1/responses', {
        method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${process.env.OPENAI_API_KEY}` },
        signal: AbortSignal.timeout(600_000), body: JSON.stringify(body),
      });
      status = res.status;
      if (res.ok) return await res.json();
      why = await res.text();
    } catch (e) { why = String(e.cause ?? e); }
    if (tries >= 5 || ![429, 500, 502, 503, 599].includes(status)) throw new Error(`${status} ${why.slice(0, 300)}`);
    await new Promise((done) => setTimeout(done, 2000 * 2 ** tries));
  }
}

// Eighteen of the 21 runs had "at work in a folder on a Linux machine" here, without the second sentence:
// see "What was corrected" in the README beside this folder.
const instructions = `You are an expert engineer and writer at work in the folder ${cwd} on a Linux machine. What you make belongs in that folder. `
  + 'Use the tools until the task is done and you have checked it, then reply with a short summary.';

let [cost, steps, tokens, ended, output, previous] = [0, 0, 0, 'done', '', undefined];
let input = [{ role: 'user', content: fs.readFileSync(promptFile, 'utf8') }];
try {
  for (;;) {
    if (steps >= MOST_STEPS) { ended = 'steps'; break; }
    const answer = await ask({ model, instructions, input, tools, ...(previous ? { previous_response_id: previous } : {}) });
    steps++;
    previous = answer.id;
    const { input_tokens: all, output_tokens: said, total_tokens: total, input_tokens_details: details } = answer.usage;
    const cached = details?.cached_tokens ?? 0;
    cost += (all - cached) * PRICE.input + cached * PRICE.cached + said * PRICE.output;
    tokens += total;
    const calls = answer.output.filter((one) => one.type === 'function_call');
    if (!calls.length) { output = answer.output.flatMap((one) => one.content ?? []).map((one) => one.text ?? '').join(''); break; }
    input = [];
    for (const call of calls) {
      let result;
      try { result = await run[call.name](JSON.parse(call.arguments)); } catch (e) { result = `Error: ${e.message}`; }
      input.push({ type: 'function_call_output', call_id: call.call_id, output: String(result) });
    }
  }
} catch (e) { ended = `error: ${e.message}`; }
fs.writeFileSync(resultFile, JSON.stringify({ cost, tokens, modelCalls: steps, ended, seconds: (Date.now() - started) / 1000, output }));
