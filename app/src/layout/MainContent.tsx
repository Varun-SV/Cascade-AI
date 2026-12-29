import type { Socket } from 'socket.io-client';
import { useAppSelector } from '../store/index.js';
import { ChatView } from '../views/ChatView.js';
import { CodeView } from '../views/CodeView.js';
import { BrowserView } from '../views/BrowserView.js';
import { InsightsView } from '../views/InsightsView.js';
import { ReconnectBanner } from '../components/ReconnectBanner.js';

export function MainContent({ socket }: { socket: Socket | null }) {
  const view = useAppSelector((s) => s.app.view);

  return (
    <main style={{ flex: 1, minHeight: 0, overflow: 'hidden', position: 'relative', background: 'var(--bg-base)', display: 'flex', flexDirection: 'column' }}>
      <ReconnectBanner />
      <div style={{ flex: 1, overflow: 'hidden', position: 'relative' }}>
        {view === 'chat'     && <ChatView socket={socket} />}
        {view === 'code'     && <CodeView socket={socket} />}
        {/* `view` alone says whether the browser is there: it is a native
            WebContentsView above the whole React tree, and would cover
            whatever view came next if anything else kept it. */}
        {view === 'browser'  && <BrowserView />}
        {view === 'insights' && <InsightsView socket={socket} />}
      </div>
    </main>
  );
}
