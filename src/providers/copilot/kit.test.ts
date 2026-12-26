import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import kit from './kit.json' with { type: 'json' };
import { COPILOT_KIT_VERSION, copilotKitDir, fetchCopilotKit, isCopilotKitHere, kitBytes, kitPackages, kitSystem, loadCopilotKit, removeCopilotKit } from './kit.js';

let dir: string;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kit-')); vi.stubEnv('CASCADE_GLOBAL_DIR', dir); });
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); fs.rmSync(dir, { recursive: true, force: true }); });

/** A package with one file, as npm would send it. */
function archive(body: string): Buffer {
  const head = Buffer.alloc(512);
  head.write('package/dist/index.js', 0); head.write('0000644', 100); head.write(Buffer.byteLength(body).toString(8).padStart(11, '0'), 124); head.fill(' ', 148, 156); head.write('0', 156); head.write('ustar', 257);
  head.write(`${head.reduce((sum, byte) => sum + byte, 0).toString(8).padStart(6, '0')}\0 `, 148);
  return gzipSync(Buffer.concat([head, Buffer.from(body), Buffer.alloc(1536 - (Buffer.byteLength(body) % 512))]));
}

describe('the Copilot kit', () => {
  it('is pinned for every system Cascade runs on: one version, a checksum and a size for each package', () => {
    expect(COPILOT_KIT_VERSION).toMatch(/^\d+\.\d+\.\d+$/);
    for (const system of Object.keys(kit.systems)) {
      const packages = kitPackages(system);
      expect(packages.map((p) => p.name)).toEqual(expect.arrayContaining(['@microsoft/copilot-sdk', `@microsoft/copilot-sdk-${system}`, 'vscode-jsonrpc']));
      for (const one of packages) { expect(one.integrity).toMatch(/^sha512-[\w+/]{86}==$/); expect(one.bytes).toBeGreaterThan(1000); }
    }
    expect([kitSystem('linux', 'x64', '2.36'), kitSystem('linux', 'arm64', ''), kitSystem('darwin', 'arm64', ''), kitSystem('win32', 'x64', '')]).toEqual(['linux-x64', 'linuxmusl-arm64', 'darwin-arm64', 'win32-x64']);
    expect(() => kitPackages('sunos-x64')).toThrow(/no Copilot kit for this computer/);
  });

  it('is fetched from npm, checked, and complete or not there at all', async () => {
    const packages = kitPackages();
    const bodies = new Map(packages.map((p) => [p.name, archive(p.name === '@microsoft/copilot-sdk' ? 'export const CopilotClient = "real";' : `// ${p.name}`)]));
    const pinned = packages.map((p) => ({ ...p }));
    packages.forEach((p) => { const body = bodies.get(p.name)!; p.bytes = body.length; p.integrity = `sha512-${createHash('sha512').update(body).digest('base64')}`; });
    try {
      const asked: string[] = [];
      let damaged = '@microsoft/copilot-sdk';
      vi.stubGlobal('fetch', async (url: string) => {
        asked.push(url);
        const name = packages.find((p) => url.startsWith(`https://registry.npmjs.org/${p.name}/-/`))!.name;
        const body = Buffer.from(bodies.get(name)!);
        if (name === damaged) body[body.length - 1] = body.at(-1)! ^ 1;
        return new Response(body);
      });
      await expect(loadCopilotKit()).rejects.toThrow(/not on this computer yet/);
      await expect(fetchCopilotKit()).rejects.toThrow(/arrived damaged/);
      expect(await isCopilotKitHere()).toBe(false);
      damaged = '';
      // An earlier attempt got as far as this archive. As long as the right one, but not the right one.
      const swapped = Buffer.from(bodies.get('@microsoft/copilot-sdk')!);
      swapped[swapped.length - 1] = swapped.at(-1)! ^ 1;
      const left = path.join(dir, 'copilot', 'download', `-microsoft-copilot-sdk-${packages.find((p) => p.name === '@microsoft/copilot-sdk')!.version}.tgz`);
      fs.writeFileSync(left, swapped);
      const good = packages.find((p) => p.name === 'vscode-jsonrpc')!;
      fs.writeFileSync(path.join(dir, 'copilot', 'download', `vscode-jsonrpc-${good.version}.tgz`), bodies.get('vscode-jsonrpc')!);
      asked.length = 0;
      fs.mkdirSync(path.join(dir, 'copilot', 'kit-1.0.0'), { recursive: true });
      // Not begun where there is no room, whatever else is on that disk.
      const disk = vi.spyOn(fs.promises, 'statfs').mockResolvedValueOnce({ bavail: 0, bsize: 4096 } as fs.StatsFs);
      const askedBefore = asked.length;
      await expect(fetchCopilotKit()).rejects.toThrow(/needs \d+ MB of room, and 0 MB are free/);
      expect(asked).toHaveLength(askedBefore);
      disk.mockRestore();
      // Full halfway: nothing of it stays.
      const full = vi.spyOn(fs.promises, 'writeFile').mockImplementation(async (file, ...rest) => {
        if (String(file).endsWith('complete')) throw Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' });
        return void fs.writeFileSync(file as string, ...(rest as [string]));
      });
      await expect(fetchCopilotKit()).rejects.toThrow(/ENOSPC/);
      full.mockRestore();
      expect(fs.readdirSync(path.join(dir, 'copilot')).filter((name) => name !== 'kit-1.0.0')).toEqual([]);
      fs.mkdirSync(path.join(dir, 'copilot', 'download'), { recursive: true });
      fs.writeFileSync(left, swapped);
      fs.writeFileSync(path.join(dir, 'copilot', 'download', `vscode-jsonrpc-${good.version}.tgz`), bodies.get('vscode-jsonrpc')!);
      asked.length = 0;
      // Just enough room, with what an interrupted download has already put there.
      const cut = packages.find((p) => p.name === 'koffi')!;
      const begun = bodies.get('koffi')!.subarray(0, 50);
      fs.writeFileSync(path.join(dir, 'copilot', 'download', `koffi-${cut.version}.tgz.part`), begun);
      const there = swapped.length + bodies.get('vscode-jsonrpc')!.length + begun.length;
      vi.spyOn(fs.promises, 'statfs').mockResolvedValueOnce({ bavail: packages.reduce((sum, p) => sum + p.bytes, 0) * 4 - there, bsize: 1 } as fs.StatsFs);
      const shares: number[] = [];
      await fetchCopilotKit((share) => shares.push(share));
      expect(shares.at(-1)).toBe(1);
      expect(shares).toEqual([...shares].sort((a, b) => a - b));
      expect(await isCopilotKitHere()).toBe(true);
      expect(asked.filter((url) => url.includes('/@microsoft/copilot-sdk/-/'))).toHaveLength(1);
      expect(asked.filter((url) => url.includes('/vscode-jsonrpc/-/'))).toEqual([]); // the right one isn't fetched twice
      // The one before it, and what was fetched, are gone.
      expect(fs.readdirSync(path.join(dir, 'copilot'))).toEqual([`kit-${COPILOT_KIT_VERSION}`]);
      expect(fs.existsSync(path.join(copilotKitDir(), 'node_modules/koffi/dist/index.js'))).toBe(true);
      const before = asked.length;
      await fetchCopilotKit();
      expect(asked).toHaveLength(before);
      await removeCopilotKit();
      expect(await isCopilotKitHere()).toBe(false);
    } finally { packages.forEach((p, i) => Object.assign(p, pinned[i])); }
    expect(kitBytes()).toBeGreaterThan(50_000_000);
  });
});
