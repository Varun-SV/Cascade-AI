import { useSyncExternalStore } from 'react';
import { useAppSelector } from '../store/index.js';

const online = (tell: () => void) => {
  window.addEventListener('online', tell); window.addEventListener('offline', tell);
  return () => { window.removeEventListener('online', tell); window.removeEventListener('offline', tell); };
};

/** What keeps anything from being answered just now: the app's own engine is away, or the internet is. */
export function ReconnectBanner() {
  const reconnecting = useAppSelector((s) => s.app.reconnecting);
  const offline = !useSyncExternalStore(online, () => navigator.onLine);
  if (!reconnecting && !offline) return null;
  return (
    <div role="status" className="cx-notice">
      <i className={`cx-dot is-asking${reconnecting ? ' is-on' : ''}`} />
      <span>{reconnecting ? 'Cascade is starting again. What you write is kept.' : 'You are offline. Only models on this computer can answer.'}</span>
    </div>
  );
}
