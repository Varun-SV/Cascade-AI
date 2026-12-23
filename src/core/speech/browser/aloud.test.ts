import { afterEach, describe, expect, it, vi } from 'vitest';
import { ReadAloud, answerArrived, chatLeft, languageOf, messageSent, pageVoice, sentences, setAutoRead, speakable, voiceFor } from './aloud.js';

const voice = (lang: string, localService = true, isDefault = false) => ({ lang, localService, default: isDefault, name: lang, voiceURI: lang });

/** Speaks each piece when told to; remembers what it said and in which voice. */
function fakeSynth(voices = [voice('en-US', true, true), voice('hi-IN')]) {
  const said: Array<[string, string]> = [];
  let end: (() => void) | null = null;
  vi.stubGlobal('SpeechSynthesisUtterance', class { onend = () => {}; onerror = () => {}; voice = { lang: '' }; lang = ''; constructor(readonly text: string) {} });
  const synth = {
    getVoices: () => voices, addEventListener: () => {}, removeEventListener: () => {},
    speak: (u: { text: string; voice: { lang: string }; onend: () => void; onerror: () => void }) => { said.push([u.voice.lang, u.text]); end = u.onend; fail = u.onerror; },
    cancel: vi.fn(() => fail?.()),
  };
  let fail: (() => void) | null = null;
  const next = async () => { end?.(); await vi.waitFor(() => {}); await new Promise((r) => setTimeout(r)); };
  return { synth: synth as unknown as SpeechSynthesis, said, next, cancel: synth.cancel };
}
const settle = () => new Promise((r) => setTimeout(r));
afterEach(() => { vi.unstubAllGlobals(); });

describe('speakable', () => {
  it('leaves out what is not meant to be heard', () => {
    expect(speakable('# Plan\n\nUse **this** [guide](https://x.example/a) and `npm`:\n\n```sh\nrm -rf /\n```\n\n- one\n2. two\n- [x] done\n\nSee https://y.example/z.')).toBe('Plan\nUse this guide and npm:\none\ntwo\ndone\nSee');
    expect(speakable('| City | Days |\n| --- | ---: |\n| Goa | 3 |\n\n$$x^2$$\n\n_Really_ snake_case_name * 2')).toBe('City, Days.\nGoa, 3.\nReally snake_case_name * 2');
    expect(speakable('Wait\n```py\nstill being writ')).toBe('Wait');
  });
});

describe('sentences', () => {
  it('cuts at sentences and lines, not inside a number or an address', () => {
    expect(sentences('Pi is 3.14, e.g. here. Is it? "Yes!" she said.\nनमस्ते। आप कैसे हैं?')).toEqual(['Pi is 3.14, e.g.', 'here.', 'Is it?', '"Yes!"', 'she said.', 'नमस्ते।', 'आप कैसे हैं?']);
  });
  it('cuts a very long one where it breathes, and loses nothing', () => {
    const long = `${'a few words here, '.repeat(40)}end.`;
    const parts = sentences(long);
    expect(Math.max(...parts.map((p) => p.length))).toBeLessThanOrEqual(221);
    expect(parts.join(' ')).toBe(long);
    expect(sentences('x'.repeat(500)).join('')).toHaveLength(500);
  });
  it('has nothing to say of marks alone', () => { expect(sentences('---\n***\n!')).toEqual([]); });
});

describe('the voice', () => {
  it('goes by the letters, then by the person\'s own language', () => {
    expect(languageOf('நீங்கள் எப்படி இருக்கிறீர்கள்', 'en-IN')).toBe('ta');
    expect(languageOf('हे वाक्य मराठी आहे', 'mr-IN')).toBe('mr-IN');
    expect(languageOf('The word नमस्ते means hello', 'en-IN')).toBe('en-IN');
    expect(languageOf('An English answer', 'hi-IN')).toBe('en');
  });
  it('is one on the device, never one that sends the text away', () => {
    const voices = [voice('en-GB', false, true), voice('en_US'), voice('en-IN')];
    expect(voiceFor(voices, 'en-IN')?.lang).toBe('en-IN');
    expect(voiceFor(voices, 'en-AU')?.lang).toBe('en_US');
    expect(voiceFor([voice('ta-IN', false)], 'ta')).toBeUndefined();
  });
});

describe('ReadAloud', () => {
  it('reads piece by piece, each in its language, then says it is done', async () => {
    const t = fakeSynth();
    const aloud = new ReadAloud(t.synth, () => 'en-US');
    const done = aloud.read('Hello there. नमस्ते दोस्त।');
    await settle();
    expect(aloud.state().reading).toBe('Hello there. नमस्ते दोस्त।');
    await t.next();
    await t.next();
    await done;
    expect(t.said).toEqual([['en-US', 'Hello there.'], ['hi-IN', 'नमस्ते दोस्त।']]);
    expect(aloud.state()).toEqual({ reading: null, problem: null });
  });

  it('stops at once, and says nothing after it', async () => {
    const t = fakeSynth();
    const aloud = new ReadAloud(t.synth, () => 'en');
    void aloud.read('One. Two.');
    await settle();
    aloud.stop();
    await settle();
    expect(t.cancel).toHaveBeenCalled();
    expect(t.said).toHaveLength(1);
    expect(aloud.state()).toEqual({ reading: null, problem: null });
  });

  it('gives way to another answer', async () => {
    const t = fakeSynth();
    const aloud = new ReadAloud(t.synth, () => 'en');
    void aloud.read('One. Two.');
    await settle();
    void aloud.read('Three.');
    await settle();
    expect(aloud.state().reading).toBe('Three.');
    expect(t.said.map(([, s]) => s)).toEqual(['One.', 'Three.']);
  });

  it('says so when the device has no voice for the language', async () => {
    const t = fakeSynth();
    const aloud = new ReadAloud(t.synth, () => 'en');
    await aloud.read('வணக்கம் நண்பரே.');
    expect(aloud.state().problem).toEqual({ answer: 'வணக்கம் நண்பரே.', message: 'This device has no voice for Tamil. You can add one in its system settings.' });
    expect(t.said).toEqual([]);
  });
});

describe('reading by itself', () => {
  it('is for the answer to a dictated message, once, when that was chosen', () => {
    const kept = new Map<string, string>();
    vi.stubGlobal('localStorage', { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => kept.set(k, v) });
    const read = vi.spyOn(pageVoice(), 'read').mockResolvedValue();
    messageSent(true);
    answerArrived('m1');
    expect(read).not.toHaveBeenCalled(); // off until chosen
    setAutoRead('dictated');
    messageSent(false);
    answerArrived('m2');
    expect(read).not.toHaveBeenCalled();
    messageSent(true);
    answerArrived('m3');
    answerArrived('m4');
    messageSent(true);
    chatLeft(); // for another chat, whose answers are not the one that was awaited
    answerArrived('m5');
    expect(read.mock.calls).toEqual([['m3']]);
  });
});
