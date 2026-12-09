export interface DayGroup<T> {
  label: string;
  items: T[];
}

const DAY = 24 * 60 * 60 * 1000;

/**
 * Splits chats, newest first, into Today / Yesterday / Previous 7 days / Earlier by when
 * each was last used, in the viewer's own time zone. A chat with no time goes in Earlier.
 * Groups keep the order they are given and empty groups are left out.
 */
export function groupByDay<T extends { updatedAt?: number }>(items: T[], now: number = Date.now()): DayGroup<T>[] {
  const today = new Date(now);
  today.setHours(0, 0, 0, 0);
  const startToday = today.getTime();
  const startYesterday = startToday - DAY;
  const startWeek = startToday - 7 * DAY;
  const groups: DayGroup<T>[] = [
    { label: 'Today', items: [] },
    { label: 'Yesterday', items: [] },
    { label: 'Previous 7 days', items: [] },
    { label: 'Earlier', items: [] },
  ];
  for (const item of items) {
    const at = item.updatedAt;
    const index = typeof at !== 'number' || !Number.isFinite(at) ? 3
      : at >= startToday ? 0
        : at >= startYesterday ? 1
          : at >= startWeek ? 2
            : 3;
    groups[index].items.push(item);
  }
  return groups.filter((g) => g.items.length > 0);
}
