import { useEffect, useState, type ReactNode } from 'react';
import clsx from 'clsx';
import {
  Brain, Upload, Plug, KeyRound, Settings, MonitorSmartphone, BookOpen, LogOut, Gem, ChevronRight,
} from 'lucide-react';
import Sheet from '../components/Sheet.js';
import { fetchMemories, fetchSpendReport, type UsageInfo } from '../lib/api.js';

interface Props {
  name: string;
  usage: UsageInfo | null;
  onClose: () => void;
  onOpenUpgrade: () => void;
  onOpenSpend: () => void;
  onOpenMemory: () => void;
  onImport: () => void;
  onOpenConnectors: () => void;
  onOpenKeys: () => void;
  onOpenSettings: () => void;
  onOpenContinue: () => void;
  onLogout: () => void;
}

/**
 * The account sheet on a phone: who is signed in, today's usage in plain words, then the
 * settings in three short groups. Token counts and the tier mix live on Spend & savings,
 * one tap away, rather than here.
 */
export default function AccountSheet({
  name, usage, onClose, onOpenUpgrade, onOpenSpend, onOpenMemory, onImport,
  onOpenConnectors, onOpenKeys, onOpenSettings, onOpenContinue, onLogout,
}: Props) {
  const [memories, setMemories] = useState<number | null>(null);
  const [saved, setSaved] = useState<number | null>(null);

  useEffect(() => {
    let current = true;
    fetchMemories().then((r) => { if (current) setMemories(r.memories.length); }).catch(() => {});
    fetchSpendReport('today').then((r) => { if (current) setSaved(r.totals.savedUsd); }).catch(() => {});
    return () => { current = false; };
  }, []);

  /** Closes the sheet, then does the thing. */
  const go = (fn: () => void) => () => { onClose(); fn(); };

  const free = !usage?.plan || usage.plan === 'free';
  const plan = usage?.plan ? `${usage.plan.charAt(0).toUpperCase()}${usage.plan.slice(1)} plan` : null;
  const atLimit = usage ? usage.dailyRuns >= usage.dailyRunLimit : false;
  const share = usage && usage.dailyRunLimit > 0 ? Math.min(1, usage.dailyRuns / usage.dailyRunLimit) : 0;

  return (
    <Sheet title="Account" onClose={onClose}>
      <div className="flex items-center gap-3 px-2 pb-3 pt-1">
        <Avatar name={name} size={40} />
        <div className="min-w-0 flex-1">
          <div className="truncate text-[16px] font-semibold text-ink-50">{name}</div>
          {plan && <div className="text-[12.5px] text-ink-400">{plan}</div>}
        </div>
        <button
          type="button"
          onClick={go(onOpenUpgrade)}
          className="mr-1 flex h-8 shrink-0 items-center gap-1.5 rounded-full px-3 text-[13px] font-semibold text-ink-50 ring-1 ring-accent-400"
        >
          <Gem size={14} /> {free ? 'Upgrade' : 'Manage plan'}
        </button>
      </div>

      {usage && (
        <div className="mx-2 grid grid-cols-2 gap-x-4 gap-y-1.5 rounded-2xl bg-sunk px-3.5 py-3">
          <div>
            <div className="text-[12px] text-ink-400">Runs today</div>
            <div className={clsx('text-[17px] font-semibold', atLimit ? 'text-danger-500' : 'text-ink-50')}>
              {usage.dailyRuns} of {usage.dailyRunLimit}
            </div>
          </div>
          {saved !== null && (
            <div>
              <div className="text-[12px] text-ink-400">Saved today</div>
              <div className="text-[17px] font-semibold text-t3">${saved.toFixed(2)}</div>
            </div>
          )}
          <div className="col-span-2 my-1 h-[3px] overflow-hidden rounded-full bg-elev/10" aria-hidden="true">
            <div className={clsx('h-full', atLimit ? 'bg-danger-500' : 'bg-accent-400')} style={{ width: `${share * 100}%` }} />
          </div>
          <button
            type="button"
            onClick={go(onOpenSpend)}
            className="col-span-2 flex items-center gap-1 justify-self-start text-[13px] text-accent-300"
          >
            Spend &amp; savings <ChevronRight size={13} />
          </button>
        </div>
      )}

      <Group label="Your data">
        <Row icon={<Brain size={18} />} label="Memory" value={memories ?? undefined} onClick={go(onOpenMemory)} />
        <Row icon={<Upload size={18} />} label="Import chats or memories" onClick={go(onImport)} />
      </Group>
      <Group label="Setup">
        <Row icon={<Plug size={18} />} label="Connections" onClick={go(onOpenConnectors)} />
        <Row icon={<KeyRound size={18} />} label="API keys" onClick={go(onOpenKeys)} />
        <Row icon={<Settings size={18} />} label="Settings" onClick={go(onOpenSettings)} />
      </Group>
      <Group label="More">
        <Row icon={<MonitorSmartphone size={18} />} label="Continue on another device" onClick={go(onOpenContinue)} />
        <Row icon={<BookOpen size={18} />} label="Documentation" onClick={go(() => window.open('/docs', '_blank', 'noopener'))} />
      </Group>
      <div className="mx-2 mt-2 border-t border-elev/10 pt-1">
        <Row icon={<LogOut size={18} />} label="Sign out" danger onClick={go(onLogout)} />
      </div>
    </Sheet>
  );
}

export function Avatar({ name, size }: { name: string; size: number }) {
  return (
    <span
      className="flex shrink-0 items-center justify-center rounded-full bg-ink-50 font-semibold text-paper"
      style={{ width: size, height: size, fontSize: Math.round(size * 0.4) }}
      aria-hidden="true"
    >
      {name.charAt(0).toUpperCase()}
    </span>
  );
}

function Group({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div role="group" aria-label={label} className="px-2">
      <div className="mb-0.5 mt-4 text-[12px] font-semibold uppercase tracking-[0.05em] text-ink-500" aria-hidden="true">{label}</div>
      {children}
    </div>
  );
}

function Row({ icon, label, value, danger, onClick }: { icon: ReactNode; label: string; value?: number; danger?: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={clsx(
        'flex min-h-[46px] w-full items-center gap-3 rounded-lg px-1 text-left text-[15px] hover:bg-elev/[0.05]',
        danger ? 'text-danger-300' : 'text-ink-100',
      )}
    >
      <span className={danger ? 'text-danger-300' : 'text-ink-400'}>{icon}</span>
      <span className="flex-1">{label}</span>
      {value !== undefined && <span className="text-[13px] text-ink-500">{value}</span>}
    </button>
  );
}
