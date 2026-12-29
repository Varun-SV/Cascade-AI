// A run's tools in a sandbox in the browser tab that started it: the page's side is
// cloud/web/src/sandbox, the run's is shared with the desktop app (src/workspace/page-sandbox.ts).

import { openPageSandbox, type SandboxRuntime, type SandboxTransport } from '#cascade-ai';
import type { RunWorkspace } from './workspace-relay.js';

export { SandboxRunError, sandboxSocket } from '#cascade-ai';
export type { SandboxRuntime, SandboxTransport };

export async function openSandboxForRun(transport: SandboxTransport, runtime: SandboxRuntime, opts: Parameters<typeof openPageSandbox>[2] = {}): Promise<RunWorkspace> {
  return { ...(await openPageSandbox(transport, runtime, opts)), device: { id: 'sandbox', name: 'this browser' } };
}
