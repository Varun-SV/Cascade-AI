// This browser's notifications: Cascade tells it when a longer run is done, or waits for an
// answer, also with the tab closed. The server sends them (cloud/server/src/push.ts).

import { fetchPushKey, removePushSubscription, savePushSubscription } from './api.js';

const WORKER = '/notifications-worker.js';

export type NotificationState = 'unsupported' | 'blocked' | 'off' | 'on';

const supported = (): boolean => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;

export async function notificationState(): Promise<NotificationState> {
  if (!supported()) return 'unsupported';
  if (Notification.permission === 'denied') return 'blocked';
  const registration = await navigator.serviceWorker.getRegistration('/');
  const subscription = await registration?.pushManager.getSubscription();
  return subscription && Notification.permission === 'granted' ? 'on' : 'off';
}

/** Asks for permission when it has to. Rejects with a message for the person when it can't be done. */
export async function turnOnNotifications(): Promise<NotificationState> {
  if (!supported()) return 'unsupported';
  if ((await Notification.requestPermission()) !== 'granted') return Notification.permission === 'denied' ? 'blocked' : 'off';
  const { publicKey } = await fetchPushKey();
  await navigator.serviceWorker.register(WORKER);
  const registration = await navigator.serviceWorker.ready;
  // One made for another key (the server was set up afresh) can't be used, and blocks a new one.
  await (await registration.pushManager.getSubscription())?.unsubscribe();
  let subscription: PushSubscription;
  try {
    subscription = await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: publicKey });
  } catch {
    throw new Error('This browser could not reach its notification service. Some browsers have it turned off in their privacy settings.');
  }
  try {
    await savePushSubscription(subscription.toJSON());
  } catch (e) {
    await subscription.unsubscribe();
    throw e;
  }
  return 'on';
}

/** Also at sign-out: the next person at this browser is not to be told of these runs. */
export async function turnOffNotifications(): Promise<void> {
  if (!supported()) return;
  const subscription = await (await navigator.serviceWorker.getRegistration('/'))?.pushManager.getSubscription();
  if (!subscription) return;
  await removePushSubscription(subscription.endpoint).catch(() => { /* it stops working below either way */ });
  await subscription.unsubscribe();
}

/** Calls back with the chat a clicked notification is about, when a Cascade tab was open already. */
export function onNotificationClick(open: (conversationId: string) => void): () => void {
  if (!('serviceWorker' in navigator)) return () => {};
  const listener = (e: MessageEvent) => {
    const data = e.data as { type?: unknown; conversationId?: unknown } | null;
    if (data?.type === 'cascade:open-chat' && typeof data.conversationId === 'string') open(data.conversationId);
  };
  navigator.serviceWorker.addEventListener('message', listener);
  return () => navigator.serviceWorker.removeEventListener('message', listener);
}
