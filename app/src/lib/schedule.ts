// When a scheduled task runs: chosen in words, kept as a cron expression, and read back in words.
// By the clock of this computer, as the scheduler has it.

export type Every = 'hour' | 'day' | 'weekdays' | 'week' | 'other';
export interface When { every: Every; /** HH:MM */ at: string; /** 0 is Sunday. */ day: number; /** For `other`. */ cron: string }

export const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'] as const;
export const DAILY: When = { every: 'day', at: '09:00', day: 1, cron: '0 9 * * *' };

export function toCron({ every, at, day, cron }: When): string {
  if (every === 'other') return cron.trim();
  const [hour, minute] = at.split(':').map(Number);
  if (every === 'hour') return `${minute} * * * *`;
  return `${minute} ${hour} * * ${every === 'day' ? '*' : every === 'weekdays' ? '1-5' : day}`;
}

export function whenOf(cron: string): When {
  const other: When = { ...DAILY, every: 'other', cron: cron.trim() };
  const [, minute, hour, day] = /^(\d{1,2}) (\d{1,2}|\*) \* \* (\*|1-5|[0-7])$/.exec(cron.trim()) ?? [];
  if (minute === undefined || Number(minute) > 59 || (hour !== '*' && Number(hour) > 23)) return other;
  const at = `${(hour === '*' ? '0' : hour!).padStart(2, '0')}:${minute.padStart(2, '0')}`;
  if (hour === '*') return day === '*' ? { ...other, every: 'hour', at } : other;
  return { ...other, every: day === '*' ? 'day' : day === '1-5' ? 'weekdays' : 'week', at, day: /^[0-7]$/.test(day!) ? Number(day) % 7 : DAILY.day };
}

export function inWords(cron: string): string {
  const { every, at, day } = whenOf(cron);
  switch (every) {
    case 'hour': return at.endsWith(':00') ? 'Every hour' : `Every hour, at ${Number(at.slice(3))} past`;
    case 'day': return `Every day at ${at}`;
    case 'weekdays': return `Monday to Friday at ${at}`;
    case 'week': return `Every ${DAYS[day]} at ${at}`;
    default: return `At ${cron.trim()} (cron)`;
  }
}
