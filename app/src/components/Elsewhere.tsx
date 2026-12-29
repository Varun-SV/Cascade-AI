import { useState } from 'react';
import { Image as ImageIcon } from 'lucide-react';
import { isOwnPicture, siteOf } from '@cascade/markdown';

const CARD: React.CSSProperties = {
  display: 'inline-flex', flexWrap: 'wrap', alignItems: 'center', gap: 10, maxWidth: '100%', margin: '6px 0', padding: '8px 12px',
  border: '1px solid var(--border)', borderRadius: 9, color: 'var(--text-muted)', fontSize: 13, overflowWrap: 'anywhere',
};

/** Where something would be loaded from, and the button to do it. In a link, the button does not follow it. */
function Card({ text, title, label, onShow }: { text: React.ReactNode; title?: string; label: string; onShow: () => void }) {
  return (
    <span style={CARD} title={title}>
      <ImageIcon size={15} style={{ flexShrink: 0 }} aria-hidden />
      <span>{text}</span>
      <button type="button" className="cx-btn" onClick={(e) => { e.preventDefault(); e.stopPropagation(); onShow(); }}>{label}</button>
    </span>
  );
}

/** A picture of an answer. One from another site is loaded once it is asked for (src/core/markdown/elsewhere.ts). */
export function Picture({ src, alt }: { src?: string; alt?: string }) {
  const [asked, setAsked] = useState<string | null>(null);
  if (!src) return alt ? <span>{alt}</span> : null;
  const page = window.location.href;
  if (isOwnPicture(src, page)) return <img src={src} alt={alt ?? ''} />;
  if (asked === src) return <img src={src} alt={alt ?? ''} referrerPolicy="no-referrer" />;
  return <Card text={<>{alt ? <>{alt} · </> : null}Picture from <b>{siteOf(src, page)}</b></>} title={src} label="Show picture" onShow={() => setAsked(src)} />;
}

/** A diagram that may load something from elsewhere, before it is drawn. `source`: its code, to be read. */
export function HeldDiagram({ source, onShow }: { source: React.ReactNode; onShow: () => void }) {
  return <><Card text="This diagram contains an address and may load something from another site." label="Show diagram" onShow={onShow} />{source}</>;
}
