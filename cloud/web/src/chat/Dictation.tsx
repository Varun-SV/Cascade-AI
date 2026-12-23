import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode, type RefObject } from 'react';
import clsx from 'clsx';
import { Check, Loader2, Mic, X } from 'lucide-react';
import { DOWNLOAD_QUESTION, detectSpeechSupport, intoBox, pageDictation, percent, recordingClock, type DictationState } from '@cascade/speech';

export interface DictationControl {
  /** Whether this device can do it at all; without that there is no microphone button. */
  supported: boolean;
  stage: DictationState['stage'];
  /** Words are being written into the box: it can be neither edited nor sent until they are done. */
  pending: boolean;
  /** Whether any of the message was dictated; asking starts it afresh, for the next message. */
  takeDictated: () => boolean;
}

/**
 * Dictation for a message box. Follows only the stage, not the microphone's level, which
 * changes some twenty times a second and would redraw the whole composer each time.
 */
export function useDictation(value: string, setValue: (text: string) => void, box: RefObject<HTMLTextAreaElement | null>): DictationControl {
  const dictation = pageDictation();
  const latest = useRef({ value, setValue });
  useEffect(() => { latest.current = { value, setValue }; });
  const dictated = useRef(false);
  useEffect(() => {
    const target = intoBox({
      read() {
        const { value: text } = latest.current;
        return { text, start: box.current?.selectionStart ?? text.length, end: box.current?.selectionEnd ?? text.length };
      },
      write(text, caret) {
        latest.current.setValue(text);
        if (caret === undefined) return;
        requestAnimationFrame(() => {
          // Something else may have been put there in the meantime, with a cursor of its own.
          if (box.current?.value !== text) return;
          box.current.focus();
          box.current.setSelectionRange(caret, caret);
        });
      },
    });
    return dictation.attach({ ...target, end(keep) { target.end(keep); if (keep) dictated.current = true; } });
  }, [dictation, box]);
  const stage = useSyncExternalStore(dictation.subscribe, () => dictation.state().stage);
  const [supported] = useState(() => detectSpeechSupport().supported);
  return { supported, stage, takeDictated: () => { const was = dictated.current; dictated.current = false; return was; }, pending: stage === 'starting' || stage === 'recording' || stage === 'transcribing' };
}

export function DictationButton({ control, disabled }: { control: DictationControl; disabled?: boolean }) {
  if (!control.supported) return null;
  const { stage } = control;
  const recording = stage === 'recording';
  const working = stage === 'starting' || stage === 'transcribing' || stage === 'downloading';
  return (
    <button
      type="button"
      aria-label={recording ? 'Finish dictating' : 'Dictate'}
      title={recording ? 'Finish (Enter)' : 'Speak instead of typing'}
      aria-pressed={recording}
      disabled={disabled || working}
      onClick={() => void (recording ? pageDictation().finish() : pageDictation().start())}
      className={clsx('cz-ib shrink-0', recording && 'text-danger-500')}
    >
      {working ? <Loader2 size={17} className="animate-spin" /> : <Mic size={17} />}
    </button>
  );
}

/** What dictation is doing, or asking, in a row inside the composer. */
export function DictationStatus() {
  const dictation = pageDictation();
  const state = useSyncExternalStore(dictation.subscribe, dictation.state);
  const cancel = () => dictation.cancel();

  if (state.stage === 'idle' || state.stage === 'starting') return null;
  if (state.stage === 'needs-model') {
    return (
      <div role="group" aria-label="Download the speech model" className="mx-1 mb-1 rounded-xl bg-sunk p-3 text-[13px] leading-snug text-ink-200">
        <p className="m-0">{DOWNLOAD_QUESTION}</p>
        <div className="mt-2.5 flex gap-2">
          <button type="button" autoFocus onClick={() => void dictation.download()} className="cz-btn cz-btn-sm">Download</button>
          <button type="button" onClick={cancel} className="cz-btn cz-btn-ghost cz-btn-sm">Not now</button>
        </div>
      </div>
    );
  }
  if (state.stage === 'failed') {
    return <Strip onCancel={cancel} cancelLabel="Dismiss"><span role="alert" className="text-danger-500">{state.message}</span></Strip>;
  }
  if (state.stage === 'recording') {
    return (
      <Strip onCancel={cancel} cancelLabel="Discard recording" done={() => void dictation.finish()}>
        <span className="h-2 w-2 shrink-0 rounded-full bg-danger-500" aria-hidden="true" />
        <span role="status">Listening</span>
        <Elapsed since={state.startedAt} />
        <Wave levels={state.levels} />
      </Strip>
    );
  }
  const downloading = state.stage === 'downloading';
  return (
    <Strip onCancel={cancel} cancelLabel={downloading ? 'Cancel download' : 'Discard recording'}>
      <span role="status">{downloading ? 'Downloading the speech model' : 'Writing down the last words'}</span>
      {/* A short recording is one piece: 0% would stand there until it is done. */}
      {(downloading || state.share > 0) && <span className="font-mono text-[12px] text-ink-400">{percent(state.share)}</span>}
      <Bar share={state.share} />
    </Strip>
  );
}

function Elapsed({ since }: { since: number }) {
  const [now, setNow] = useState(since);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(timer);
  }, []);
  return <span className="font-mono text-[12px] text-ink-400" aria-hidden="true">{recordingClock(now - since)}</span>;
}

/** The sound itself, moving along as it comes in: not a bar, which would look like progress. */
function Wave({ levels }: { levels: readonly number[] }) {
  return (
    <span className="flex h-5 shrink items-center gap-0.5 overflow-hidden" aria-hidden="true">
      {levels.map((level, i) => (
        <span key={i} className="w-0.5 shrink-0 rounded-full bg-accent-500" style={{ height: `${Math.max(12, Math.round(level * 100))}%` }} />
      ))}
    </span>
  );
}

function Bar({ share }: { share: number }) {
  return (
    <span className="h-1 min-w-8 flex-1 overflow-hidden rounded-full bg-elev/10" aria-hidden="true">
      <span className="block h-full rounded-full bg-accent-500 transition-[width] duration-100" style={{ width: `${Math.round(share * 100)}%` }} />
    </span>
  );
}

function Strip({ children, onCancel, cancelLabel, done }: { children: ReactNode; onCancel: () => void; cancelLabel: string; done?: () => void }) {
  return (
    <div className="mx-1 mb-1 flex min-h-9 items-center gap-2.5 rounded-xl bg-sunk px-3 py-1 text-[13px] text-ink-200">
      {children}
      <span className="ml-auto flex shrink-0 gap-0.5">
        <button type="button" aria-label={cancelLabel} title={cancelLabel} onClick={onCancel} className="cz-ib h-7 w-7"><X size={15} /></button>
        {done && <button type="button" aria-label="Done" title="Done" onClick={done} className="cz-ib h-7 w-7 text-accent-500"><Check size={16} /></button>}
      </span>
    </div>
  );
}
