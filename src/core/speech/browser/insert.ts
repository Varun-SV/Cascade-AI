/** Puts spoken words where the cursor is (over the selection, if any), spaced from their neighbours. */
export function insertSpoken(text: string, start: number, end: number, spoken: string): { text: string; caret: number } {
  const before = text.slice(0, start);
  const after = text.slice(end);
  const left = before && !/\s$/.test(before) ? ' ' : '';
  const right = after && !/^[\s.,;:!?)]/.test(after) ? ' ' : '';
  return { text: before + left + spoken + right + after, caret: before.length + left.length + spoken.length + right.length };
}
