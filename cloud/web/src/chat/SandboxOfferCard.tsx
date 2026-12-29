import { AlertTriangle, Info, Loader2, SquareTerminal } from 'lucide-react';
import type { SandboxOffer } from '../lib/workspaceRun.js';

const NAME = { python: 'Python sandbox', linux: 'Linux VM' } as const;
/** What the person is about to say yes to: where it runs, what it can reach, and what it costs them. */
const WHAT = {
  python: 'It runs in this tab and can\'t reach your files. The first start downloads about 13 MB.',
  linux: 'It runs in this tab and can\'t reach your files. It uses about 600 MB of memory; the first start downloads about 24 MB and takes around half a minute.',
} as const;
const note = 'flex items-start gap-2 text-[12.5px] leading-snug text-ink-300';

/** On Auto: the run needs something to be run, and the person turns the sandbox for it on. Or doesn't. */
export default function SandboxOfferCard({ offer, onAnswer }: { offer: SandboxOffer; onAnswer: (on: boolean) => void }) {
  const name = NAME[offer.runtime];
  if (offer.state === 'starting') {
    return <div role="status" className={note}><Loader2 size={14} className="mt-[2px] shrink-0 animate-spin text-ink-500" /><span>Starting the {name}…</span></div>;
  }
  if (offer.state === 'late') {
    return <div role="status" className={note}><Info size={14} className="mt-[2px] shrink-0 text-ink-500" /><span>Went on without the {name}, as nobody turned it on.</span></div>;
  }
  if (offer.state === 'failed') {
    return <div role="alert" className={note}><AlertTriangle size={14} className="mt-[2px] shrink-0 text-warning-500" /><span>The {name} did not start, so the answer comes without it. {offer.error}</span></div>;
  }
  return (
    <div role="group" aria-label={`Turn on the ${name}?`} className="flex flex-col gap-3 rounded-xl border border-elev/10 bg-elev/[0.03] p-3.5">
      <div className="flex items-start gap-2.5">
        <SquareTerminal size={17} className="mt-[1px] shrink-0 text-accent-500" />
        <div className="flex min-w-0 flex-col gap-1">
          <p className="m-0 text-[14px] font-medium text-ink-50">This needs the {name}</p>
          {offer.why && <p className="m-0 break-words text-[13px] text-ink-200">{offer.why}</p>}
          <p className="m-0 text-[12.5px] leading-snug text-ink-400">{WHAT[offer.runtime]}</p>
        </div>
      </div>
      <div className="flex flex-wrap gap-2 pl-[27px]">
        <button type="button" className="cz-btn text-[14px] max-sm:h-11" onClick={() => onAnswer(true)}>Turn on</button>
        <button type="button" className="cz-btn cz-btn-ghost text-[14px] max-sm:h-11" onClick={() => onAnswer(false)}>Answer without it</button>
      </div>
    </div>
  );
}
