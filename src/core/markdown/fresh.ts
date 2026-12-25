// The newest words of an answer that is being written, each in an element of its own, so that the
// style sheet can fade in the ones that have just come (`.fresh-word`). A word keeps its element
// while more is written, and so appears once.

interface Node { type: string; tagName?: string; value?: string; properties?: Record<string, unknown>; children?: Node[] }

/** Blocks at the end that are split: the one being written, and the one before, whose last words may still be appearing. */
const BLOCKS = 2;
/** Words in a block, above which it is left as it is. */
const MAX_WORDS = 800;
const HOLDS_TEXT = new Set(['p', 'li', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'td', 'th']);
const SPLIT_IN = new Set(['strong', 'em', 'del']);

/** For react-markdown's rehypePlugins, only while the answer is being written. */
export function rehypeFreshWords() {
  return (tree: unknown): void => {
    const blocks: Node[] = [];
    // The innermost ones, last first: a list's last item, not the list.
    const find = (node: Node): void => {
      const before = blocks.length;
      for (const child of [...(node.children ?? [])].reverse()) {
        if (blocks.length >= BLOCKS) return;
        if (child.type === 'element' && child.tagName !== 'pre') find(child);
      }
      if (blocks.length === before && node.tagName && HOLDS_TEXT.has(node.tagName)) blocks.push(node);
    };
    find(tree as Node);
    for (const block of blocks) {
      const count = { words: 0 };
      const children = split(block, count);
      if (count.words <= MAX_WORDS) block.children = children;
    }
  };
}

function split(node: Node, count: { words: number }): Node[] {
  return (node.children ?? []).flatMap((child): Node[] => {
    if (child.type === 'element') return [SPLIT_IN.has(child.tagName ?? '') ? { ...child, children: split(child, count) } : child];
    if (child.type !== 'text') return [child];
    const words = child.value?.match(/\S+\s*|\s+/g) ?? [];
    count.words += words.length;
    return words.map((value) => (value === '\n' ? { type: 'text', value } : { type: 'element', tagName: 'span', properties: { className: ['fresh-word'] }, children: [{ type: 'text', value }] }));
  });
}
