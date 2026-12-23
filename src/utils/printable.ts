/**
 * Text that may be a stranger's (a project's config, say), made safe to show
 * on one line: no control or formatting characters, which could rewrite the
 * terminal or hide part of it, and cut at `max`.
 */
export function printable(text: string, max = 80): string {
  const flat = text.replace(/[\p{C}\p{Z}]+/gu, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}
