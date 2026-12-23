import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Dictation as DictationType } from '@cascade/speech';

const page = vi.hoisted(() => ({ dictation: null as unknown }));
vi.mock('@cascade/speech', async (orig) => ({
  ...(await orig<typeof import('@cascade/speech')>()),
  pageDictation: () => page.dictation,
  detectSpeechSupport: () => ({ supported: true, reason: '' }),
}));
import { Dictation } from '@cascade/speech';
import Composer from './Composer.js';

const onSend = vi.fn();
const engine = { download: vi.fn(async () => {}), load: async () => {}, transcribe: vi.fn(async () => 'the login bug.'), stop: vi.fn() };
const recording = { read: async (from: number) => new Float32Array(32_000).fill(0.3).slice(from), stop: vi.fn(async () => {}) };
let downloaded = true;

const composer = (draft: { text: string; seq: number } | null = null) => (
  <Composer
    skills={[]} skillId="general" onSkillChange={vi.fn()} hasProviders busy={false} onSend={onSend} onStop={vi.fn()}
    routingMode="auto" onRoutingModeChange={vi.fn()} forceTier="auto" onForceTierChange={vi.fn()}
    webSearch={false} onWebSearchChange={vi.fn()} browserMode={false} onBrowserModeChange={vi.fn()} browserAvailable={false}
    draftRequest={draft}
  />
);
let rerender: ReturnType<typeof render>['rerender'];

beforeEach(() => {
  downloaded = true;
  page.dictation = new Dictation({ engine, record: async () => recording, isDownloaded: async () => downloaded, removeModel: async () => {} }) satisfies DictationType;
  ({ rerender } = render(composer()));
});
afterEach(() => { cleanup(); vi.clearAllMocks(); engine.transcribe.mockResolvedValue('the login bug.'); });

const box = () => screen.getByRole('textbox', { name: 'Message Cascade' }) as HTMLTextAreaElement;
const press = async (name: string) => { await act(async () => { fireEvent.click(screen.getByRole('button', { name })); }); };
const key = async (k: string) => { await act(async () => { fireEvent.keyDown(box(), { key: k }); }); };

describe('dictating a message', () => {
  it('puts the words in the box, where they can be edited before sending', async () => {
    fireEvent.change(box(), { target: { value: 'Fix' } });
    box().setSelectionRange(3, 3);
    await press('Dictate');
    expect(screen.getByText('Listening')).toBeTruthy();
    // Already there while still listening, and not to be typed into: more is coming.
    await waitFor(() => expect(box().value).toBe('Fix the login bug.'));
    expect(box().readOnly).toBe(true);
    // Enter ends the recording rather than sending half a message.
    await key('Enter');
    expect(onSend).not.toHaveBeenCalled();
    expect(box().value).toBe('Fix the login bug.');
    expect(box().readOnly).toBe(false);
    await key('Enter');
    expect(onSend).toHaveBeenCalledWith(expect.objectContaining({ prompt: 'Fix the login bug.' }));
  });

  it('holds Send while words are on their way', async () => {
    fireEvent.change(box(), { target: { value: 'Fix' } });
    await press('Dictate');
    expect((screen.getByRole('button', { name: 'Send' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('drops the recording on Escape and leaves the text alone', async () => {
    fireEvent.change(box(), { target: { value: 'Fix' } });
    await press('Dictate');
    await waitFor(() => expect(box().value).toBe('Fix the login bug.'));
    await key('Escape');
    expect(recording.stop).toHaveBeenCalled();
    expect(box().value).toBe('Fix');
    expect(screen.queryByText('Listening')).toBeNull();
  });

  it('gives way to a starter prompt picked while listening', async () => {
    await press('Dictate');
    await waitFor(() => expect(box().value).toBe('the login bug.'));
    await act(async () => { rerender(composer({ text: 'Research: ', seq: 1 })); });
    expect(screen.queryByText('Listening')).toBeNull();
    expect(recording.stop).toHaveBeenCalled();
    engine.transcribe.mockResolvedValue('more words.');
    await act(async () => { await new Promise((r) => setTimeout(r, 600)); });
    expect(box().value).toBe('Research: ');
    expect(box().selectionStart).toBe('Research: '.length);
  });

  it('gives way to a starter prompt picked while the last words are on their way', async () => {
    let answer!: (text: string) => void;
    await press('Dictate');
    await waitFor(() => expect(box().value).toBe('the login bug.'));
    engine.transcribe.mockImplementationOnce(() => new Promise((r) => { answer = r; }));
    await key('Enter');
    await waitFor(() => expect(answer).toBeTruthy());
    await act(async () => { rerender(composer({ text: 'Research: ', seq: 1 })); });
    await act(async () => { answer('too late'); });
    expect(box().value).toBe('Research: ');
  });

  it('asks before the first download', async () => {
    downloaded = false;
    await press('Dictate');
    expect(screen.getByRole('group', { name: 'Download the speech model' }).textContent).toContain('never uploaded');
    expect(engine.download).not.toHaveBeenCalled();
    await press('Download');
    expect(engine.download).toHaveBeenCalled();
  });
});
