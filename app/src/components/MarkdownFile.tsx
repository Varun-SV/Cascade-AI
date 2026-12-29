import { useEffect, useMemo, useRef, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import { fileKind } from '../lib/file-kind.js';
import { htmlInMarkdown } from '../lib/html-in-markdown.js';
import { besideFile, pageOf, sectionName } from '../lib/markdown-file.js';
import { CHAT_REHYPE_PLUGINS, CHAT_REMARK_PLUGINS, prepareAnswer } from '../lib/markdown.js';
import { openFile } from '../lib/open-files.js';
import { openOnWeb } from '../lib/docs.js';
import { Picture } from './Elsewhere.js';
import { markdownComponents } from './Message.js';

/** A picture that is a file beside the Markdown one. */
function FilePicture({ path, alt }: { path: string; alt?: string }) {
  const [src, setSrc] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    const { kind, mime } = fileKind(path, new Uint8Array());
    if (kind === 'image' && mime) void window.cascade?.fs.readFileDataUrl(path, mime).then((r) => { if (live && r.ok) setSrc(r.url); }).catch(() => {});
    return () => { live = false; };
  }, [path]);
  return src ? <img src={src} alt={alt ?? ''} /> : alt ? <span>{alt}</span> : null;
}

/** A Markdown file as the page it makes. Its links lead to the files beside it, or to the person's browser. */
export function MarkdownFile({ path, text }: { path: string; text: string }) {
  const page = useRef<HTMLDivElement>(null);
  const shown = useMemo(() => {
    const follow = (href: string): void => {
      if (href.startsWith('#')) {
        const to = sectionName(decodeURIComponent(href.slice(1)));
        [...(page.current?.querySelectorAll('h1, h2, h3, h4, h5, h6') ?? [])].find((h) => sectionName(h.textContent ?? '') === to)?.scrollIntoView({ block: 'start' });
        return;
      }
      const file = besideFile(path, href);
      if (file) void openFile(file, { passing: true }); else openOnWeb(href);
    };
    return (
      <ReactMarkdown
        remarkPlugins={[...(CHAT_REMARK_PLUGINS ?? []), htmlInMarkdown]} rehypePlugins={CHAT_REHYPE_PLUGINS}
        components={{
          ...markdownComponents,
          a: ({ href = '', children }) => <a href={href} title={href} onClick={(e) => { e.preventDefault(); follow(href); }}>{children}</a>,
          img: ({ src, alt }) => { const file = typeof src === 'string' ? besideFile(path, src) : null; return file ? <FilePicture path={file} alt={alt} /> : <Picture src={typeof src === 'string' ? src : undefined} alt={alt} />; },
        }}
      >{prepareAnswer(pageOf(text))}</ReactMarkdown>
    );
  }, [path, text]);
  return <div ref={page} className="cx-page-of-file" tabIndex={0}><div className="cx-read">{shown}</div></div>;
}
