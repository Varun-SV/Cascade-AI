import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Dictation, MAX_RECORDING_MS, NOTHING_HEARD } from './dictation.js';
import type { SpeechEngine } from './engine.js';
import type { RecorderEvents } from './recorder.js';

function setup(options: { downloaded?: boolean; text?: string } = {}) {
  const engine = {
    download: vi.fn<SpeechEngine['download']>(async () => {}),
    load: vi.fn<SpeechEngine['load']>(async () => {}),
    transcribe: vi.fn<SpeechEngine['transcribe']>(async () => options.text ?? 'Hello there.'),
    stop: vi.fn(),
  };
  const recording = { stop: vi.fn(async () => new Float32Array(16_000)), discard: vi.fn() };
  let events!: RecorderEvents;
  const record = vi.fn(async (e: RecorderEvents) => { events = e; return recording; });
  const dictation = new Dictation({ engine, record, isDownloaded: async () => options.downloaded ?? true });
  const onText = vi.fn();
  const detach = dictation.attach(onText);
  return { dictation, engine, recording, record, onText, detach, events: () => events, stage: () => dictation.state().stage };
}

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

describe('Dictation', () => {
  it('records, then hands over what was said', async () => {
    const t = setup();
    await t.dictation.start();
    expect(t.stage()).toBe('recording');
    expect(t.engine.load).toHaveBeenCalled(); // getting ready while the user talks
    t.events().onLevel(0.5);
    expect(t.dictation.state()).toMatchObject({ level: 0.5 });
    await t.dictation.finish();
    expect(t.onText).toHaveBeenCalledWith('Hello there.');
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
    expect(t.onText).not.toHaveBeenCalled();
  });

  it('shows why the microphone could not be used, and can try again', async () => {
    const t = setup();
    t.record.mockRejectedValueOnce(new Error('No microphone was found.'));
    await t.dictation.start();
    expect(t.dictation.state()).toEqual({ stage: 'failed', message: 'No microphone was found.' });
    await t.dictation.start();
    expect(t.stage()).toBe('recording');
  });

  it('throws the recording away on cancel', async () => {
    const t = setup();
    await t.dictation.start();
    t.dictation.cancel();
    expect(t.recording.discard).toHaveBeenCalled();
    expect(t.engine.transcribe).not.toHaveBeenCalled();
    expect(t.stage()).toBe('idle');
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
    expect(t.recording.discard).toHaveBeenCalled();
    expect(t.stage()).toBe('idle');
  });

  it('drops text that arrives after a cancel', async () => {
    const t = setup();
    let answer!: (text: string) => void;
    t.engine.transcribe.mockImplementationOnce(() => new Promise((r) => { answer = r; }));
    await t.dictation.start();
    const finishing = t.dictation.finish();
    await vi.waitFor(() => expect(t.engine.transcribe).toHaveBeenCalled());
    t.dictation.cancel();
    answer('too late');
    await finishing;
    expect(t.onText).not.toHaveBeenCalled();
    expect(t.engine.stop).toHaveBeenCalled();
  });

  it('keeps what was said when the microphone is unplugged, and stops by itself in the end', async () => {
    const t = setup();
    await t.dictation.start();
    t.events().onLost();
    await vi.waitFor(() => expect(t.onText).toHaveBeenCalledTimes(1));
    await t.dictation.start();
    await vi.advanceTimersByTimeAsync(MAX_RECORDING_MS);
    expect(t.onText).toHaveBeenCalledTimes(2);
  });

  it('ends a recording with its message box, but lets a download go on', async () => {
    const t = setup();
    await t.dictation.start();
    t.detach();
    expect(t.recording.discard).toHaveBeenCalled();

    const again = t.dictation.attach(vi.fn());
    t.engine.download.mockImplementationOnce(() => new Promise(() => {}));
    void t.dictation.download();
    again();
    expect(t.stage()).toBe('downloading');
    expect(t.engine.stop).not.toHaveBeenCalled();
  });
});
