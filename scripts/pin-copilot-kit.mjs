#!/usr/bin/env node
// Writes src/providers/copilot/kit.json: which packages GitHub's Copilot kit consists of, for each
// system, with the checksum of each. Cascade downloads them when somebody connects Copilot, and
// keeps nothing whose checksum differs. Run it for another version, look at the diff, and try it:
//
//   node scripts/pin-copilot-kit.mjs 2.0.16

import fs from 'node:fs';

const version = process.argv[2];
if (!/^\d+\.\d+\.\d+$/.test(version ?? '')) { console.error('Usage: node scripts/pin-copilot-kit.mjs <version>'); process.exit(1); }

const REGISTRY = 'https://registry.npmjs.org';
const SDK = '@microsoft/copilot-sdk';
const SYSTEMS = ['darwin-arm64', 'darwin-x64', 'linux-arm64', 'linux-x64', 'linuxmusl-arm64', 'linuxmusl-x64', 'win32-arm64', 'win32-x64'];

const seen = new Map();
async function look(name, wanted) {
  const key = `${name}@${wanted}`;
  if (seen.has(key)) return seen.get(key);
  const res = await fetch(`${REGISTRY}/${name}/${wanted}`);
  if (!res.ok) throw new Error(`${key}: ${res.status}`);
  const { dist, dependencies = {}, optionalDependencies = {} } = await res.json();
  if (!/^sha512-/.test(dist.integrity ?? '')) throw new Error(`${key} has no sha512 checksum`);
  // Asked for its first byte, the registry says how many there are.
  const size = Number(/\/(\d+)$/.exec((await fetch(dist.tarball, { headers: { Range: 'bytes=0-0' } })).headers.get('content-range') ?? '')?.[1]);
  if (!(size > 0)) throw new Error(`${key}: its size is not known`);
  const found = { package: { name, version: wanted, integrity: dist.integrity, bytes: size }, dependencies, optionalDependencies };
  seen.set(key, found);
  return found;
}

const exact = (range) => { if (!/^\d+\.\d+\.\d+$/.test(range)) throw new Error(`Not one fixed version: ${range}`); return range; };

const sdk = await look(SDK, version);
const common = [sdk.package];
let koffi;
for (const [name, range] of Object.entries(sdk.dependencies)) {
  const one = await look(name, exact(range));
  if (Object.keys(one.dependencies).length) throw new Error(`${name} needs more packages: ${Object.keys(one.dependencies)}`);
  common.push(one.package);
  if (name === 'koffi') koffi = one;
}
const systems = {};
for (const system of SYSTEMS) {
  const parts = [(await look(`${SDK}-${system}`, exact(sdk.optionalDependencies[`${SDK}-${system}`]))).package];
  const native = `@koromix/koffi-${system.replace('linuxmusl', 'linux')}`;
  const range = koffi?.optionalDependencies[native];
  if (range) parts.push((await look(native, exact(range))).package);
  systems[system] = parts;
}
const file = new URL('../src/providers/copilot/kit.json', import.meta.url);
fs.writeFileSync(file, `${JSON.stringify({ version, common, systems }, null, 2)}\n`);
for (const system of SYSTEMS) console.log(system.padEnd(16), `${Math.round([...common, ...systems[system]].reduce((sum, p) => sum + p.bytes, 0) / 1e6)} MB to download`);
