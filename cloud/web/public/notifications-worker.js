// Shows Cascade's notifications, also when no Cascade tab is open. It does nothing else: no
// page or file goes through it.

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

self.addEventListener('push', (event) => {
  event.waitUntil((async () => {
    let message;
    try { message = event.data.json(); } catch { return; }
    // Someone looking at Cascade sees for themselves.
    const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    if (windows.some((w) => w.visibilityState === 'visible' && new URL(w.url).pathname === '/') && !message.always) return;
    await self.registration.showNotification(message.title, {
      body: message.body,
      // One per chat: a later one takes the place of an earlier one.
      tag: message.conversationId ?? 'cascade',
      data: { conversationId: message.conversationId ?? null },
    });
  })());
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const { conversationId } = event.notification.data ?? {};
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const open = windows.find((w) => new URL(w.url).pathname === '/');
    if (open) {
      if (conversationId) open.postMessage({ type: 'cascade:open-chat', conversationId });
      await open.focus();
      return;
    }
    await self.clients.openWindow(conversationId ? `/?chat=${encodeURIComponent(conversationId)}` : '/');
  })());
});
