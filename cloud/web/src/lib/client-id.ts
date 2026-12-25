/**
 * This tab's resume identity.
 *
 * The server hands a dropped connection's runs to whoever reconnects with the
 * same identity, so two live tabs must never answer to one id. `sessionStorage`
 * does not give that on its own: the HTML session storage model *copies* a page
 * session into a newly created auxiliary browsing context, so a tab opened from
 * another — and "duplicate tab" in the common engines — starts life holding the
 * parent's value.
 *
 * Uniqueness is therefore **not** decided here. An earlier version tried, with
 * a BroadcastChannel claim and a short timeout, and that was a heuristic
 * wearing a guarantee's clothing: channel delivery has no upper bound, so a
 * busy or backgrounded tab objects late — after this tab has already connected
 * on the copied id and the server has already moved a live run to it. No finite
 * client-side wait can prove that nobody else holds an id.
 *
 * The server settles it instead, by asking the incumbent connection whether it
 * is still there (see `ownerIsAlive` in cloud/server/src/socket.ts). All this
 * module does is remember an identity across reloads — and adopt the new one
 * the server issues when it finds this tab colliding with a live one.
 */

const STORAGE_KEY = 'cascade.clientId';
/** The tab last left with a run going. The next one opened carries on as that tab, and is given its run. */
const LEFT_KEY = 'cascade.leftRun';
/** The longest the server keeps a run nobody watches (NOTIFIED_GRACE_MS in cloud/server/src/socket.ts). */
const LEFT_FOR_MS = 15 * 60_000;

/**
 * This page may be closing with a run going. When it was only put in the background, the server finds
 * it still connected and gives the new tab an identity of its own.
 */
export function leaveRunBehind(): void {
  try { localStorage.setItem(LEFT_KEY, JSON.stringify({ id: clientId(), at: Date.now() })); } catch { /* the run waits for this tab alone */ }
}

function leftBehind(): string | undefined {
  try {
    const left = JSON.parse(localStorage.getItem(LEFT_KEY) ?? '{}') as { id?: unknown; at?: number };
    return typeof left.id === 'string' && Date.now() - (left.at ?? 0) < LEFT_FOR_MS ? left.id : undefined;
  } catch { return undefined; }
}

/** The id to connect with, minting and persisting one on first use. */
export function clientId(): string | undefined {
  const left = leftBehind();
  let fresh: string;
  try {
    const existing = sessionStorage.getItem(STORAGE_KEY);
    if (left && (!existing || existing === left)) localStorage.removeItem(LEFT_KEY); // taken up, by this tab or the next
    if (existing) return existing;
    fresh = left ?? crypto.randomUUID();
  } catch {
    return undefined;
  }
  try { sessionStorage.setItem(STORAGE_KEY, fresh); } catch { return undefined; }
  return fresh;
}

/**
 * Adopt the identity the server issued after finding this tab colliding.
 *
 * Persisted so the collision is not repeated on the next reload — the copied
 * value in storage is what would otherwise come back.
 */
export function adoptAssignedClientId(assigned: string): void {
  try { sessionStorage.setItem(STORAGE_KEY, assigned); } catch { /* not resumable; still connected */ }
}
