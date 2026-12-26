// GitHub's Copilot kit on this computer: ~/.cascade-ai/copilot/kit-<version>/, shared by every
// project. It is some 110 MB, so it isn't part of Cascade: it is fetched when somebody connects
// Copilot, each package from npm in the one version, and with the checksum, that kit.json names.

import { existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { chatGptDir as cascadeDir } from '../../auth/chatgpt/store.js';
import { alone, fetchPinned, sizeOf } from '../../utils/fetch-file.js';
import { unpackNpm } from '../../utils/unpack-npm.js';
import kit from './kit.json' with { type: 'json' };
import type { CopilotKit } from './kit-types.js';

interface KitPackage { name: string; version: string; integrity: string; bytes: number }

export const COPILOT_KIT_VERSION: string = kit.version;
/** Written last: a folder without it was left by a download that did not end. */
const COMPLETE = 'complete';

let home: string | undefined;
/** For a server, whose own home folder may not be there. Not beside its database: that disk may be small. */
export function keepCopilotKitIn(dir: string): void { home = dir; }
const root = (dir = home ?? cascadeDir()): string => path.join(dir, 'copilot');
export const copilotKitDir = (dir?: string): string => path.join(root(dir), `kit-${kit.version}`);

/** Which of the kit's systems this is. Linux comes in two: most, and Alpine and its like (musl). */
export function kitSystem(platform = process.platform, arch = process.arch, glibc = glibcVersion()): string {
  return `${platform === 'linux' && !glibc ? 'linuxmusl' : platform}-${arch}`;
}
function glibcVersion(): string | undefined {
  if (process.platform !== 'linux') return undefined;
  const report = process.report?.getReport() as { header?: { glibcVersionRuntime?: string } } | undefined;
  return report?.header?.glibcVersionRuntime;
}

/** What there is to fetch for this computer. Throws where GitHub makes none for it. */
export function kitPackages(system = kitSystem()): KitPackage[] {
  const own = (kit.systems as Record<string, KitPackage[]>)[system];
  if (!own) throw new Error(`GitHub makes no Copilot kit for this computer (${system}).`);
  return [...kit.common, ...own];
}
export const kitBytes = (system = kitSystem()): number => kitPackages(system).reduce((sum, one) => sum + one.bytes, 0);

export const copilotKitIsIn = (dir?: string): boolean => existsSync(path.join(copilotKitDir(dir), COMPLETE));
export const isCopilotKitHere = async (): Promise<boolean> => copilotKitIsIn();

const BUSY = 'Another Cascade on this computer is downloading the Copilot kit. Wait for it to finish, then try again.';
const lockFile = (): string => path.join(root(), 'kit.lock');

/** What it takes to fetch and unpack it, for each byte that is fetched: the archives, 2.5 times that unpacked, and some to spare. */
const ROOM = 4;
const inMB = (bytes: number): string => `${Math.ceil(bytes / 1e6)} MB`;
/** Said before anything is written: whatever else is on that disk must not be left without room. */
async function needRoom(bytes: number): Promise<void> {
  const disk = await fs.statfs(root()).catch(() => null);
  const free = disk ? disk.bavail * disk.bsize : Infinity;
  if (free < bytes) throw new Error(`GitHub's Copilot kit needs ${inMB(bytes)} of room, and ${inMB(free)} are free on the disk of ${root()}.`);
}

export async function fetchCopilotKit(onProgress: (share: number) => void = () => {}, signal?: AbortSignal): Promise<void> {
  if (await isCopilotKitHere()) return;
  const packages = kitPackages();
  const all = kitBytes();
  await alone(lockFile(), async () => {
    if (await isCopilotKitHere()) return;
    const parts = path.join(root(), 'download');
    const target = copilotKitDir();
    await fs.mkdir(parts, { recursive: true });
    await fs.rm(target, { recursive: true, force: true });
    const archiveOf = (one: KitPackage): string => path.join(parts, `${one.name.replace(/[^\w.-]/g, '-')}-${one.version}.tgz`);
    // What is there already, an interrupted download included, is not needed again.
    const there = (await Promise.all(packages.map(async (one) => Math.min(one.bytes, await sizeOf(archiveOf(one)) || await sizeOf(`${archiveOf(one)}.part`))))).reduce((sum, bytes) => sum + bytes, 0);
    await needRoom(all * ROOM - there);
    let before = 0;
    const archives: Array<[KitPackage, string]> = [];
    for (const one of packages) {
      const short = one.name.split('/').at(-1)!;
      const archive = archiveOf(one);
      const [algorithm, value] = [one.integrity.slice(0, 6), one.integrity.slice(7)] as ['sha512', string];
      await fetchPinned({
        url: `https://registry.npmjs.org/${one.name}/-/${short}-${one.version}.tgz`, target: archive, bytes: one.bytes,
        checksum: { algorithm, encoding: 'base64', value }, what: 'The Copilot kit', from: 'npm',
      }, (got) => onProgress((before + got) / all), signal);
      before += one.bytes;
      onProgress(before / all);
      archives.push([one, archive]);
    }
    try {
      for (const [one, archive] of archives) await unpackNpm(archive, path.join(target, 'node_modules', one.name), signal);
      await fs.writeFile(path.join(target, COMPLETE), `${new Date().toISOString()}\n`);
    } catch (e) {
      // Half a kit is of no use, and it is big. The archives stay for the next attempt, unless they are what fills the disk.
      await fs.rm(target, { recursive: true, force: true });
      if ((e as NodeJS.ErrnoException).code === 'ENOSPC') await fs.rm(parts, { recursive: true, force: true });
      throw e;
    }
    // The archives, and an older kit, are of no more use, and they are big.
    for (const name of await fs.readdir(root())) {
      if (name === 'download' || (/^kit-\d/.test(name) && name !== path.basename(target))) await fs.rm(path.join(root(), name), { recursive: true, force: true });
    }
  }, 1000, BUSY);
}

export async function removeCopilotKit(): Promise<void> {
  if (!(await fs.stat(root()).catch(() => null))) return;
  await alone(lockFile(), async () => {
    for (const name of await fs.readdir(root())) if (name === 'download' || /^kit-\d/.test(name)) await fs.rm(path.join(root(), name), { recursive: true, force: true });
  }, 3000, BUSY);
}

let loaded: Promise<CopilotKit> | undefined;
/** The kit itself. Throws, with what to do, while it isn't on this computer. */
export function loadCopilotKit(): Promise<CopilotKit> {
  return (loaded ??= (async () => {
    if (!(await isCopilotKitHere())) throw new Error('The Copilot kit is not on this computer yet. Connect GitHub Copilot again to fetch it.');
    const entry = path.join(copilotKitDir(), 'node_modules', '@microsoft', 'copilot-sdk', 'dist', 'index.js');
    return await import(pathToFileURL(entry).href) as CopilotKit;
  })().catch((e: unknown) => { loaded = undefined; throw e; }));
}
