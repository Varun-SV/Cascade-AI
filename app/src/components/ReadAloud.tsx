import { useState, useSyncExternalStore } from 'react';
import { Square, Volume2 } from 'lucide-react';
import { autoRead, pageVoice, setAutoRead, type AutoRead } from '@cascade/speech';

/** Reads an answer aloud with this computer's own voice; the same button stops it. */
export function ReadAloudButton({ text }: { text: string }) {
  const voice = pageVoice();
  const { reading, problem } = useSyncExternalStore(voice.subscribe, voice.state);
  if (!voice.supported()) return null;
  const mine = reading === text;
  const label = mine ? 'Stop reading' : 'Read aloud';
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, marginTop: 4 }}>
      <button
        type="button" aria-label={label} title={label} aria-pressed={mine}
        onClick={() => { if (mine) voice.stop(); else void voice.read(text); }}
        style={{ display: 'inline-flex', padding: 3, background: 'none', border: 'none', borderRadius: 5, cursor: 'pointer', color: mine ? 'var(--accent)' : 'var(--text-dim)' }}
      >
        {mine ? <Square size={12} /> : <Volume2 size={14} />}
      </button>
      {problem?.answer === text && <span role="alert" style={{ fontSize: 11, color: 'var(--text-muted)' }}>{problem.message}</span>}
    </span>
  );
}

/** When answers are read by themselves. */
export function ReadAloudRow() {
  const [when, setWhen] = useState<AutoRead>(() => autoRead());
  if (!pageVoice().supported()) return null;
  return (
    <label style={{ borderTop: '1px solid var(--border)', marginTop: 4, paddingTop: 12, display: 'flex', alignItems: 'center', gap: 12 }}>
      <span style={{ fontSize: 11, color: 'var(--text-muted)', lineHeight: 1.5, flex: 1 }}>
        <b>Read answers aloud.</b> By themselves, once they are complete, in this computer&apos;s own voice. Every answer also has a button for it.
      </span>
      <select
        value={when} onChange={(e) => { const v = e.target.value as AutoRead; setWhen(v); setAutoRead(v); }}
        style={{ background: 'var(--bg-raised)', border: '1px solid var(--border)', borderRadius: 6, color: 'var(--text)', padding: '7px 8px', fontSize: 12 }}
      >
        <option value="never">Never</option>
        <option value="dictated">If I dictated the message</option>
        <option value="always">Always</option>
      </select>
    </label>
  );
}
