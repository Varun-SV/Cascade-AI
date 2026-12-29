import type { ReactNode } from 'react';
import { ArrowRight, Check, ChevronRight, CircleAlert, CircleHelp, MessageCircle } from 'lucide-react';
import CascadeMark from '../components/CascadeMark.js';
import { ago } from '../lib/ago.js';
import type { Project } from '../lib/api.js';
import type { CloudConversation } from '../lib/types.js';
import type { News } from './news.js';

export function PageTitle({ children, right }: { children: ReactNode; right?: ReactNode }) {
  return (
    <div className="flex min-h-[56px] items-center gap-3 pb-3 pt-2">
      <h1 className="m-0 flex-1 font-serif text-[32px] font-medium leading-none tracking-[-0.015em] text-ink-50">{children}</h1>
      {right}
    </div>
  );
}

export const PageHeading = ({ id, children, right }: { id?: string; children: ReactNode; right?: ReactNode }) => (
  <div className="flex items-center gap-3 pb-1 pt-6">
    <h2 id={id} className="m-0 flex-1 text-[16px] font-semibold text-ink-50">{children}</h2>
    {right}
  </div>
);

const nameOf = (chat: CloudConversation): string => chat.title ?? 'Untitled conversation';
/** Its project, if it is in one, and when it was last used. */
export function placeOf(chat: CloudConversation, projects: readonly Project[]): string {
  const project = projects.find((p) => p.id === chat.projectId)?.name;
  return [...(project ? [project] : []), ago(chat.updatedAt)].join(' · ');
}

const KINDS: Record<News['kind'], { says: string; action: string }> = {
  asks: { says: 'Waits for you', action: 'Answer' },
  working: { says: 'Working', action: 'See how it goes' },
  failed: { says: 'Stopped with a problem', action: 'Open it' },
  answer: { says: 'New answer', action: 'Read it' },
};

const signOf = (kind: News['kind'] | undefined, size: number): ReactNode =>
  kind === 'working' ? <CascadeMark size={size} />
    : kind === 'asks' ? <CircleHelp size={size} className="text-accent-500" />
      : kind === 'failed' ? <CircleAlert size={size} className="text-danger-500" />
        : kind === 'answer' ? <Check size={size} className="text-success-500" />
          : <MessageCircle size={size} className="text-ink-400" />;

/** What matters most, large, with the one thing to do about it. */
export function NewsCard({ news, projects, onOpen }: { news: News; projects: readonly Project[]; onOpen: () => void }) {
  const { says, action } = KINDS[news.kind];
  const main = news.kind !== 'working';
  return (
    <article aria-label={nameOf(news.chat)} className="cz-news flex flex-col rounded-[20px] p-4">
      <span className="inline-flex h-7 items-center gap-1.5 self-start rounded-full bg-card px-2.5 text-[13px] font-medium text-ink-100 ring-1 ring-inset ring-elev/10">
        {signOf(news.kind, 15)} {says}
      </span>
      <h2 className="m-0 mt-3 font-serif text-[23px] font-medium leading-tight tracking-[-0.01em] text-ink-50">{nameOf(news.chat)}</h2>
      <p className="m-0 mt-1 text-[13px] text-ink-400">{placeOf(news.chat, projects)}</p>
      {news.what && <p role={news.kind === 'working' ? 'status' : undefined} className="m-0 mt-2.5 line-clamp-3 text-[14.5px] leading-snug text-ink-200">{news.what}</p>}
      <button type="button" onClick={onOpen} className={main ? 'cz-btn-phone mt-4' : 'cz-btn-phone cz-btn-phone-quiet mt-4'}>
        {action} <ArrowRight size={17} />
      </button>
    </article>
  );
}

/** A chat in a list: what is with it, where it is, and when it was last used. */
export function ChatLine({ chat, news, projects, onOpen }: { chat: CloudConversation; news?: News | undefined; projects: readonly Project[]; onOpen: () => void }) {
  const project = projects.find((p) => p.id === chat.projectId)?.name;
  const sub = news ? KINDS[news.kind].says : project;
  return (
    <button type="button" onClick={onOpen} className="flex min-h-[64px] w-full items-center gap-3 border-b border-elev/10 py-2.5 text-left active:bg-elev/[0.04]">
      <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-card ring-1 ring-inset ring-elev/10" aria-hidden="true">{signOf(news?.kind, 19)}</span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[15px] font-medium text-ink-50">{nameOf(chat)}</span>
        {sub && <span className="mt-0.5 block truncate text-[13px] text-ink-400">{sub}</span>}
      </span>
      <span className="shrink-0 text-[12.5px] text-ink-500">{ago(chat.updatedAt)}</span>
      <ChevronRight size={16} className="shrink-0 text-ink-500" aria-hidden="true" />
    </button>
  );
}
