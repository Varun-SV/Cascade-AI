import { Bell } from 'lucide-react';
import { notificationText, useNotifications } from '../components/NotificationsRow.js';

/** A row that turns this phone's notifications on and off, or says what they need first. */
export default function Notifications() {
  const { state, busy, error, change } = useNotifications();
  const can = state === 'on' || state === 'off';
  return (
    <div className="flex min-h-[56px] items-start gap-3 px-3.5 py-3">
      <Bell size={19} className="mt-0.5 shrink-0 text-ink-400" />
      <span className="min-w-0 flex-1 text-[15px] text-ink-50">
        Notifications
        <span className="mt-0.5 block text-[13px] leading-snug text-ink-400">
          {can ? 'Tells you on this phone when a longer run is done or has a question.' : state === null ? '' : notificationText(state)}
        </span>
        {error && <span role="alert" className="mt-0.5 block text-[13px] text-danger-500">{error}</span>}
      </span>
      {can && (
        <button type="button" role="switch" aria-label="Notifications" aria-checked={state === 'on'} disabled={busy} onClick={() => void change(state !== 'on')} className="cz-switch mt-0.5 disabled:opacity-50" data-on={state === 'on'} />
      )}
    </div>
  );
}
