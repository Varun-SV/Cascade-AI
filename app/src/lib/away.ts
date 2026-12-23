/** Tells someone who is in another window that a run ended; with Cascade in front they see it. */
export function tellIfAway(body: string, title = 'Cascade AI'): void {
  if (document.hasFocus() || !('Notification' in window)) return;
  const n = new Notification(title, { body, tag: 'cascade-run' });
  n.onclick = () => window.focus();
}
