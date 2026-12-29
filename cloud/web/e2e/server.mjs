// The built server for the end-to-end tests. It lets anybody in who types a name, so it is reachable from this
// computer alone, and its secret and its database are its own: made for one run and gone after it.
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const [port] = process.argv.slice(2);
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'cascade-e2e-'));
process.on('exit', () => fs.rmSync(data, { recursive: true, force: true }));
const { bootstrap } = await import('../../server/dist/index.js');

process.chdir(data); // away from any .env of a server somebody runs for themselves
Object.assign(process.env, {
  LISTEN_HOST: '127.0.0.1',
  PORT: port,
  WEB_ORIGIN: `http://127.0.0.1:${port}`,
  // The Python sandbox runs on a site of its own, which this server is, too, by another name.
  PYTHON_SANDBOX_ORIGIN: `http://localhost:${port}`,
  CLOUD_DEV_BYPASS: '1',
  SESSION_SECRET: randomBytes(32).toString('hex'),
  DATA_DIR: data,
});
const { shutdown } = bootstrap();
for (const signal of ['SIGTERM', 'SIGINT']) process.once(signal, () => { void shutdown(signal).finally(() => process.exit(0)); });
