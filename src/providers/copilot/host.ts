// The one Copilot runtime of a Cascade process. It is started when it is first asked for, and
// everybody's conversations go through it, each with its owner's own sign-in. It runs in a mode in
// which it has no tools, no memory and no files of its own ("empty"), in a folder that is made for
// it and gone after it.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { proxyEnvironment } from '../../utils/proxy.js';
import { loadCopilotKit } from './kit.js';
import type { CopilotClient, CopilotKit } from './kit-types.js';

/** What the runtime gets from Cascade's environment, beside the proxy to go through. Never a key, or another GitHub sign-in. */
const HANDED_ON = ['PATH', 'NODE_EXTRA_CA_CERTS', 'SSL_CERT_FILE', 'SSL_CERT_DIR', 'LANG', 'SystemRoot', 'windir', 'ComSpec'];

/** So long after the last use the runtime goes on, some 120 MB of memory, in case it is needed again. */
const IDLE_MS = 10 * 60_000;

export interface CopilotHostDeps { load?: () => Promise<CopilotKit>; env?: NodeJS.ProcessEnv }

/** One start of the runtime. Its folder goes with it, and only with it: another may have been started already. */
interface Runtime { client: Promise<CopilotClient>; clear: () => void; proxy: string }

export class CopilotHost {
  private running: Runtime | undefined;
  private users = 0;
  private idle: NodeJS.Timeout | undefined;

  constructor(private readonly deps: CopilotHostDeps = {}) {}

  /** Runs with the runtime, which stays at least until this is done. */
  async use<T>(work: (client: CopilotClient) => Promise<T>): Promise<T> {
    this.users++;
    clearTimeout(this.idle);
    try { return await work(await this.client()); } finally {
      if (--this.users === 0) { this.idle = setTimeout(() => { if (this.users === 0) void this.stop(); }, IDLE_MS); this.idle.unref(); }
    }
  }

  private client(): Promise<CopilotClient> {
    const proxy = proxyEnvironment(this.deps.env ?? process.env);
    // It only learns of a proxy when it starts. Where that has changed, and nobody else is at it, it starts anew.
    if (this.running && this.running.proxy !== JSON.stringify(proxy) && this.users <= 1) void this.stop();
    if (this.running) return this.running.client;
    let folder: string | undefined;
    const clear = (): void => {
      process.removeListener('exit', clear);
      if (folder) try { fs.rmSync(folder, { recursive: true, force: true }); } catch { /* the system clears its temporary folder */ }
    };
    const client = this.start(proxy, () => {
      process.once('exit', clear);
      return (folder = fs.mkdtempSync(path.join(os.tmpdir(), 'cascade-copilot-')));
    });
    const one = this.running = { client, clear, proxy: JSON.stringify(proxy) };
    client.catch(() => { if (this.running === one) this.running = undefined; clear(); });
    return client;
  }

  private async start(proxy: Record<string, string>, makeFolder: () => string): Promise<CopilotClient> {
    const { CopilotClient: Client, RuntimeConnection } = await (this.deps.load ?? loadCopilotKit)();
    const folder = makeFolder();
    const from = this.deps.env ?? process.env;
    const env: Record<string, string | undefined> = { ...proxy, COPILOT_TELEMETRY_DISABLED: 'true', HOME: folder, USERPROFILE: folder, TMPDIR: folder, TEMP: folder, TMP: folder };
    for (const name of HANDED_ON) if (from[name] !== undefined) env[name] = from[name];
    const client = new Client({
      mode: 'empty',
      runtime: RuntimeConnection.forSpawnedStdio({ baseDirectory: folder, workingDirectory: folder, env, sessionIdleTimeoutSeconds: 1_800 }),
      github: { useLoggedInUser: false },
      observability: { logLevel: 'none' },
    });
    await client.start();
    return client;
  }

  /** The runtime is gone, or no longer answers: the next request starts another. */
  async restart(gone: CopilotClient): Promise<void> {
    const one = this.running;
    if (await one?.client.catch(() => undefined) !== gone || this.running !== one) return;
    this.running = undefined;
    await gone.forceStop().catch(() => {});
    one!.clear();
  }

  async stop(): Promise<void> {
    clearTimeout(this.idle);
    const one = this.running;
    this.running = undefined;
    const client = await one?.client.catch(() => undefined);
    await client?.stop().catch(() => client.forceStop().catch(() => {}));
    one?.clear();
  }
}

let shared: CopilotHost | undefined;
export const copilotHost = (): CopilotHost => (shared ??= new CopilotHost());
