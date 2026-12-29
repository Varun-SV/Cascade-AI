import { useState, type ComponentProps, type ReactNode } from 'react';
import { ImageIcon } from 'lucide-react';
import type { ExtraProps } from 'react-markdown';
import { isOwnPicture, siteOf } from '@cascade/markdown';

/** Where something would be loaded from, and the button to do it. Spans: it can stand in the middle of a line. */
function Card({ text, title, label, onShow }: { text: ReactNode; title?: string; label: string; onShow: () => void }) {
  return (
    <span className="my-2 inline-flex max-w-full flex-wrap items-center gap-x-3 gap-y-2 rounded-xl border border-elev/10 bg-elev/[0.04] px-3 py-2 text-[13px] text-ink-300" title={title}>
      <ImageIcon size={16} className="shrink-0" aria-hidden />
      <span className="min-w-0 break-words">{text}</span>
      {/* A picture can stand in a link: the button shows it, and does not follow the link. */}
      <button type="button" className="cz-btn cz-btn-ghost cz-btn-sm" onClick={(e) => { e.preventDefault(); e.stopPropagation(); onShow(); }}>{label}</button>
    </span>
  );
}

/**
 * A picture of an answer. One from another site is loaded once the reader has asked for it: its
 * address is written by a model and would tell that site whatever stands in it.
 */
export function Picture({ src, alt, node: _node, ...rest }: ComponentProps<'img'> & ExtraProps) {
  // Which one was asked for. While an answer is written, the address still changes.
  const [asked, setAsked] = useState<string | null>(null);
  if (!src) return alt ? <span>{alt}</span> : null;
  const page = window.location.href;
  if (isOwnPicture(src, page)) return <img src={src} alt={alt ?? ''} {...rest} />;
  if (asked === src) return <img src={src} alt={alt ?? ''} referrerPolicy="no-referrer" {...rest} />;
  return <Card text={<>{alt ? <>{alt} · </> : null}Picture from <b className="text-ink-50">{siteOf(src, page)}</b></>} title={src} label="Show picture" onShow={() => setAsked(src)} />;
}

/** A diagram that may load something from elsewhere, before it is drawn. */
export function HeldDiagram({ code, onShow }: { code: string; onShow: () => void }) {
  return (
    <div className="my-2">
      <Card text="This diagram contains an address and may load something from another site." label="Show diagram" onShow={onShow} />
      <pre className="overflow-x-auto rounded-xl bg-sunk px-3.5 py-3 text-xs text-ink-300">{code}</pre>
    </div>
  );
}
