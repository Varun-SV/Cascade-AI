import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Dictation, MAX_RECORDING_MS, NOTHING_HEARD, type RecorderEvents } from './dictation.js';
import type { SpeechEngine } from './engine.js';

function setup(options: { downloaded?: boolean; text?: string } = {}) {
  const engine = {
    download: vi.fn<SpeechEngine['download']>(async () => {}),
    load: vi.fn<SpeechEngine['load']>(async () => {}),
    transcribe: vi.fn<SpeechEngine['transcribe']>(async () => options.text ?? 'Hello there.'),
    stop: vi.fn(),
  };
  let samples = new Float32Array(32_000).fill(0.3);
  const recording = { read: vi.fn(async (from: number) => samples.slice(from)), stop: vi.fn(async () => {}) };
  let events!: RecorderEvents;
  const record = vi.fn(async (e: RecorderEvents) => { events = e; return recording; });
  const dictation = new Dictation({ engine, record, isDownloaded: async () => options.downloaded ?? true, removeModel: async () => {} });
  const target = { begin: vi.fn(), words: vi.fn<(text: string) => void>(), end: vi.fn<(keep: boolean) => void>() };
  const detach = dictation.attach(target);
  return { dictation, engine, recording, record, target, detach, heard: (n: Float32Array) => { samples = n; }, events: () => events, stage: () => dictation.state().stage };
}

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

describe('Dictation', () => {
  it('hands over the words while they are being spoken, then settles them', async () => {
    const t = setup();
    t.engine.transcribe.mockResolvedValueOnce('Hello').mockResolvedValueOnce('Hello their').mockResolvedValueOnce('Hello there.');
    await t.dictation.start();
    expect(t.target.begin).toHaveBeenCalledTimes(1);
    await vi.waitFor(() => expect(t.target.words).toHaveBeenLastCalledWith('Hello'));
    await vi.advanceTimersByTimeAsync(600);
    expect(t.target.words).toHaveBeenLastCalledWith('Hello their');
    expect(t.stage()).toBe('recording');
    expect(t.target.end).not.toHaveBeenCalled();
    await t.dictation.finish();
    expect(t.target.words).toHaveBeenLastCalledWith('Hello there.');
    expect(t.target.end).toHaveBeenCalledWith(true);
    expect(t.stage()).toBe('idle');
    // Nothing still holds the sound: ten minutes of it is 100 MB.
    expect(t.dictation).toMatchObject({ live: null, recording: null });
  });

  it('says at once when the model stops working, and keeps the words it had', async () => {
    const t = setup();
    t.engine.transcribe.mockResolvedValueOnce('Hello').mockRejectedValueOnce(new Error('out of memory'));
    await t.dictation.start();
    await vi.waitFor(() => expect(t.target.words).toHaveBeenCalledWith('Hello'));
    await vi.advanceTimersByTimeAsync(600);
    expect(t.dictation.state()).toEqual({ stage: 'failed', message: 'out of memory' });
    expect(t.target.end).toHaveBeenCalledWith(true);
    expect(t.recording.stop).toHaveBeenCalled();
  });

  it('records, then hands over what was said', async () => {
    const t = setup();
    await t.dictation.start();
    expect(t.stage()).toBe('recording');
    expect(t.engine.load).toHaveBeenCalled(); // getting ready while the user talks
    t.events().onLevel(0.5);
    const state = t.dictation.state();
    expect(state.stage === 'recording' && state.levels.at(-1)).toBe(0.5);
    await t.dictation.finish();
    expect(t.target.words).toHaveBeenLastCalledWith('Hello there.');
    expect(t.stage()).toBe('idle');
  });

  it('asks before downloading the model, and does not touch the microphone until it is here', async () => {
    const t = setup({ downloaded: false });
    await t.dictation.start();
    expect(t.stage()).toBe('needs-model');
    expect(t.engine.download).not.toHaveBeenCalled();
    await t.dictation.download();
    expect(t.engine.download).toHaveBeenCalled();
    expect(t.stage()).toBe('idle');
    expect(t.record).not.toHaveBeenCalled();
  });

  it('says so when nothing was heard', async () => {
    const t = setup({ text: '' });
    await t.dictation.start();
    await t.dictation.finish();
    expect(t.dictation.state()).toEqual({ stage: 'failed', message: NOTHING_HEARD });
    expect(t.target.words).not.toHaveBeenCalled();
  });

  it('shows why the microphone could not be used, and can try again', async () => {
    const t = setup();
    t.record.mockRejectedValueOnce(new Error('No microphone was found.'));
    await t.dictation.start();
    expect(t.dictation.state()).toEqual({ stage: 'failed', message: 'No microphone was found.' });
    await t.dictation.start();
    expect(t.stage()).toBe('recording');
  });

  it('puts everything back on cancel', async () => {
    const t = setup();
    await t.dictation.start();
    t.dictation.cancel();
    expect(t.recording.stop).toHaveBeenCalled();
    expect(t.target.end).toHaveBeenCalledWith(false);
    expect(t.stage()).toBe('idle');
  });

  it('stops a slow reading when the recording is dropped, but not the model for nothing', async () => {
    const t = setup();
    t.engine.transcribe.mockImplementation(async () => { await new Promise((r) => { setTimeout(r, 5000); }); return 'One.'; });
    // Six seconds of speech and one of quiet, twice: a piece is read at each pause.
    const spoken = Float32Array.from({ length: 14 * 16_000 }, (_, i) => (i % (7 * 16_000) < 6 * 16_000 ? 0.3 : 0));
    t.heard(spoken.subarray(0, 7 * 16_000));
    await t.dictation.start();
    await vi.advanceTimersByTimeAsync(5000);
    expect(t.target.words).toHaveBeenLastCalledWith('One.');
    t.dictation.cancel(); // nothing is being read
    expect(t.engine.stop).not.toHaveBeenCalled();

    await t.dictation.start();
    await vi.advanceTimersByTimeAsync(4000);
    t.heard(spoken);
    await vi.advanceTimersByTimeAsync(1100);
    expect(t.engine.transcribe).toHaveBeenCalledTimes(3); // the second piece is being read
    t.dictation.cancel();
    expect(t.engine.stop).toHaveBeenCalledTimes(1);
  });

  it.each(['while listening', 'while settling the last words'])('reads nothing once dropped, even with the sound still on its way: %s', async (when) => {
    const t = setup();
    await t.dictation.start();
    await vi.waitFor(() => expect(t.engine.transcribe).toHaveBeenCalledTimes(1));
    let arrive!: (samples: Float32Array<ArrayBuffer>) => void;
    t.recording.read.mockImplementation(() => new Promise((r) => { arrive = r; }));
    if (when === 'while listening') await vi.advanceTimersByTimeAsync(600);
    else { void t.dictation.finish(); await vi.advanceTimersByTimeAsync(0); }
    expect(arrive).toBeTruthy();
    t.dictation.cancel();
    arrive(new Float32Array(64_000).fill(0.3));
    await vi.advanceTimersByTimeAsync(1000);
    expect(t.engine.transcribe).toHaveBeenCalledTimes(1);
    expect(t.stage()).toBe('idle');
  });

  it.each(['while listening', 'while starting'])('drops a recording quietly even when its recorder fails to stop: %s', async (when) => {
    const t = setup();
    // Not a mock: those handle the rejection themselves.
    let stops = 0;
    const failing = { ...t.recording, stop: async () => { stops++; throw new Error('the recording could not be saved'); } };
    let opened = () => {};
    t.record.mockImplementation(() => new Promise((r) => { opened = () => r(failing as unknown as typeof t.recording); }));
    const unhandled = vi.fn();
    process.on('unhandledRejection', unhandled);
    try {
      const starting = t.dictation.start();
      await vi.advanceTimersByTimeAsync(0);
      if (when === 'while listening') { opened(); await vi.advanceTimersByTimeAsync(0); expect(t.stage()).toBe('recording'); }
      t.dictation.cancel();
      opened();
      await starting;
      vi.useRealTimers();
      await new Promise((r) => { setTimeout(r, 20); });
      expect(stops).toBe(1);
      expect(unhandled).not.toHaveBeenCalled();
      expect(t.stage()).toBe('idle');
    } finally {
      process.off('unhandledRejection', unhandled);
    }
  });

  it('turns the microphone off when cancelled while permission was still being asked for', async () => {
    const t = setup();
    let allow!: () => void;
    t.record.mockImplementationOnce(() => new Promise((r) => { allow = () => r(t.recording); }));
    const starting = t.dictation.start();
    await vi.waitFor(() => expect(t.record).toHaveBeenCalled());
    t.dictation.cancel();
    allow();
    await starting;
    expect(t.recording.stop).toHaveBeenCalled();
    expect(t.target.begin).not.toHaveBeenCalled();
    expect(t.stage()).toBe('idle');
  });

  it('does not start reading once it was dropped while the microphone was being turned off', async () => {
    const t = setup();
    t.heard(new Float32Array(0));
    await t.dictation.start();
    let off!: () => void;
    t.recording.stop.mockImplementationOnce(() => new Promise((r) => { off = r; }));
    t.heard(new Float32Array(32_000).fill(0.3));
    const finishing = t.dictation.finish();
    t.dictation.cancel();
    off();
    await finishing;
    expect(t.engine.transcribe).not.toHaveBeenCalled();
  });

  it('drops text that arrives after a cancel', async () => {
    const t = setup();
    let answer!: (text: string) => void;
    t.heard(new Float32Array(0));
    await t.dictation.start();
    t.heard(new Float32Array(32_000).fill(0.3));
    t.engine.transcribe.mockImplementationOnce(() => new Promise((r) => { answer = r; }));
    const finishing = t.dictation.finish();
    await vi.waitFor(() => expect(t.engine.transcribe).toHaveBeenCalled());
    t.dictation.cancel();
    answer('too late');
    await finishing;
    expect(t.target.words).not.toHaveBeenCalled();
    expect(t.engine.stop).toHaveBeenCalled();
  });

  it('keeps what was said when the microphone is unplugged, and stops by itself in the end', async () => {
    const t = setup();
    await t.dictation.start();
    t.events().onLost();
    await vi.waitFor(() => expect(t.target.end).toHaveBeenCalledTimes(1));
    await t.dictation.start();
    await vi.advanceTimersByTimeAsync(MAX_RECORDING_MS);
    expect(t.target.end).toHaveBeenCalledTimes(2);
    expect(t.target.end).toHaveBeenLastCalledWith(true);
  });

  it('ends a recording when its message box goes to another chat', async () => {
    const t = setup();
    await t.dictation.start();
    await vi.waitFor(() => expect(t.target.words).toHaveBeenCalled());
    t.dictation.leave();
    expect(t.stage()).toBe('idle');
    expect(t.recording.stop).toHaveBeenCalled();
    expect(t.target.end).toHaveBeenCalledWith(false);
  });

  it('ends a recording with its message box, but lets a download go on', async () => {
    const t = setup();
    await t.dictation.start();
    t.detach();
    expect(t.recording.stop).toHaveBeenCalled();
    expect(t.target.end).toHaveBeenCalledWith(false); // not left for what the box shows next

    const again = t.dictation.attach(t.target);
    t.engine.download.mockImplementationOnce(() => new Promise(() => {}));
    void t.dictation.download();
    again();
    expect(t.stage()).toBe('downloading');
    expect(t.engine.stop).not.toHaveBeenCalled();
  });
});
