import { useEffect, useRef, useState, useSyncExternalStore, type CSSProperties, type ReactNode, type RefObject } from 'react';
import { Check, Loader2, Mic, X } from 'lucide-react';
import { DOWNLOAD_QUESTION, detectSpeechSupport, intoBox, pageDictation, percent, recordingClock, type DictationState } from '@cascade/speech';

export interface DictationControl {
  supported: boolean;
  stage: DictationState['stage'];
  /** Words are being written into the box: it can be neither edited nor sent until they are done. */
  pending: boolean;
  /** Whether any of the message was dictated; asking starts it afresh, for the next message. */
  takeDictated: () => boolean;
  /** Enter finishes a recording and Escape drops it. True when the key was used up. */
  onKey: (key: string) => boolean;
}

/** Dictation for a message box. `owner` is what the box is showing: a recording ends when that changes. */
export function useDictation(
  value: string, setValue: (text: string) => void, box: RefObject<HTMLTextAreaElement | null>, owner = '',
): DictationControl {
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
  }, [dictation, box, owner]);
  // The stage alone: the level changes some twenty times a second.
  const stage = useSyncExternalStore(dictation.subscribe, () => dictation.state().stage);
  const [supported] = useState(() => detectSpeechSupport().supported);
  const pending = stage === 'starting' || stage === 'recording' || stage === 'transcribing';
  return {
    supported, stage, pending,
    takeDictated: () => { const was = dictated.current; dictated.current = false; return was; },
    onKey: (key) => {
      if (key === 'Enter' && stage === 'recording') { void dictation.finish(); return true; }
      if (key === 'Escape' && pending) { dictation.cancel(); return true; }
      return false;
    },
  };
}

export function DictationButton({ control, size, icon }: { control: DictationControl; size: number; icon: number }) {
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
      disabled={working}
      onClick={() => void (recording ? pageDictation().finish() : pageDictation().start())}
      style={{
        width: size, height: size, flexShrink: 0, display: 'flex', alignItems: 'center', justifyContent: 'center',
        background: 'var(--bg-raised)', color: recording ? 'var(--danger)' : 'var(--text-muted)',
        border: `1px solid ${recording ? 'var(--danger)' : 'var(--border)'}`, borderRadius: 'var(--radius-md)',
        cursor: working ? 'default' : 'pointer',
      }}
    >
      {working ? <Loader2 size={icon} style={{ animation: 'spin 1s linear infinite' }} /> : <Mic size={icon} />}
    </button>
  );
}

/** What dictation is doing, or asking, in a row above the message box. */
export function DictationStatus() {
  const dictation = pageDictation();
  const state = useSyncExternalStore(dictation.subscribe, dictation.state);
  const cancel = () => dictation.cancel();

  if (state.stage === 'idle' || state.stage === 'starting') return null;
  if (state.stage === 'needs-model') {
    return (
      <div role="group" aria-label="Download the speech model" style={{ ...strip, display: 'block', lineHeight: 1.5 }}>
        {DOWNLOAD_QUESTION}
        <div style={{ display: 'flex', gap: 8, marginTop: 8 }}>
          <button type="button" autoFocus onClick={() => void dictation.download()} style={{ ...button, background: 'var(--accent)', color: '#fff', borderColor: 'transparent' }}>Download</button>
          <button type="button" onClick={cancel} style={button}>Not now</button>
        </div>
      </div>
    );
  }
  if (state.stage === 'failed') {
    return <Strip onCancel={cancel} cancelLabel="Dismiss"><span role="alert" style={{ color: 'var(--danger)' }}>{state.message}</span></Strip>;
  }
  if (state.stage === 'recording') {
    return (
      <Strip onCancel={cancel} cancelLabel="Discard recording" done={() => void dictation.finish()}>
        <span aria-hidden="true" style={{ width: 8, height: 8, borderRadius: '50%', background: 'var(--danger)', flexShrink: 0 }} />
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
      {(downloading || state.share > 0) && <span style={mono}>{percent(state.share)}</span>}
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
  return <span aria-hidden="true" style={mono}>{recordingClock(now - since)}</span>;
}

/** The sound itself, moving along as it comes in: not a bar, which would look like progress. */
function Wave({ levels }: { levels: readonly number[] }) {
  return (
    <span aria-hidden="true" style={{ display: 'flex', alignItems: 'center', gap: 2, height: 18, flexShrink: 1, overflow: 'hidden' }}>
      {levels.map((level, i) => (
        <span key={i} style={{ width: 2, flexShrink: 0, borderRadius: 1, background: 'var(--accent)', height: `${Math.max(12, Math.round(level * 100))}%` }} />
      ))}
    </span>
  );
}

function Bar({ share }: { share: number }) {
  return (
    <span aria-hidden="true" style={{ flex: 1, minWidth: 32, height: 4, borderRadius: 2, overflow: 'hidden', background: 'var(--border)' }}>
      <span style={{ display: 'block', height: '100%', width: `${Math.round(share * 100)}%`, background: 'var(--accent)', transition: 'width 0.1s' }} />
    </span>
  );
}

function Strip({ children, onCancel, cancelLabel, done }: { children: ReactNode; onCancel: () => void; cancelLabel: string; done?: () => void }) {
  return (
    <div style={strip}>
      {children}
      <span style={{ marginLeft: 'auto', display: 'flex', gap: 4, flexShrink: 0 }}>
        <button type="button" aria-label={cancelLabel} title={cancelLabel} onClick={onCancel} style={iconButton}><X size={14} /></button>
        {done && <button type="button" aria-label="Done" title="Done" onClick={done} style={{ ...iconButton, color: 'var(--accent)' }}><Check size={15} /></button>}
      </span>
    </div>
  );
}

const strip: CSSProperties = {
  display: 'flex', alignItems: 'center', gap: 10, padding: '8px 12px', borderTop: '1px solid var(--border)',
  background: 'var(--bg-surface)', color: 'var(--text-muted)', fontSize: 12, flexShrink: 0,
};
const mono: CSSProperties = { fontFamily: 'var(--font-mono)', fontSize: 11 };
const button: CSSProperties = {
  padding: '5px 12px', fontSize: 12, fontFamily: 'inherit', cursor: 'pointer', borderRadius: 'var(--radius-sm)',
  background: 'var(--bg-raised)', color: 'var(--text)', border: '1px solid var(--border)',
};
const iconButton: CSSProperties = {
  display: 'flex', padding: 4, background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text-muted)',
};
