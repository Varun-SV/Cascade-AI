import { CalendarClock, CheckCheck, ChevronRight, Inbox } from 'lucide-react';
import type { Project } from '../lib/api.js';
import type { News } from './news.js';
import { NewsCard, PageTitle } from './parts.js';
import Notifications from './Notifications.js';

/** What waits for the person, and what was finished while they were away. */
export default function InboxPage({ loading, news, projects, onOpen, onAllSeen, onOpenSchedules }: {
  loading: boolean;
  news: News[];
  projects: Project[];
  onOpen: (id: string) => void;
  onAllSeen: () => void;
  onOpenSchedules: () => void;
}) {
  const unread = news.some((n) => n.kind !== 'asks');
  return (
    <>
      <PageTitle right={unread && (
        <button type="button" onClick={onAllSeen} aria-label="Mark all as read" title="Mark all as read" className="cz-ib cz-ib-phone -mr-2 text-success-500"><CheckCheck size={21} /></button>
      )}
      >
        Inbox
      </PageTitle>
      {loading ? <p className="m-0 pt-8 text-center text-[14px] text-ink-500" role="status">Loading…</p>
        : news.length ? <div className="flex flex-col gap-3">{news.map((n) => <NewsCard key={n.chat.id} news={n} projects={projects} onOpen={() => onOpen(n.chat.id)} />)}</div>
          : (
            <div className="flex flex-col items-center gap-2 px-6 py-12 text-center">
              <Inbox size={28} className="text-ink-500" aria-hidden="true" />
              <p className="m-0 text-[15px] font-medium text-ink-100">Nothing new</p>
              <p className="m-0 text-[14px] leading-snug text-ink-400">Answers that came while you were away, and questions Cascade has for you, are kept here.</p>
            </div>
          )}
      <div className="mt-6 overflow-hidden rounded-2xl bg-card ring-1 ring-inset ring-elev/10">
        <Notifications />
        <button type="button" onClick={onOpenSchedules} className="flex min-h-[56px] w-full items-center gap-3 border-t border-elev/10 px-3.5 py-2.5 text-left active:bg-elev/[0.04]">
          <CalendarClock size={19} className="shrink-0 text-ink-400" />
          <span className="min-w-0 flex-1 text-[15px] text-ink-50">Scheduled tasks<span className="block text-[13px] text-ink-400">Their answers come here</span></span>
          <ChevronRight size={16} className="shrink-0 text-ink-500" />
        </button>
      </div>
    </>
  );
}
