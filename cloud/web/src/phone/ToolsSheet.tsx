import type { ReactNode } from 'react';
import { BookOpen, Brain, CalendarClock, ChartColumn, Folder, KeyRound, Plug, Settings, Sparkles } from 'lucide-react';
import Sheet from '../components/Sheet.js';

/** Everything that is not a page of its own, two in a row. */
export default function ToolsSheet({ onClose, ...open }: {
  onClose: () => void;
  onOpenFiles: () => void;
  onOpenSkills: () => void;
  onOpenSchedules: () => void;
  onOpenMemory: () => void;
  onOpenConnectors: () => void;
  onOpenKeys: () => void;
  onOpenSpend: () => void;
  onOpenSettings: () => void;
}) {
  const groups: Array<[string, Array<[string, typeof Folder, () => void]>]> = [
    ['Your work', [['Files', Folder, open.onOpenFiles], ['Scheduled tasks', CalendarClock, open.onOpenSchedules]]],
    ['How Cascade works for you', [['Skills', Sparkles, open.onOpenSkills], ['Memory', Brain, open.onOpenMemory], ['Connections', Plug, open.onOpenConnectors], ['API keys', KeyRound, open.onOpenKeys]]],
    ['More', [['Spend & savings', ChartColumn, open.onOpenSpend], ['Settings', Settings, open.onOpenSettings], ['Documentation', BookOpen, () => window.open('/docs', '_blank', 'noopener')]]],
  ];
  return (
    <Sheet title="All tools" onClose={onClose}>
      {groups.map(([label, tools]): ReactNode => (
        <div key={label} role="group" aria-label={label} className="px-2 pb-2">
          <div className="pb-1.5 pt-3 text-[13px] text-ink-400" aria-hidden="true">{label}</div>
          <div className="grid grid-cols-2 gap-2">
            {tools.map(([name, Icon, go]) => (
              <button key={name} type="button" onClick={() => { onClose(); go(); }} className="flex min-h-[48px] items-center gap-2.5 rounded-xl bg-sunk px-3 text-left text-[14.5px] text-ink-50 active:bg-elev/10">
                <Icon size={18} className="shrink-0 text-accent-500" /> <span className="min-w-0 truncate">{name}</span>
              </button>
            ))}
          </div>
        </div>
      ))}
    </Sheet>
  );
}
