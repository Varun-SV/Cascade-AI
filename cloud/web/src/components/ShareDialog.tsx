import { useEffect, useState } from 'react';
import { Check, Copy, Link2, Loader2 } from 'lucide-react';
import Modal from './Modal.js';
import { fetchShare, setShareReceipts, shareChat, stopSharing, type Share } from '../lib/api.js';
import { toast } from '../lib/toast.js';

export const shareUrl = (token: string, origin = window.location.origin): string => `${origin}/s/${token}`;

/** Shares one chat by link: makes the link, brings what it shows up to date, or ends it. */
export default function ShareDialog({ conversationId, messages, onClose }: {
  conversationId: string;
  /** How many messages the chat has now, to say when the link shows fewer. */
  messages: number;
  onClose: () => void;
}) {
  const [share, setShare] = useState<Share | null | undefined>(undefined);
  const [receipts, setReceipts] = useState(false);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    fetchShare(conversationId).then(({ share: s }) => {
      if (!live) return;
      setShare(s);
    }, (e: unknown) => { if (live) setError(e instanceof Error ? e.message : 'Could not look up this chat.'); });
    return () => { live = false; };
  }, [conversationId]);

  async function act(work: () => Promise<Share | null>, done?: string) {
    setBusy(true);
    setError(null);
    try { setShare(await work()); if (done) toast(done); } catch (e) { setError(e instanceof Error ? e.message : 'That did not work. Try again.'); } finally { setBusy(false); }
  }
  const put = (withReceipts: boolean, done?: string) => act(async () => (await shareChat(conversationId, withReceipts)).share, done);
  const url = share ? shareUrl(share.token) : '';

  return (
    <Modal title="Share this chat" onClose={onClose}>
      <div className="flex flex-col gap-3.5 px-5 pb-5 text-[14px] leading-snug text-ink-300">
        <p className="m-0">
          Anyone with the link can read the chat as it is now, without signing in. Your name, your attached files and
          anything you write later are not in it.
        </p>
        {share === undefined && !error && <Loader2 size={17} className="animate-spin" aria-label="Loading" />}
        {share !== undefined && (
          <label className="flex items-center gap-2.5 text-ink-100">
            <input
              type="checkbox" checked={share?.receipts ?? receipts} disabled={busy}
              onChange={(e) => {
                const show = e.target.checked;
                if (share) void act(async () => (await setShareReceipts(conversationId, show)).share);
                else setReceipts(show);
              }}
            />
            Show which model gave each answer, its cost and what Cascade saved
          </label>
        )}
        {share === null && (
          <button type="button" disabled={busy} onClick={() => void put(receipts)} className="cz-btn self-start">
            {busy ? <Loader2 size={15} className="animate-spin" /> : <Link2 size={15} />} Make a link
          </button>
        )}
        {share && (
          <>
            <div className="flex items-center gap-2">
              <input readOnly value={url} aria-label="Link to this chat" onFocus={(e) => e.target.select()} className="cz-field min-w-0 flex-1 font-mono text-[13px]" />
              <button
                type="button" className="cz-btn shrink-0"
                onClick={() => {
                  void navigator.clipboard?.writeText(url).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500); }, () => toast('Could not copy. Select it and copy instead.'));
                }}
              >
                {copied ? <Check size={15} /> : <Copy size={15} />} {copied ? 'Copied' : 'Copy'}
              </button>
            </div>
            {messages > share.messages && <p className="m-0">This chat has gone on since. The link still shows its first {share.messages} messages.</p>}
            <div className="flex flex-wrap gap-2">
              <button type="button" disabled={busy} onClick={() => void put(share.receipts, 'The link shows the chat as it is now')} className="cz-btn cz-btn-ghost cz-btn-sm">Update what it shows</button>
              <button type="button" disabled={busy} onClick={() => void act(async () => { await stopSharing(conversationId); return null; }, 'The link no longer works')} className="cz-btn cz-btn-danger cz-btn-sm">Stop sharing</button>
            </div>
          </>
        )}
        {error && <p role="alert" className="m-0 text-danger-500">{error}</p>}
      </div>
    </Modal>
  );
}
