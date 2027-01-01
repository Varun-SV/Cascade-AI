import { useEffect, useRef, useState, type RefObject } from 'react';
import { ArrowUp, Plus, SlidersHorizontal, Square } from 'lucide-react';
import { useAppDispatch, useAppSelector, setActiveModelChat, setForceTier, type ChatAttachmentRef } from '../store/index.js';
import { DEPTHS } from '../lib/depth.js';
import { IMAGE_TYPES, MAX_FILES } from '../lib/attachments.js';
import { THINKING_LABELS, THINKING_LEVELS, loadThinkingLevel, saveThinkingLevel, thinkingUnavailable, type ThinkingLevel } from '../lib/thinking.js';
import { ChatGptPlanBadge } from './ChatGptPlan.js';
import { DictationButton, DictationStatus, type DictationControl } from './Dictation.js';
import { useOpened } from './Menu.js';
import { AttachmentChip } from './Message.js';
import { ModelPicker } from './ModelPicker.js';
import { PlacePicker } from './PlacePicker.js';

interface Props {
  boxRef: RefObject<HTMLTextAreaElement | null>;
  text: string;
  onText: (text: string) => void;
  files: ChatAttachmentRef[];
  onAddFiles: (files: File[]) => void;
  onRemoveFile: (id: string) => void;
  uploading: boolean;
  problem: string | null;
  dictation: DictationControl;
  running: boolean;
  canSend: boolean;
  onSend: (complete?: boolean) => void;
  onStop: () => void;
  compact?: boolean;
  /** What an empty chat's box says. */
  first?: boolean;
}

const picture = (f: File): boolean => (IMAGE_TYPES as readonly string[]).includes(f.type);

/** The message box, in the chat, beside the code and on the start page: what to say, and under it how it is to be done. */
export function Composer({ boxRef, text, onText, files, onAddFiles, onRemoveFile, uploading, problem, dictation, running, canSend, onSend, onStop, compact, first }: Props) {
  const dispatch = useAppDispatch();
  const model = useAppSelector((s) => s.app.activeModel.chat);
  const fileInput = useRef<HTMLInputElement>(null);
  const completeActive = useAppSelector((s) => s.app.completeActive);
  return (
    <div className="cx-box task-input-bar" onDragOver={(e) => { if (e.dataTransfer.types.includes('Files')) e.preventDefault(); }} onDrop={(e) => { const dropped = Array.from(e.dataTransfer.files).filter(picture); if (dropped.length) { e.preventDefault(); onAddFiles(dropped); } }}>
      {running && completeActive && <div role="status" className="cx-complete-active">⚠ Complete Autonomous · Running without prompts</div>}
      {(files.length > 0 || uploading || problem) && (
        <div className="cx-files">
          {files.map((f) => <AttachmentChip key={f.id} file={f} compact={compact} onRemove={() => onRemoveFile(f.id)} />)}
          {uploading && <span style={{ fontSize: 12.5, color: 'var(--text-muted)' }}>Adding…</span>}
          {problem && <span role="alert" style={{ fontSize: 12.5, color: 'var(--danger)' }}>{problem}</span>}
        </div>
      )}
      {dictation.supported && <DictationStatus />}
      <textarea
        ref={boxRef}
        aria-label="Message Cascade"
        value={text}
        readOnly={dictation.pending}
        rows={compact ? 1 : 2}
        onPaste={(e) => {
          const images = Array.from(e.clipboardData.files).filter(picture);
          if (images.length) { e.preventDefault(); onAddFiles(images); }
        }}
        onChange={(e) => onText(e.target.value)}
        onKeyDown={(e) => {
          // Enter that ends a word being composed (Japanese, Chinese…) is not one that sends.
          if (e.shiftKey || e.nativeEvent.isComposing) return;
          if (dictation.onKey(e.key)) e.preventDefault();
          else if (e.key === 'Enter') { e.preventDefault(); onSend(); }
        }}
        placeholder={running ? 'Ask for progress, change the task, or queue another' : first ? 'What would you like done?' : 'Ask for more, or something else'}
      />
      <div className="cx-tools">
        <input ref={fileInput} type="file" accept={IMAGE_TYPES.join(',')} multiple hidden onChange={(e) => { const list = Array.from(e.target.files ?? []); e.target.value = ''; onAddFiles(list); }} />
        <button type="button" className="cx-icon" aria-label="Add pictures" title="Add pictures" disabled={uploading || files.length >= MAX_FILES} onClick={() => fileInput.current?.click()}><Plus size={17} /></button>
        <ModelPicker value={model} onChange={(id) => dispatch(setActiveModelChat(id))} />
        <PlacePicker compact={compact} />
        <Options compact={compact} canRun={canSend && !running} onComplete={() => onSend(true)} text={text} files={files} />
        {!compact && <ChatGptPlanBadge model={model} />}
        <span className="is-last" />
        <DictationButton control={dictation} />
        {running && <button type="button" className="cx-round is-stop" aria-label="Stop" title="Stop" onClick={onStop}><Square size={12} fill="currentColor" /></button>}
        {(!running || text.trim()) && <button type="button" className="cx-round" aria-label="Send" title="Send (Enter)" disabled={!canSend} onClick={() => onSend()}><ArrowUp size={18} /></button>}
      </div>
    </div>
  );
}

/** One of a few, all to be seen: walked with the arrow keys. */
function Pick<T extends string>({ label, value, options, disabled, onPick }: { label: string; value: T; options: ReadonlyArray<{ value: T; label: string }>; disabled?: boolean; onPick: (value: T) => void }) {
  const walk = (e: React.KeyboardEvent) => {
    const step = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 0;
    if (!step || disabled) return;
    e.preventDefault();
    const to = (options.findIndex((o) => o.value === value) + step + options.length) % options.length;
    onPick(options[to]!.value);
    (e.currentTarget.children[to] as HTMLElement).focus();
  };
  return (
    <div role="radiogroup" aria-label={label} className="cx-pick" onKeyDown={walk}>
      {options.map((o) => <button key={o.value} type="button" role="radio" aria-checked={o.value === value} tabIndex={o.value === value ? 0 : -1} disabled={disabled} onClick={() => onPick(o.value)}>{o.label}</button>)}
    </div>
  );
}

/** How much of the organization works on it, and how long its models think. Kept for the next message. */
function Options({ compact, canRun, onComplete, text, files }: {
  compact?: boolean; canRun: boolean; onComplete: () => void; text: string; files: ChatAttachmentRef[];
}) {
  const dispatch = useAppDispatch();
  const { forceTier, showSettings, workspacePath, place, sessionId, activeSessionId, runActive, connected } = useAppSelector((s) => s.app);
  const { open, toggle, box, close } = useOpened<HTMLDivElement>();
  const [review, setReview] = useState(false);
  // Any change of chat, folder, sandbox or draft invalidates the warning.
  const draft = JSON.stringify([sessionId, activeSessionId, workspacePath, place, text, files.map((f) => f.id)]);
  useEffect(() => setReview(false), [open, draft, canRun, connected]);
  const ready = canRun && connected && (place !== 'here' || !!workspacePath);
  const [thinking, setThinking] = useState<ThinkingLevel>(() => loadThinkingLevel());
  const [noThinking, setNoThinking] = useState(false);
  // Settings is an overlay over this: read the providers again each time it closes, and when
  // another folder is opened, which has settings of its own.
  useEffect(() => {
    // With only Azure deployments set up, the setting would do nothing: they reject it.
    if (showSettings) return;
    let live = true;
    void window.cascade?.getSettings?.().then((s) => { if (live) setNoThinking(thinkingUnavailable(s.providersWithKey)); }).catch(() => {});
    return () => { live = false; };
  }, [showSettings, workspacePath]);

  const depth = DEPTHS.find((d) => d.value === forceTier) ?? DEPTHS[0]!;
  const chosen = [forceTier !== 'auto' && depth.label, !noThinking && thinking !== 'auto' && THINKING_LABELS[thinking]].filter(Boolean).join(' · ');
  return (
    <div ref={box}>
      <button type="button" className="cx-icon" aria-haspopup="dialog" aria-expanded={open} aria-label={`Options${chosen ? `: ${chosen}` : ''}`} title="How it is to be done" onClick={toggle}>
        <SlidersHorizontal size={15} />{!compact && (chosen || 'Options')}
      </button>
      {open && (
        <div role="dialog" aria-label="Options" className="cx-menu cx-options">
          {review && ready ? (
            <section className="cx-complete">
              <h3>⚠ Complete Autonomous · One run</h3>
              <strong>{place === 'here' ? workspacePath : place === 'python' ? 'Python sandbox' : 'Linux sandbox'}</strong>
              <p className="cx-complete-task">{text}</p>
              <p>Cascade can run commands, change or delete files and send data without asking. Some actions can’t be undone.</p>
              {place === 'here' && <p>Only proceed in a trusted folder. Without a sandbox, commands run with your computer permissions.</p>}
              <p>Spending limits still apply. Use Stop to end this run.</p>
              <div>
                <button type="button" className="cx-btn" onClick={close}>Cancel</button>
                <button type="button" className="cx-btn is-no" onClick={() => { close(); onComplete(); }}>Run without prompts</button>
              </div>
            </section>
          ) : <>
          <section>
            <h3>Depth</h3>
            <Pick label="Depth" value={forceTier} options={DEPTHS} onPick={(v) => dispatch(setForceTier(v))} />
            <p>{depth.help}.</p>
          </section>
          <section>
            <h3>Thinking</h3>
            <Pick label="Thinking" value={noThinking ? 'auto' : thinking} disabled={noThinking} options={THINKING_LEVELS.map((value) => ({ value, label: THINKING_LABELS[value].replace(/^Thinking: /, '') }))} onPick={(v) => { setThinking(v); saveThinkingLevel(v); }} />
            <p>{noThinking ? "Not available: Azure deployments don't take this setting." : 'How long the models think before they answer. Longer costs more.'}</p>
          </section>
          {!runActive && <section>
            <button type="button" className="cx-btn" disabled={!ready} onClick={() => setReview(true)}>⚠ Complete Autonomous</button>
            <p>{ready ? 'Review this task before running it without prompts.' : 'Enter a task while connected to use this mode once.'}</p>
          </section>}
          </>}
        </div>
      )}
    </div>
  );
}
