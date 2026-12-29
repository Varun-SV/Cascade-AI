import { useEffect, useState } from 'react';
import { notificationState, turnOffNotifications, turnOnNotifications, type NotificationState } from '../lib/notifications.js';
import { sendTestNotification } from '../lib/api.js';
import { isInstalled, onApple } from '../lib/install.js';

/** Whether this browser gets notifications, and turning them on and off. */
export function useNotifications() {
  const [state, setState] = useState<NotificationState | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    notificationState().then((s) => { if (live) setState(s); }, () => { if (live) setState('unsupported'); });
    return () => { live = false; };
  }, []);
  const change = async (on: boolean) => {
    setBusy(true);
    setError(null);
    try {
      if (on) {
        const next = await turnOnNotifications();
        setState(next);
        if (next === 'on') void sendTestNotification().catch(() => {});
      } else {
        await turnOffNotifications();
        setState('off');
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : 'That did not work. Try again.');
    } finally { setBusy(false); }
  };
  return { state, busy, error, change };
}

/** What to say of it, for every state. */
export function notificationText(state: NotificationState | null): string {
  switch (state) {
    case 'unsupported': return onApple() && !isInstalled()
      ? 'An iPhone or iPad shows them only for sites on the home screen. Add Cascade there first (Share, then Add to Home Screen), and turn them on in it.'
      : 'This browser can\'t show them here. Chrome, Edge, Firefox and Safari do.';
    case 'blocked': return 'Notifications from this site are blocked. Allow them in your browser\'s settings for this site, then come back.';
    default: return 'Tells you here when a run of more than 20 seconds is done or needs an answer, and when a scheduled task ran. A run then also goes on for up to 15 minutes after you close the tab.';
  }
}
