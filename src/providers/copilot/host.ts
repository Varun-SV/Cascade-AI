// The one Copilot runtime of a Cascade process. It is started when it is first asked for, and
// everybody's conversations go through it, each with its owner's own sign-in. It runs in a mode in
// which it has no tools, no memory and no files of its own ("empty"), in a folder that is made for
// it and gone after it.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadCopilotKit } from './kit.js';
import type { CopilotClient, CopilotKit } from './kit-types.js';

/** What the runtime gets from Cascade's environment: how to reach the network. Never a key, or another GitHub sign-in. */
const HANDED_ON = ['PATH', 'HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY', 'http_proxy', 'https_proxy', 'no_proxy', 'NODE_EXTRA_CA_CERTS', 'SSL_CERT_FILE', 'SSL_CERT_DIR', 'LANG', 'SystemRoot', 'windir', 'ComSpec'];

/** So long after the last use the runtime goes on, some 120 MB of memory, in case it is needed again. */
const IDLE_MS = 10 * 60_000;

export interface CopilotHostDeps { load?: () => Promise<CopilotKit>; env?: NodeJS.ProcessEnv }

export class CopilotHost {
  private running: Promise<CopilotClient> | undefined;
  private folder: string | undefined;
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
    return (this.running ??= this.start().catch((e: unknown) => { this.running = undefined; this.clear(); throw e; }));
  }

  private async start(): Promise<CopilotClient> {
    const { CopilotClient: Client, RuntimeConnection } = await (this.deps.load ?? loadCopilotKit)();
    const folder = this.folder = fs.mkdtempSync(path.join(os.tmpdir(), 'cascade-copilot-'));
    process.once('exit', this.clear);
    const from = this.deps.env ?? process.env;
    const env: Record<string, string | undefined> = { COPILOT_TELEMETRY_DISABLED: 'true', HOME: folder, USERPROFILE: folder, TMPDIR: folder, TEMP: folder, TMP: folder };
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
    if (await this.running?.catch(() => undefined) !== gone) return;
    this.running = undefined;
    await gone.forceStop().catch(() => {});
    this.clear();
  }

  async stop(): Promise<void> {
    clearTimeout(this.idle);
    const client = await this.running?.catch(() => undefined);
    this.running = undefined;
    await client?.stop().catch(() => client.forceStop().catch(() => {}));
    this.clear();
  }

  private readonly clear = (): void => {
    process.removeListener('exit', this.clear);
    if (this.folder) try { fs.rmSync(this.folder, { recursive: true, force: true }); } catch { /* the system clears its temporary folder */ }
    this.folder = undefined;
  };
}

let shared: CopilotHost | undefined;
export const copilotHost = (): CopilotHost => (shared ??= new CopilotHost());
