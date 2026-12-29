// What HTML in a Markdown file is shown as: its pictures, links and words, as the Markdown
// for them would be. A README often begins with some. None of it is ever put into the page as
// HTML, so there is nothing in it that could run or load by itself.

import type { Html, PhrasingContent, Root, RootContent } from 'mdast';

const text = (value: string): PhrasingContent => ({ type: 'text', value });

/** The parts of an element, one after the other. */
function wordsOf(from: Node): PhrasingContent[] {
  return [...from.childNodes].flatMap((node): PhrasingContent[] => {
    if (node.nodeType === Node.TEXT_NODE) return node.textContent ? [text(node.textContent.replace(/\s+/g, ' '))] : [];
    if (!(node instanceof Element)) return [];
    const inside = () => wordsOf(node) as never[];
    switch (node.tagName) {
      case 'SCRIPT': case 'STYLE': case 'TEMPLATE': return [];
      case 'IMG': return [{ type: 'image', url: node.getAttribute('src') ?? '', alt: node.getAttribute('alt') ?? '' }];
      case 'BR': return [{ type: 'break' }];
      case 'A': return [{ type: 'link', url: node.getAttribute('href') ?? '', children: inside() }];
      case 'B': case 'STRONG': case 'SUMMARY': return [{ type: 'strong', children: inside() }];
      case 'I': case 'EM': return [{ type: 'emphasis', children: inside() }];
      case 'CODE': case 'KBD': return [{ type: 'inlineCode', value: node.textContent ?? '' }];
      default: return wordsOf(node);
    }
  });
}

/** A piece between two blocks. A page parsed this way is never shown: nothing in it loads or runs. */
function blockOf(html: Html): RootContent[] {
  const page = new DOMParser().parseFromString(html.value, 'text/html');
  return [...page.body.childNodes].flatMap((node): RootContent[] => {
    const depth = node instanceof Element ? /^H([1-6])$/.exec(node.tagName)?.[1] : undefined;
    const children = node instanceof Element && !['IMG', 'BR', 'A', 'SCRIPT', 'STYLE', 'TEMPLATE'].includes(node.tagName) ? wordsOf(node) : wordsOf(wrap(node));
    if (!children.some((c) => c.type !== 'text' || c.value.trim())) return [];
    return [depth ? { type: 'heading', depth: Number(depth) as 1, children } : { type: 'paragraph', children }];
  });
}
const wrap = (node: Node): Node => { const holds = document.implementation.createHTMLDocument('').createElement('div'); holds.append(node.cloneNode(true)); return holds; };

/** For ReactMarkdown: `remarkPlugins={[…, htmlInMarkdown]}`. */
export function htmlInMarkdown() {
  const walk = (parent: { children: RootContent[] }, block: boolean): void => {
    parent.children = parent.children.flatMap((node): RootContent[] => {
      // Within a line a tag comes by itself, its words beside it: those stay, and only a picture or a break is more than that.
      if (node.type === 'html') return block ? blockOf(node) : wordsOf(new DOMParser().parseFromString(node.value, 'text/html').body).filter((c) => c.type === 'image' || c.type === 'break');
      if ('children' in node) walk(node as { children: RootContent[] }, ['blockquote', 'listItem', 'list', 'footnoteDefinition'].includes(node.type));
      return [node];
    });
  };
  return (tree: Root): void => walk(tree, true);
}
