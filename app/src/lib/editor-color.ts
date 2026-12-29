/**
 * A colour of the app's as the editor takes one: six digits, or eight. The build shortens `#ffffff` to
 * `#fff`; the editor throws on that, and opening a file took the whole window down with it in the light theme.
 */
export function editorColor(value: string, fallback: string): string {
  const hex = /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(value.trim())?.[1];
  if (!hex) return fallback;
  return `#${hex.length < 6 ? [...hex].map((d) => d + d).join('') : hex}`;
}
