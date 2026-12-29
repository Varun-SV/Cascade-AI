import type { Project, UsageInfo } from '../lib/api.js';
import type { CloudConversation } from '../lib/types.js';
import type { News } from './news.js';
import { ChatLine, NewsCard, PageHeading, PageTitle } from './parts.js';

const RECENT = 8;

/** The page one comes to: what matters most, what was done lately, and a box to ask for more. */
export default function RunsPage({ chats, projects, news, usage, onOpen, onAll, onNew }: {
  chats: CloudConversation[] | null;
  projects: Project[];
  news: News[];
  usage: UsageInfo | null;
  onOpen: (id: string) => void;
  onAll: () => void;
  onNew: () => void;
}) {
  const lead = news[0];
  const others = (chats ?? []).filter((c) => c.id !== lead?.chat.id);
  return (
    <>
      <PageTitle right={usage && <span className="text-[13px] text-ink-400">{usage.dailyRuns} of {usage.dailyRunLimit} today</span>}>Runs</PageTitle>
      {lead && <NewsCard news={lead} projects={projects} onOpen={() => onOpen(lead.chat.id)} />}
      <button type="button" onClick={onNew} className="mt-3 flex h-[52px] w-full items-center rounded-[18px] bg-card px-4 text-left text-[15.5px] text-ink-500 shadow-[var(--glass-shadow)] ring-1 ring-inset ring-elev/[0.17]">
        Ask Cascade anything
      </button>
      {chats === null ? <p className="m-0 pt-8 text-center text-[14px] text-ink-500" role="status">Loading…</p>
        : !chats.length ? <p className="m-0 pt-8 text-center text-[14px] text-ink-500">What Cascade does for you shows here.</p>
          : others.length > 0 && (
            <section aria-labelledby="recent-runs">
              <PageHeading id="recent-runs" right={<button type="button" onClick={onAll} className="-mr-2 h-9 px-2 text-[14px] font-medium text-accent-500">View all</button>}>Recent runs</PageHeading>
              {others.slice(0, RECENT).map((c) => (
                <ChatLine key={c.id} chat={c} news={news.find((n) => n.chat.id === c.id)} projects={projects} onOpen={() => onOpen(c.id)} />
              ))}
            </section>
          )}
    </>
  );
}
