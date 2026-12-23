import { describe, expect, it } from 'vitest';
import { isTimeZone, nextRun, type ScheduleRule } from './schedule-time.js';

const next = (rule: ScheduleRule, zone: string, after: string) => new Date(nextRun(rule, zone, Date.parse(after))).toISOString().slice(0, 16);

describe('nextRun', () => {
  it('is today if the time is still to come, and tomorrow from that very minute', () => {
    const rule: ScheduleRule = { every: 'day', hour: 8, minute: 30 };
    expect(next(rule, 'Asia/Kolkata', '2026-12-22T02:59:00Z')).toBe('2026-12-22T03:00');
    expect(next(rule, 'Asia/Kolkata', '2026-12-22T03:00:00Z')).toBe('2026-12-23T03:00');
  });

  it('counts the day where the person is, not in UTC', () => {
    // Already Wednesday the 23rd in Tokyo.
    expect(next({ every: 'week', day: 3, hour: 9, minute: 0 }, 'Asia/Tokyo', '2026-12-22T16:00:00Z')).toBe('2026-12-23T00:00');
    // Friday evening in Los Angeles is Saturday in UTC.
    expect(next({ every: 'weekday', hour: 20, minute: 0 }, 'America/Los_Angeles', '2026-12-25T20:00:00Z')).toBe('2026-12-26T04:00');
    expect(next({ every: 'weekday', hour: 20, minute: 0 }, 'America/Los_Angeles', '2026-12-26T05:00:00Z')).toBe('2026-12-29T04:00');
  });

  it('keeps to the clock on the wall when the clocks change', () => {
    const rule: ScheduleRule = { every: 'day', hour: 9, minute: 0 };
    expect(next(rule, 'Europe/Berlin', '2026-03-28T09:00:00Z')).toBe('2026-03-29T07:00');
    expect(next(rule, 'Europe/Berlin', '2026-10-24T08:00:00Z')).toBe('2026-10-25T08:00');
    // 02:30 does not exist on the 29th of March there: an hour later, once.
    const night: ScheduleRule = { every: 'day', hour: 2, minute: 30 };
    expect(next(night, 'Europe/Berlin', '2026-03-28T12:00:00Z')).toBe('2026-03-29T01:30');
    expect(next(night, 'Europe/Berlin', '2026-03-29T01:30:00Z')).toBe('2026-03-30T00:30');
    // 02:30 comes twice on the 25th of October: the first of them, and not again.
    expect(next(night, 'Europe/Berlin', '2026-10-24T12:00:00Z')).toBe('2026-10-25T00:30');
    expect(next(night, 'Europe/Berlin', '2026-10-25T00:30:00Z')).toBe('2026-10-26T01:30');
  });

  it('uses the last day of a month that is too short', () => {
    expect(next({ every: 'month', day: 31, hour: 0, minute: 0 }, 'UTC', '2027-01-31T00:00:00Z')).toBe('2027-02-28T00:00');
    expect(next({ every: 'month', day: 31, hour: 0, minute: 0 }, 'UTC', '2027-02-28T00:00:00Z')).toBe('2027-03-31T00:00');
  });

  it('counts the hour by the clock there too', () => {
    expect(next({ every: 'hour', minute: 0 }, 'Asia/Kolkata', '2026-12-22T10:31:00Z')).toBe('2026-12-22T11:30');
    expect(next({ every: 'hour', minute: 15 }, 'UTC', '2026-12-22T10:15:00Z')).toBe('2026-12-22T11:15');
  });

  it('always moves on, wherever and whenever it starts', () => {
    const rules: ScheduleRule[] = [{ every: 'hour', minute: 59 }, { every: 'day', hour: 0, minute: 0 }, { every: 'weekday', hour: 23, minute: 59 }, { every: 'week', day: 0, hour: 2, minute: 0 }, { every: 'month', day: 30, hour: 1, minute: 30 }];
    for (const zone of ['UTC', 'America/New_York', 'Australia/Lord_Howe', 'Pacific/Kiritimati', 'Pacific/Pago_Pago']) {
      for (const rule of rules) {
        let at = Date.parse('2026-01-01T00:00:00Z');
        for (let i = 0; i < 40; i++) {
          const then = nextRun(rule, zone, at);
          expect(then).toBeGreaterThan(at);
          expect(then - at).toBeLessThan(33 * 86_400_000);
          at = then;
        }
      }
    }
  });
});

it('knows a time zone from a made-up one', () => {
  expect(isTimeZone('Asia/Kolkata')).toBe(true);
  expect(isTimeZone('Mars/Olympus')).toBe(false);
});
