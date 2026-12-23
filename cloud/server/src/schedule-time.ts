// When a scheduled task runs next. The rule is kept in the person's own words (every weekday
// at 8:30, in their time zone), not as cron in UTC, so it stays at 8:30 when the clocks change.

import { z } from 'zod';

const minute = z.number().int().min(0).max(59);
const hour = z.number().int().min(0).max(23);
export const ScheduleRuleSchema = z.discriminatedUnion('every', [
  z.object({ every: z.literal('hour'), minute }),
  z.object({ every: z.literal('day'), hour, minute }),
  z.object({ every: z.literal('weekday'), hour, minute }),
  /** 0 is Sunday. */
  z.object({ every: z.literal('week'), day: z.number().int().min(0).max(6), hour, minute }),
  /** In a month too short for the day, its last one. */
  z.object({ every: z.literal('month'), day: z.number().int().min(1).max(31), hour, minute }),
]);
export type ScheduleRule = z.infer<typeof ScheduleRuleSchema>;

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

const formats = new Map<string, Intl.DateTimeFormat>();
function formatFor(timeZone: string): Intl.DateTimeFormat {
  let f = formats.get(timeZone);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric',
    });
    formats.set(timeZone, f);
  }
  return f;
}

export function isTimeZone(timeZone: string): boolean {
  try { formatFor(timeZone); return true; } catch { return false; }
}

/** What a clock there shows at this moment, as if it were UTC. */
function wallClock(at: number, timeZone: string): number {
  const p = Object.fromEntries(formatFor(timeZone).formatToParts(at).map((x) => [x.type, Number(x.value)]));
  return Date.UTC(p['year']!, p['month']! - 1, p['day'], p['hour'], p['minute'], p['second']);
}

/** The moment a clock there shows this. A time the clocks skip in spring comes out an hour later. */
function moment(wall: number, timeZone: string): number {
  const offset = (at: number) => wallClock(at, timeZone) - at;
  // The offset just before is the right one unless the clocks have changed since.
  const before = wall - offset(wall - DAY);
  const since = wall - offset(before);
  return wallClock(before, timeZone) !== wall && wallClock(since, timeZone) === wall ? since : before;
}

/** The first time after `after` that the rule names. */
export function nextRun(rule: ScheduleRule, timeZone: string, after: number): number {
  if (rule.every === 'hour') {
    // By the clock there: an hour does not start on the UTC hour everywhere (India, Nepal).
    let at = Math.floor(after / MINUTE) * MINUTE + MINUTE;
    while (new Date(wallClock(at, timeZone)).getUTCMinutes() !== rule.minute) at += MINUTE;
    return at;
  }
  const today = Math.floor(wallClock(after, timeZone) / DAY) * DAY;
  for (let day = 0; day <= 62; day++) {
    const date = new Date(today + day * DAY);
    const weekday = date.getUTCDay();
    const lastOfMonth = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0)).getUTCDate();
    const due = rule.every === 'day'
      || (rule.every === 'weekday' && weekday >= 1 && weekday <= 5)
      || (rule.every === 'week' && weekday === rule.day)
      || (rule.every === 'month' && date.getUTCDate() === Math.min(rule.day, lastOfMonth));
    if (!due) continue;
    const at = moment(date.getTime() + (rule.hour * 60 + rule.minute) * MINUTE, timeZone);
    if (at > after) return at;
  }
  throw new Error('No time was found for this schedule.');
}
