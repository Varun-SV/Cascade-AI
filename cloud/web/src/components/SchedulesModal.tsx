import { useCallback, useEffect, useState } from 'react';
import { Bell, CalendarClock, Loader2, MessageSquare, Pencil, Play, Plus, Trash2 } from 'lucide-react';
import Modal from './Modal.js';
import { useNotifications } from './NotificationsRow.js';
import {
  createSchedule, deleteSchedule, fetchSchedules, runScheduleNow, saveAppProviderKeys, updateSchedule,
  type Schedule, type ScheduleInput, type ScheduleKeys, type ScheduleRule,
} from '../lib/api.js';
import type { ProviderConfig } from '../lib/types.js';

const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const two = (n: number) => String(n).padStart(2, '0');
const nth = (n: number) => `${n}${n % 100 >= 11 && n % 100 <= 13 ? 'th' : ['th', 'st', 'nd', 'rd'][n % 10] ?? 'th'}`;

/** "Every weekday at 08:30". */
export function ruleInWords(rule: ScheduleRule): string {
  if (rule.every === 'hour') return rule.minute === 0 ? 'Every hour, on the hour' : `Every hour at ${rule.minute} past`;
  const time = `at ${two(rule.hour)}:${two(rule.minute)}`;
  if (rule.every === 'week') return `Every ${DAYS[rule.day]} ${time}`;
  if (rule.every === 'month') return `On the ${nth(rule.day)} of every month ${time}`;
  return `Every ${rule.every} ${time}`;
}

const whenText = (at: number) => new Date(at).toLocaleString(undefined, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const myZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';

const IDEAS: Array<Pick<ScheduleInput, 'name' | 'prompt' | 'rule'>> = [
  { name: 'Morning briefing', prompt: 'Search the web for the most important news since yesterday about [your topics]. Give me five short points with links, and say why each matters.', rule: { every: 'weekday', hour: 8, minute: 0 } },
  { name: 'Watch a price', prompt: 'Look up the current price of [product] at the main shops. Tell me the lowest one with a link, and whether it changed since last time.', rule: { every: 'day', hour: 18, minute: 0 } },
  { name: 'Weekly round-up', prompt: 'Find what is new this week in [your field]: releases, papers, notable posts. Group them and link each one.', rule: { every: 'week', day: 5, hour: 16, minute: 0 } },
];

export default function SchedulesModal({ providers, onOpenChat, onClose, refreshSignal }: {
  /** The model keys in this browser, which the person may save on the server for these tasks. */
  providers: ProviderConfig[];
  onOpenChat: (conversationId: string) => void;
  onClose: () => void;
  /** Changes when a task has just run. */
  refreshSignal?: unknown;
}) {
  const [schedules, setSchedules] = useState<Schedule[] | null>(null);
  const [keys, setKeys] = useState<ScheduleKeys>('server');
  const [limit, setLimit] = useState(Infinity);
  const [editing, setEditing] = useState<Schedule | 'new' | null>(null);
  const [draft, setDraft] = useState<Partial<ScheduleInput>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const notifications = useNotifications();

  const load = useCallback(async () => {
    try {
      const got = await fetchSchedules();
      setSchedules(got.schedules);
      setKeys(got.keys);
      setLimit(got.limit);
    } catch (e) { setError(e instanceof Error ? e.message : 'Could not load your scheduled tasks.'); }
  }, []);
  useEffect(() => { void load(); }, [load, refreshSignal]);

  async function act(what: string, work: () => Promise<unknown>) {
    setBusy(what);
    setError(null);
    try { await work(); await load(); } catch (e) { setError(e instanceof Error ? e.message : 'That did not work. Try again.'); } finally { setBusy(null); }
  }

  if (editing) {
    return (
      <Modal title={editing === 'new' ? 'New scheduled task' : 'Change this task'} onClose={onClose} maxWidth="max-w-xl">
        <ScheduleForm
          initial={editing === 'new' ? draft : editing}
          onCancel={() => setEditing(null)}
          onSave={async (input) => {
            await (editing === 'new' ? createSchedule(input) : updateSchedule(editing.id, input));
            setEditing(null);
            await load();
          }}
        />
      </Modal>
    );
  }

  return (
    <Modal title="Scheduled tasks" onClose={onClose} maxWidth="max-w-xl">
      <div className="flex flex-col gap-4 px-5 pb-5 text-[14px] leading-snug text-ink-300">
        <p className="m-0">Cascade does these by itself, with your computer off too, and keeps each one&apos;s answers in one chat. Every run counts as one of your runs for the day.</p>

        {(keys === 'none' || keys === 'unavailable') && (
          <div role="group" aria-label="Model keys for scheduled tasks" className="rounded-xl bg-sunk p-3.5 text-ink-200">
            {keys === 'unavailable'
              ? <p className="m-0">This server doesn&apos;t keep model keys, so scheduled tasks can&apos;t run here. Whoever runs it can turn that on with <code>APP_PROVIDER_KEYS_SECRET</code>.</p>
              : (
                <>
                  <p className="m-0">Your model keys are only in this browser, which may be closed when a task is due. To run tasks, save them on the server too: encrypted, used only for your scheduled tasks and the apps you connect, and never shown again. You can remove them under Settings → Connected apps.</p>
                  <button
                    type="button" disabled={busy !== null || providers.length === 0} className="cz-btn cz-btn-sm mt-3"
                    onClick={() => void act('keys', () => saveAppProviderKeys(providers))}
                  >
                    Save my keys on the server
                  </button>
                  {providers.length === 0 && <p className="mb-0 mt-2 text-ink-400">Add a key under API keys first.</p>}
                </>
              )}
          </div>
        )}

        {notifications.state === 'off' && !!schedules?.length && (
          <button type="button" disabled={notifications.busy} onClick={() => void notifications.change(true)} className="cz-btn cz-btn-ghost cz-btn-sm self-start">
            <Bell size={14} /> Tell me in this browser when one is done
          </button>
        )}
        {(error ?? notifications.error) && <p role="alert" className="m-0 text-danger-500">{error ?? notifications.error}</p>}

        {schedules === null && !error && <Loader2 size={17} className="animate-spin" aria-label="Loading" />}
        {schedules?.map((s) => (
          <div key={s.id} data-testid="schedule" className="flex flex-col gap-2 rounded-xl p-3.5" style={{ boxShadow: 'inset 0 0 0 1px rgb(var(--c-elev) / 0.14)' }}>
            <div className="flex items-center gap-2.5">
              <b className="min-w-0 flex-1 truncate font-medium text-ink-50">{s.name}</b>
              <button
                type="button" role="switch" aria-checked={s.enabled} aria-label={`${s.name} is on`} data-on={s.enabled} disabled={busy !== null} className="cz-switch"
                onClick={() => void act(s.id, () => updateSchedule(s.id, { name: s.name, prompt: s.prompt, rule: s.rule, timeZone: s.timeZone, webSearch: s.webSearch, connectors: s.connectors, enabled: !s.enabled }))}
              />
            </div>
            <span>
              {ruleInWords(s.rule)}{s.timeZone !== myZone() && ` (${s.timeZone})`}
              {s.enabled ? ` · next ${whenText(s.nextAt)}` : ' · paused'}
            </span>
            {s.lastStatus === 'running' && <span role="status" className="flex items-center gap-2 text-accent-500"><Loader2 size={13} className="animate-spin" /> Running now</span>}
            {s.lastStatus === 'done' && s.lastAt !== null && <span className="text-ink-400">Last run {whenText(s.lastAt)}</span>}
            {s.lastStatus === 'failed' && s.lastAt !== null && <span className="text-danger-500">{whenText(s.lastAt)}: {s.lastError}</span>}
            <div className="-ml-1.5 flex flex-wrap gap-1">
              {s.conversationId && <button type="button" onClick={() => onOpenChat(s.conversationId!)} className="cz-btn cz-btn-quiet cz-btn-sm"><MessageSquare size={14} /> Answers</button>}
              <button type="button" disabled={busy !== null || s.lastStatus === 'running'} onClick={() => void act(s.id, () => runScheduleNow(s.id))} className="cz-btn cz-btn-quiet cz-btn-sm"><Play size={14} /> Run now</button>
              <button type="button" onClick={() => setEditing(s)} className="cz-btn cz-btn-quiet cz-btn-sm"><Pencil size={14} /> Change</button>
              <button
                type="button" aria-label={`Delete ${s.name}`} disabled={busy !== null} className="cz-btn cz-btn-quiet cz-btn-sm"
                onClick={() => { if (window.confirm(`Delete “${s.name}”? The chat with its answers stays.`)) void act(s.id, () => deleteSchedule(s.id)); }}
              >
                <Trash2 size={14} />
              </button>
            </div>
          </div>
        ))}

        {schedules?.length === 0 && (
          <div className="flex flex-col gap-2">
            <span className="text-ink-400">Start from one of these, or write your own:</span>
            {IDEAS.map((idea) => (
              <button
                key={idea.name} type="button" onClick={() => { setDraft(idea); setEditing('new'); }}
                className="flex items-center gap-3 rounded-xl px-3.5 py-2.5 text-left hover:bg-elev/[0.05]" style={{ boxShadow: 'inset 0 0 0 1px rgb(var(--c-elev) / 0.14)' }}
              >
                <CalendarClock size={17} className="shrink-0" />
                <span><b className="block font-medium text-ink-50">{idea.name}</b>{ruleInWords(idea.rule)}</span>
              </button>
            ))}
          </div>
        )}
        {schedules && schedules.length < limit && (
          <button type="button" onClick={() => { setDraft({}); setEditing('new'); }} className="cz-btn self-start"><Plus size={15} /> New task</button>
        )}
      </div>
    </Modal>
  );
}

function ScheduleForm({ initial, onSave, onCancel }: { initial: Partial<ScheduleInput>; onSave: (input: ScheduleInput) => Promise<void>; onCancel: () => void }) {
  const [name, setName] = useState(initial.name ?? '');
  const [prompt, setPrompt] = useState(initial.prompt ?? '');
  const [rule, setRule] = useState<ScheduleRule>(initial.rule ?? { every: 'day', hour: 9, minute: 0 });
  const [webSearch, setWebSearch] = useState(initial.webSearch ?? true);
  const [connectors, setConnectors] = useState(initial.connectors ?? false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const timeZone = initial.timeZone ?? myZone();
  const time = rule.every === 'hour' ? null : `${two(rule.hour)}:${two(rule.minute)}`;

  const setEvery = (every: ScheduleRule['every']) => {
    const { hour, minute } = rule.every === 'hour' ? { hour: 9, minute: rule.minute } : rule;
    setRule(every === 'hour' ? { every, minute } : every === 'week' ? { every, day: 1, hour, minute } : every === 'month' ? { every, day: 1, hour, minute } : { every, hour, minute });
  };

  return (
    <form
      className="flex flex-col gap-3.5 px-5 pb-5 text-[14px] text-ink-300"
      onSubmit={(e) => {
        e.preventDefault();
        setBusy(true);
        setError(null);
        onSave({ name, prompt, rule, timeZone, webSearch, connectors, enabled: initial.enabled ?? true })
          .catch((err: unknown) => { setError(err instanceof Error ? err.message : 'Could not save it. Try again.'); setBusy(false); });
      }}
    >
      <label className="flex flex-col gap-1.5">
        Name
        <input autoFocus value={name} maxLength={80} onChange={(e) => setName(e.target.value)} className="cz-field" />
      </label>
      <label className="flex flex-col gap-1.5">
        What should Cascade do?
        <textarea value={prompt} rows={5} maxLength={20000} onChange={(e) => setPrompt(e.target.value)} className="cz-field h-auto resize-y py-2.5" />
      </label>
      <div className="flex flex-wrap items-end gap-2.5">
        <label className="flex flex-col gap-1.5">
          How often
          <select value={rule.every} onChange={(e) => setEvery(e.target.value as ScheduleRule['every'])} className="cz-field w-auto">
            <option value="hour">Every hour</option>
            <option value="day">Every day</option>
            <option value="weekday">Every weekday</option>
            <option value="week">Every week</option>
            <option value="month">Every month</option>
          </select>
        </label>
        {rule.every === 'week' && (
          <label className="flex flex-col gap-1.5">
            On
            <select value={rule.day} onChange={(e) => setRule({ ...rule, day: Number(e.target.value) })} className="cz-field w-auto">
              {DAYS.map((d, i) => <option key={d} value={i}>{d}</option>)}
            </select>
          </label>
        )}
        {rule.every === 'month' && (
          <label className="flex flex-col gap-1.5">
            On the
            <select value={rule.day} onChange={(e) => setRule({ ...rule, day: Number(e.target.value) })} className="cz-field w-auto">
              {Array.from({ length: 31 }, (_, i) => <option key={i} value={i + 1}>{nth(i + 1)}</option>)}
            </select>
          </label>
        )}
        {rule.every === 'hour' ? (
          <label className="flex flex-col gap-1.5">
            Minutes past
            <input type="number" min={0} max={59} required value={rule.minute} onChange={(e) => setRule({ ...rule, minute: Math.min(59, Math.max(0, Math.floor(Number(e.target.value)) || 0)) })} className="cz-field w-20" />
          </label>
        ) : (
          <label className="flex flex-col gap-1.5">
            At
            <input
              type="time" required value={time ?? ''} className="cz-field w-auto"
              onChange={(e) => { const [hour, minute] = e.target.value.split(':').map(Number); if (hour !== undefined && minute !== undefined) setRule({ ...rule, hour, minute }); }}
            />
          </label>
        )}
        <span className="pb-2.5 text-[12.5px] text-ink-500">{timeZone}</span>
      </div>
      <label className="flex items-center gap-2.5 text-ink-100">
        <input type="checkbox" checked={webSearch} onChange={(e) => setWebSearch(e.target.checked)} /> It may search the web
      </label>
      <label className="flex items-start gap-2.5 text-ink-100">
        <input type="checkbox" checked={connectors} onChange={(e) => setConnectors(e.target.checked)} className="mt-1" />
        <span>It may use my connectors<span className="block text-[12.5px] text-ink-500">It then acts in those apps with nobody watching, and what it reads on the web could mislead it.</span></span>
      </label>
      {error && <p role="alert" className="m-0 text-danger-500">{error}</p>}
      <div className="flex gap-2">
        <button type="submit" disabled={busy || !name.trim() || !prompt.trim()} className="cz-btn">Save</button>
        <button type="button" onClick={onCancel} className="cz-btn cz-btn-quiet">Cancel</button>
      </div>
    </form>
  );
}
