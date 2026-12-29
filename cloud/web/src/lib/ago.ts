const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

/** When something was, as short as a row has room for: "now", "5m ago", "3h ago", "Yesterday", "Mon", "12 Mar". */
export function ago(at: number, now: number = Date.now()): string {
  const midnight = new Date(now);
  midnight.setHours(0, 0, 0, 0);
  const passed = Math.max(0, now - at);
  if (passed < MINUTE) return 'now';
  if (passed < 60 * MINUTE) return `${Math.floor(passed / MINUTE)}m ago`;
  // Five hours ago is "5h ago" just after midnight, too, and not "Yesterday".
  if (at >= midnight.getTime() || passed < 6 * 60 * MINUTE) return `${Math.floor(passed / (60 * MINUTE))}h ago`;
  if (at >= midnight.getTime() - DAY) return 'Yesterday';
  if (at >= midnight.getTime() - 6 * DAY) return new Date(at).toLocaleDateString('en', { weekday: 'short' });
  const sameYear = new Date(at).getFullYear() === midnight.getFullYear();
  return new Date(at).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', ...(sameYear ? {} : { year: 'numeric' }) });
}
