// Records the microphone through a program the computer has: Node itself cannot.

import { spawn } from 'node:child_process';
import { rmSync } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { Recording, RecorderEvents } from '../../core/speech/dictation.js';
import { SAMPLE_RATE, loudness } from '../../core/speech/features.js';

export interface Recorder {
  cmd: string;
  args: string[];
  /** Writes a WAV file on being told to stop, rather than samples as they come: no words until then. */
  toFile?: true;
}

const RATE = String(SAMPLE_RATE);
const SOX_RAW = ['-q', '-t', 'raw', '-r', RATE, '-e', 'signed', '-b', '16', '-c', '1', '-'];
const FFMPEG_RAW = ['-ac', '1', '-ar', RATE, '-f', 's16le', '-'];
const ffmpeg = (...input: string[]): Recorder => ({ cmd: 'ffmpeg', args: ['-v', 'error', '-nostdin', ...input, ...FFMPEG_RAW] });

/** Windows' own recorder (winmm), so that nothing needs installing there. */
const windowsScript = (file: string) => `
$ErrorActionPreference = 'Stop'
Add-Type -Namespace W -Name M -MemberDefinition '[DllImport("winmm.dll", CharSet = CharSet.Unicode)] public static extern int mciSendString(string c, System.Text.StringBuilder r, int n, System.IntPtr h);'
function mci($c) { $e = [W.M]::mciSendString($c, $null, 0, [IntPtr]::Zero); if ($e -ne 0) { [Console]::Error.WriteLine("Windows could not record (error $e)."); exit 1 } }
mci 'open new type waveaudio alias cascade'
mci 'set cascade time format ms bitspersample 16 channels 1 samplespersec ${RATE} bytespersec ${SAMPLE_RATE * 2} alignment 2'
mci 'record cascade'
[void][Console]::In.ReadLine()
mci 'stop cascade'
mci 'save cascade "${file}"'
mci 'close cascade'
`;

/** What to try, best first. */
export function recorders(platform: NodeJS.Platform, file: string): Recorder[] {
  const sox: Recorder[] = [{ cmd: 'rec', args: SOX_RAW }, { cmd: 'sox', args: ['-d', ...SOX_RAW] }];
  if (platform === 'win32') {
    const script = Buffer.from(windowsScript(file), 'utf16le').toString('base64');
    return [{ cmd: 'powershell.exe', args: ['-NoProfile', '-NonInteractive', '-EncodedCommand', script], toFile: true }];
  }
  if (platform === 'darwin') return [...sox, ffmpeg('-f', 'avfoundation', '-i', ':default')];
  return [
    { cmd: 'parecord', args: ['--raw', '--format=s16le', `--rate=${RATE}`, '--channels=1'] },
    { cmd: 'arecord', args: ['-q', '-t', 'raw', '-f', 'S16_LE', '-r', RATE, '-c', '1'] },
    ...sox,
    ffmpeg('-f', 'pulse', '-i', 'default'),
  ];
}

const INSTALL: Partial<Record<NodeJS.Platform, string>> = {
  darwin: 'Install SoX with `brew install sox`, then try again.',
  linux: 'Install one with `sudo apt install alsa-utils` (or `sox`), then try again.',
};

/** How long a program must keep running before it counts as recording: most refuse at once. */
const SETTLE_MS = 400;

/** One that does not stop when asked must not keep the user waiting. */
const STOP_MS = 2000;
/** Every redraw is the whole screen, so the loudness is reported only this often. */
const LEVEL_MS = 200;

export async function recordMicrophone(events: RecorderEvents, candidates = (file: string) => recorders(process.platform, file)): Promise<Recording> {
  const file = path.join(os.tmpdir(), `cascade-dictation-${process.pid}-${Date.now()}.wav`);
  let problem = '';
  for (const recorder of candidates(file)) {
    const started = await tryRecorder(recorder, file, events);
    if (typeof started !== 'string') return started;
    problem ||= started;
  }
  if (problem) throw new Error(`The microphone could not be used: ${problem}`);
  throw new Error(`No program that can record the microphone was found. ${INSTALL[process.platform] ?? ''}`.trim());
}

/** The recording, or why this program could not: '' when it is not installed. */
async function tryRecorder({ cmd, args, toFile }: Recorder, file: string, { onLevel, onLost }: RecorderEvents): Promise<Recording | string> {
  const child = spawn(cmd, args, { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
  let pcm: Buffer = Buffer.alloc(0);
  let complaint = '';
  let stopping = false;
  let heardAt = 0;
  const chunks: Buffer[] = [];
  child.stdout.on('data', (d: Buffer) => {
    chunks.push(d);
    if (stopping || Date.now() - heardAt < LEVEL_MS) return;
    heardAt = Date.now();
    onLevel(loudness(fromPcm16(d)));
  });
  child.stderr.on('data', (d: Buffer) => { complaint = (complaint + d.toString()).slice(-2000); });
  child.stdin.on('error', () => {}); // it may be gone already
  const closed = new Promise<{ code: number | null; missing: boolean }>((resolve) => {
    child.once('error', (e: NodeJS.ErrnoException) => resolve({ code: null, missing: e.code === 'ENOENT' }));
    child.once('close', (code) => resolve({ code, missing: false }));
  });
  // Cascade closing, at any time from here on, must neither leave the microphone on nor a
  // recording on the disk.
  const onExit = () => { child.kill('SIGKILL'); if (toFile) rmSync(file, { force: true }); };
  process.once('exit', onExit);
  void closed.then(() => process.off('exit', onExit));
  const early = await Promise.race([closed, new Promise<null>((r) => { setTimeout(() => r(null), SETTLE_MS); })]);
  if (early) return early.missing ? '' : (complaint.trim().split('\n').at(-1) || `${cmd} stopped at once.`);

  void closed.then(() => { if (!stopping) onLost(); });

  return {
    async read(from) {
      if (chunks.length > 0) pcm = Buffer.concat([pcm, ...chunks.splice(0)]);
      return fromPcm16(pcm.subarray(from * 2));
    },
    async stop() {
      if (stopping) return;
      stopping = true;
      if (toFile) child.stdin.end('\n');
      else child.kill('SIGTERM');
      const forced = setTimeout(() => child.kill('SIGKILL'), STOP_MS);
      const { code } = await closed;
      clearTimeout(forced);
      if (!toFile) return;
      try {
        if (code !== 0) throw new Error(complaint.trim() || 'The recording could not be saved.');
        pcm = wavData(await fs.readFile(file));
      } finally {
        await fs.rm(file, { force: true });
      }
    },
  };
}

export function fromPcm16(pcm: Buffer): Float32Array {
  const samples = new Float32Array(pcm.length >> 1);
  for (let i = 0; i < samples.length; i++) samples[i] = pcm.readInt16LE(i * 2) / 32768;
  return samples;
}

/** The samples of a WAV file: the chunk named "data". */
export function wavData(wav: Buffer): Buffer {
  for (let at = 12; at + 8 <= wav.length;) {
    const size = wav.readUInt32LE(at + 4);
    if (wav.toString('latin1', at, at + 4) === 'data') return wav.subarray(at + 8, at + 8 + size);
    at += 8 + size + (size % 2);
  }
  throw new Error('The recording is not a WAV file.');
}
