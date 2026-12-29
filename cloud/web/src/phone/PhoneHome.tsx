// Cascade on a phone: four pages with a bar of tabs below them. A chat opens over them, over the whole screen.

import { useEffect, useRef, useState, type ReactNode } from 'react';
import clsx from 'clsx';
import { Activity, Bell, LayoutGrid, MessagesSquare, MonitorSmartphone, Search } from 'lucide-react';
import CascadeMark from '../components/CascadeMark.js';
import AccountSheet, { Avatar } from '../chat/AccountSheet.js';
import { useImport } from '../chat/useImport.js';
import { fetchUsage, type CloudConfig, type Project, type UsageInfo } from '../lib/api.js';
import type { PhoneTab } from '../lib/phoneScreen.js';
import type { CloudConversation, CloudUser } from '../lib/types.js';
import { forInbox, type News } from './news.js';
import RunsPage from './RunsPage.js';
import InboxPage from './InboxPage.js';
import DevicesPage from './DevicesPage.js';
import ToolsSheet from './ToolsSheet.js';

const TABS: Array<{ id: PhoneTab; label: string; icon: typeof Bell }> = [
  { id: 'runs', label: 'Runs', icon: Activity },
  { id: 'chats', label: 'Chats', icon: MessagesSquare },
  { id: 'inbox', label: 'Inbox', icon: Bell },
  { id: 'devices', label: 'Devices', icon: MonitorSmartphone },
];

export interface PhoneHomeProps {
  user: CloudUser;
  config: CloudConfig;
  tab: PhoneTab;
  onTab: (tab: PhoneTab) => void;
  /** Null until they have been read. */
  chats: CloudConversation[] | null;
  projects: Project[];
  news: News[];
  /** The page of chats: the sidebar of a wide screen, as a page. */
  chatsPage: ReactNode;
  usageRefreshSignal: unknown;
  onOpenChat: (id: string) => void;
  onNewChat: () => void;
  onSearch: () => void;
  onAllSeen: () => void;
  onImported: () => void;
  onOpenFiles: () => void;
  onOpenSkills: () => void;
  onOpenSchedules: () => void;
  onOpenMemory: () => void;
  onOpenConnectors: () => void;
  onOpenKeys: () => void;
  onOpenSpend: () => void;
  onOpenSettings: () => void;
  onOpenContinue: () => void;
  onOpenUpgrade: () => void;
  onLogout: () => void;
}

export default function PhoneHome(p: PhoneHomeProps) {
  const [sheet, setSheet] = useState<'tools' | 'account' | null>(null);
  const [usage, setUsage] = useState<UsageInfo | null>(null);
  useEffect(() => { fetchUsage().then(setUsage, () => setUsage(null)); }, [p.usageRefreshSignal]);
  const file = useImport(p.onImported);
  const page = useRef<HTMLDivElement>(null);
  useEffect(() => { page.current?.scrollTo?.(0, 0); }, [p.tab]);
  const waiting = forInbox(p.news).length;

  return (
    <div className="cz-safe-x flex h-full w-full flex-col bg-paper">
      <header className="flex shrink-0 items-center gap-1 px-4 pb-1 pt-[calc(8px+env(safe-area-inset-top,0px))]">
        <CascadeMark size={24} animate={false} />
        <span className="ml-2 flex-1 font-serif text-[20px] font-medium tracking-[-0.01em] text-ink-50">Cascade</span>
        <button type="button" aria-label="All tools" aria-haspopup="dialog" onClick={() => setSheet('tools')} className="cz-ib cz-ib-phone"><LayoutGrid size={20} /></button>
        <button type="button" aria-label="Search chats" onClick={p.onSearch} className="cz-ib cz-ib-phone"><Search size={20} /></button>
        <button type="button" aria-label="Account" aria-haspopup="dialog" onClick={() => setSheet('account')} className="cz-ib cz-ib-phone rounded-full">
          <Avatar name={p.user.name ?? p.user.email ?? 'Signed in'} size={32} />
        </button>
      </header>

      {p.tab === 'chats' ? <main className="flex min-h-0 flex-1 flex-col">{p.chatsPage}</main> : (
        <main ref={page} className="min-h-0 flex-1 overflow-y-auto px-4 pb-6">
          {p.tab === 'runs' && (
            <RunsPage chats={p.chats} projects={p.projects} news={p.news} usage={usage} onOpen={p.onOpenChat} onAll={() => p.onTab('chats')} onNew={p.onNewChat} />
          )}
          {p.tab === 'inbox' && (
            <InboxPage loading={p.chats === null} news={forInbox(p.news)} projects={p.projects} onOpen={p.onOpenChat} onAllSeen={p.onAllSeen} onOpenSchedules={p.onOpenSchedules} />
          )}
          {p.tab === 'devices' && <DevicesPage config={p.config} onOpenContinue={p.onOpenContinue} />}
        </main>
      )}

      <nav aria-label="Pages" className="flex shrink-0 border-t border-elev/10 bg-paper px-2 pb-[max(6px,env(safe-area-inset-bottom))] pt-1.5">
        {TABS.map(({ id, label, icon: Icon }) => {
          const here = p.tab === id;
          return (
            <button
              key={id} type="button" aria-current={here ? 'page' : undefined} onClick={() => p.onTab(id)}
              aria-label={id === 'inbox' && waiting ? `Inbox, ${waiting} new` : label}
              className={clsx('flex min-h-[52px] flex-1 flex-col items-center justify-center gap-1 text-[12px] font-medium', here ? 'text-accent-500' : 'text-ink-400')}
            >
              <span className={clsx('relative flex h-7 w-14 items-center justify-center rounded-full transition-colors', here && 'bg-accent-500/10')}>
                <Icon size={20} strokeWidth={here ? 2.2 : 1.9} />
                {id === 'inbox' && waiting > 0 && <span className="absolute right-[15px] top-[3px] h-2 w-2 rounded-full bg-accent-500 ring-2 ring-paper" />}
              </span>
              {label}
            </button>
          );
        })}
      </nav>

      {file.input}
      {sheet === 'tools' && (
        <ToolsSheet
          onClose={() => setSheet(null)}
          onOpenFiles={p.onOpenFiles} onOpenSkills={p.onOpenSkills} onOpenSchedules={p.onOpenSchedules} onOpenMemory={p.onOpenMemory}
          onOpenConnectors={p.onOpenConnectors} onOpenKeys={p.onOpenKeys} onOpenSpend={p.onOpenSpend} onOpenSettings={p.onOpenSettings}
        />
      )}
      {sheet === 'account' && (
        <AccountSheet
          name={p.user.name ?? p.user.email ?? 'Signed in'} usage={usage} onClose={() => setSheet(null)}
          onOpenUpgrade={p.onOpenUpgrade} onOpenSpend={p.onOpenSpend} onOpenMemory={p.onOpenMemory} onImport={file.pick}
          onOpenConnectors={p.onOpenConnectors} onOpenKeys={p.onOpenKeys} onOpenSettings={p.onOpenSettings} onOpenContinue={p.onOpenContinue} onLogout={p.onLogout}
        />
      )}
    </div>
  );
}
