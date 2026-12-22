import { afterEach, expect, it, vi } from 'vitest';
import { startRecording } from './recorder.js';

type Handler = ((e: { data: unknown }) => void) | null;
afterEach(() => { vi.unstubAllGlobals(); });

it('keeps the last, partly filled block when stopped', async () => {
  let script!: Blob;
  let Processor!: new () => { process(inputs: Float32Array[][]): boolean };
  let processor!: InstanceType<typeof Processor>;
  let rendered!: Float32Array;
  const track = { stop: vi.fn(), addEventListener: vi.fn() };
  const close = vi.fn(async () => {});
  vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: async () => ({ getTracks: () => [track], getAudioTracks: () => [track] }) } });
  vi.stubGlobal('URL', { createObjectURL: (b: Blob) => { script = b; return 'blob:'; }, revokeObjectURL: () => {} });
  vi.stubGlobal('AudioContext', class {
    state = 'running'; sampleRate = 16_000; close = close; resume = async () => {};
    audioWorklet = {
      addModule: async () => {
        new Function('registerProcessor', 'AudioWorkletProcessor', await script.text())(
          (_name: string, p: typeof Processor) => { Processor = p; },
          class { port = threadPort; },
        );
      },
    };
    createMediaStreamSource = () => ({ connect: () => {} });
  });
  // The two ends of a message channel, delivering a copy, at once.
  const pagePort = { onmessage: null as Handler, postMessage: (data: unknown) => threadPort.onmessage?.({ data: structuredClone(data) }) };
  const threadPort = { onmessage: null as Handler, postMessage: (data: unknown) => pagePort.onmessage?.({ data: structuredClone(data) }) };
  vi.stubGlobal('AudioWorkletNode', class { port = pagePort; constructor() { processor = new Processor(); } });
  vi.stubGlobal('OfflineAudioContext', class {
    destination = {};
    createBuffer = (_c: number, length: number) => { rendered = new Float32Array(length); return { getChannelData: () => rendered }; };
    createBufferSource = () => ({ connect: () => {}, start: () => {} });
    startRendering = async () => ({ getChannelData: () => rendered });
  });

  const recording = await startRecording({ onLevel: () => {}, onLost: () => {} });
  const spoken = Float32Array.from({ length: 3968 }, (_, i) => i / 4096);
  processor.process([[spoken]]);
  expect(await recording.read(0)).toHaveLength(2048);
  await recording.stop();
  expect(await recording.read(0)).toEqual(spoken);
  expect(await recording.read(3000)).toEqual(spoken.slice(3000));
  expect(track.stop).toHaveBeenCalled();
  expect(close).toHaveBeenCalled();
});
