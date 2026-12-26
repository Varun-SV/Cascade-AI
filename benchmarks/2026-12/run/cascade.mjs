// Cascade as somebody runs it in a folder, at its own choice of depth, with the one model for every
// agent. Whatever it asks for is allowed, as nobody is there to answer.
//
//   OPENAI_API_KEY=… node cascade.mjs <prompt.md> <model> <where the result goes>      (CASCADE=<a built checkout>)

import fs from 'node:fs';
import path from 'node:path';

// Added when this was published: outside a container it doesn't start.
if (!['/.dockerenv', '/run/.containerenv'].some((file) => fs.existsSync(file))) {
  console.error('It allows whatever Cascade asks for, so it only runs in a container of its own: start it with run.py.');
  process.exit(1);
}
const { Cascade, ConfigManager } = await import(path.resolve(process.env.CASCADE ?? '/cascade', 'dist/index.js'));
const [promptFile, model, resultFile] = process.argv.slice(2);
const cwd = process.cwd();
const started = Date.now();

const manager = new ConfigManager(cwd);
await manager.load();
const config = manager.getConfig();
const pinned = `openai:${model}`;
Object.assign(config, {
  providers: [{ type: 'openai', apiKey: process.env.OPENAI_API_KEY }],
  models: { ...config.models, t1: pinned, t2: pinned, t3: pinned },
  budget: { ...config.budget, maxTokensPerRun: 20_000_000 }, // so that no run is cut off halfway
});

const cascade = new Cascade(config, cwd);
await cascade.init();
let modelCalls = 0;
const router = cascade.getRouter();
const generate = router.generate.bind(router);
router.generate = (...asked) => { modelCalls++; return generate(...asked); };

let result;
try {
  const done = await cascade.run({ prompt: fs.readFileSync(promptFile, 'utf8'), workspacePath: cwd, approvalCallback: async () => ({ approved: true, always: true }) });
  result = { cost: done.usage.estimatedCostUsd, tokens: done.usage.totalTokens, ended: 'done', output: done.output };
} catch (e) { result = { ended: `error: ${e.message}` }; }
fs.writeFileSync(resultFile, JSON.stringify({ ...result, modelCalls, seconds: (Date.now() - started) / 1000 }));
process.exit(0);
