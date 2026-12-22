import { useEffect, useMemo, useState } from 'react';
import { FileText, Loader2 } from 'lucide-react';
import CascadeMark from './CascadeMark.js';
import Markdown from './Markdown.js';
import { GeneratedFileCard, ReadAloudButton, extractGeneratedFiles, splitThinking } from '../chat/Message.js';
import { continueSharedChat, fetchMe, fetchSharedChat, type SharedChat as Chat } from '../lib/api.js';
import { saveOAuthReturn } from '../lib/oauthReturn.js';
import { initTheme } from '../lib/theme.js';
import Toaster from './Toaster.js';

const money = (v: number) => (v < 0.01 ? v.toFixed(4) : v.toFixed(2));

/**
 * What a link to a shared chat shows: the chat to read, and nothing to do in it but take a copy
 * to go on with. Anyone may have written it, so the page says whose words these are not.
 */
export default function SharedChat({ token, go = (url: string) => window.location.assign(url) }: { token: string; go?: (url: string) => void }) {
  const [chat, setChat] = useState<Chat | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => initTheme(), []);
  useEffect(() => {
    let live = true;
    fetchSharedChat(token).then((c) => { if (live) setChat(c); }, (e: unknown) => { if (live) setError(e instanceof Error ? e.message : 'This link does not work.'); });
    return () => { live = false; };
  }, [token]);
  const title = chat?.title ?? 'A shared chat';
  useEffect(() => { if (chat) document.title = `${title} · Cascade`; }, [chat, title]);

  async function goOn() {
    setBusy(true);
    try {
      const { user } = await fetchMe();
      if (!user) { saveOAuthReturn(`/s/${token}`); go('/'); return; }
      const { conversationId } = await continueSharedChat(token);
      go(`/?chat=${encodeURIComponent(conversationId)}`);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'That did not work. Try again.');
      setBusy(false);
    }
  }
  const goOnButton = <button type="button" disabled={busy} onClick={() => void goOn()} className="cz-btn">{busy && <Loader2 size={15} className="animate-spin" />} Continue this chat</button>;
  const saved = chat?.messages.reduce((sum, m) => sum + (m.receipt?.savedUsd ?? 0), 0) ?? 0;
  const spent = chat?.messages.reduce((sum, m) => sum + (m.receipt?.costUsd ?? 0), 0) ?? 0;

  return (
    <div className="h-dvh overflow-y-auto">
      <main className="mx-auto flex max-w-[760px] flex-col gap-6 px-4 pb-16 pt-5">
        <header className="flex items-center gap-2.5">
          <a href="/" className="flex items-center gap-2 text-ink-50 no-underline"><CascadeMark size={22} animate={false} /><span className="font-serif text-[20px] font-medium">Cascade</span></a>
          <span className="flex-1" />
          {chat && goOnButton}
        </header>
        {!chat && !error && <Loader2 size={18} className="animate-spin self-center" aria-label="Loading" />}
        {error && <p role="alert" className="m-0 text-ink-200">{error}</p>}
        {chat && (
          <>
            <div>
              <h1 className="m-0 font-serif text-[28px] font-medium leading-tight text-ink-50">{title}</h1>
              <p className="mb-0 mt-1.5 text-[13px] text-ink-400">
                A copy of someone&apos;s chat with Cascade, from {new Date(chat.updatedAt).toLocaleDateString(undefined, { dateStyle: 'long' })}. Cascade has not checked it.
              </p>
              {spent > 0 && (
                <p className="receipt mb-0 mt-1.5 text-ink-400">
                  This chat cost ${money(spent)}{saved > 0 && <span className="text-success-300"> · Cascade saved ${money(saved)} by giving the simpler parts to smaller models</span>}
                </p>
              )}
            </div>
            {chat.messages.map((m, i) => (m.role === 'user' ? (
              <div key={i} data-role="user" className="flex flex-col items-end gap-1.5">
                {!!m.attachments && <span className="flex items-center gap-1.5 text-[12.5px] text-ink-500"><FileText size={13} /> {m.attachments === 1 ? 'A file' : `${m.attachments} files`}, not shared</span>}
                <div className="max-w-[min(82%,600px)] whitespace-pre-wrap rounded-[14px] bg-bubble px-[15px] py-2.5 text-[15px] text-ink-50 [overflow-wrap:anywhere]">{m.content}</div>
              </div>
            ) : <Answer key={i} id={`shared-${i}`} content={m.content} receipt={m.receipt} />))}
            <footer className="flex flex-wrap items-center gap-3 border-t border-elev/10 pt-5 text-[13.5px] text-ink-400">
              <span className="flex-1">Continuing makes a copy in your own account. Nothing you do changes the original.</span>
              {goOnButton}
            </footer>
          </>
        )}
      </main>
      <Toaster />
    </div>
  );
}

function Answer({ id, content, receipt }: { id: string; content: string; receipt: Chat['messages'][number]['receipt'] }) {
  const { files, rest } = useMemo(() => extractGeneratedFiles(splitThinking(content).answer), [content]);
  const model = receipt?.model?.slice(receipt.model.indexOf(':') + 1);
  return (
    <div data-role="assistant" className="flex flex-col gap-2.5">
      <div className="cascade-answer prose prose-invert max-w-none"><Markdown>{rest}</Markdown></div>
      {files.map((f, i) => <GeneratedFileCard key={i} file={f} canSave={false} />)}
      <div className="flex items-center gap-2">
        {receipt && (
          <span className="receipt text-ink-500">
            {[model, receipt.costUsd ? `$${receipt.costUsd.toFixed(4)}` : null, receipt.savedUsd > 0 ? `saved $${money(receipt.savedUsd)}` : null].filter(Boolean).join(' · ')}
          </span>
        )}
        <ReadAloudButton id={id} getText={() => splitThinking(content).answer} />
      </div>
    </div>
  );
}
