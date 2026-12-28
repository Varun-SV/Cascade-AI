/** How much of something is used, as a bar of so many cells. More than all of it is a full bar: a limit can be overshot. */
export function meterBar(pct: number, cells: number): string {
  const full = Math.min(cells, Math.max(0, Math.round((pct / 100) * cells)));
  return '█'.repeat(full) + '░'.repeat(cells - full);
}
