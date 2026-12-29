import { describe, it, expect, vi } from 'vitest';
import { fireEvent, render, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import Markdown from './Markdown.js';
import { LocalFileContext } from './localFileLinks.js';

// The real normaliser, recording each text a render normalises — how often
// the component re-parses a streamed answer.
const normalised = vi.hoisted(() => [] as number[]);
vi.mock('@cascade/markdown', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@cascade/markdown')>();
  return {
    ...actual,
    createMathNormalizer: () => {
      const normalize = actual.createMathNormalizer();
      return (text: string) => {
        normalised.push(text.length);
        return normalize(text);
      };
    },
  };
});

describe('Markdown', () => {
  it('renders GFM tables and headings', () => {
    const { container, getByText } = render(<Markdown>{'# Title\n\n| a | b |\n|---|---|\n| 1 | 2 |'}</Markdown>);
    expect(getByText('Title').tagName).toBe('H1');
    expect(container.querySelector('table')).toBeInTheDocument();
  });

  it('renders LaTeX math via KaTeX', () => {
    const { container } = render(<Markdown>{'The mass–energy relation is $E = mc^2$.'}</Markdown>);
    // rehype-katex emits .katex spans for math.
    expect(container.querySelector('.katex')).toBeInTheDocument();
  });

  it('renders \\[…\\] display maths as an equation, not as a bracketed string', () => {
    // As Gemini wrote it. Before, Markdown read `\[` as an escaped bracket and
    // the reader saw "[ r = \operatorname{rank} E(\mathbb{Q}) ]".
    const { container } = render(
      <Markdown>{'The rank is given by\n\\[ r = \\operatorname{rank} E(\\mathbb{Q}) \\]\nwhere r is finite.'}</Markdown>,
    );
    expect(container.querySelector('.katex-display')).toBeInTheDocument();
    // KaTeX keeps the TeX in a MathML annotation for screen readers, so look
    // at what is left outside the rendered equation: no raw source there.
    const prose = container.cloneNode(true) as HTMLElement;
    prose.querySelectorAll('.katex').forEach((el) => el.remove());
    expect(prose.textContent).not.toContain('\\operatorname');
    expect(prose.textContent).not.toContain('[ r =');
  });

  it('renders \\(…\\) inline maths', () => {
    const { container } = render(<Markdown>{'where \\(n^2\\) is even'}</Markdown>);
    expect(container.querySelector('.katex')).toBeInTheDocument();
    expect(container.querySelector('.katex-display')).not.toBeInTheDocument();
    expect(container.textContent).not.toContain('\\(');
  });

  it('leaves prices as prices', () => {
    // remark-math pairs any two dollars: this rendered "5 and " as maths.
    const { container } = render(<Markdown>{'It costs $5 and $10 per month.'}</Markdown>);
    expect(container.querySelector('.katex')).not.toBeInTheDocument();
    expect(container.textContent).toBe('It costs $5 and $10 per month.');
  });

  it('keeps maths and a price apart in one sentence', () => {
    const { container } = render(<Markdown>{'Between $5 and $10, i.e. $x$ dollars.'}</Markdown>);
    expect(container.querySelectorAll('.katex')).toHaveLength(1);
    expect(container.textContent).toContain('Between $5 and $10, i.e.');
  });

  it('typesets display maths inside a blockquote, inside the quote', () => {
    const { container } = render(<Markdown>{'> \\[\n> x^2\n> \\]'}</Markdown>);
    expect(container.querySelector('blockquote .katex-display')).toBeInTheDocument();
  });

  it('shows an indented code block exactly as written', () => {
    const code = '    const price = "$5"\n    const m = "\\(x\\)"';
    const { container } = render(<Markdown>{`Example:\n\n${code}`}</Markdown>);
    expect(container.querySelector('pre code')?.textContent).toBe('const price = "$5"\nconst m = "\\(x\\)"\n');
  });

  it('keeps a code span intact beside prices', () => {
    const { container } = render(<Markdown>{'It costs $5; write `$x$` for value; another costs $10.'}</Markdown>);
    expect(container.querySelector('.katex')).not.toBeInTheDocument();
    expect(container.querySelector('code')?.textContent).toBe('$x$');
    expect(container.textContent).toBe('It costs $5; write $x$ for value; another costs $10.');
  });

  it('shows price tiers as price tiers', () => {
    const { container } = render(<Markdown>{'Restaurant A: $$, restaurant B: $$.'}</Markdown>);
    expect(container.querySelector('.katex')).not.toBeInTheDocument();
    expect(container.textContent).toBe('Restaurant A: $$, restaurant B: $$.');
  });

  it('leaves maths delimiters in a code block alone', () => {
    const { container } = render(<Markdown>{'```latex\n\\[ x^2 \\]\n```'}</Markdown>);
    expect(container.querySelector('.katex')).not.toBeInTheDocument();
    expect(container.querySelector('pre code')?.textContent).toContain('\\[ x^2 \\]');
  });

  it('renders a streamed answer exactly as the finished one', async () => {
    // The component keeps one normaliser per message and feeds it the text it
    // shows; what the reader sees at the end must not depend on that.
    const answer = 'It costs $5 and $10.\n\nThe rank is \\(r\\).\n\n\\[ x^2 + y^2 \\]\n\n- item $x$\n- costs $3';
    const streamed = render(<Markdown>{answer.slice(0, 1)}</Markdown>);
    for (let n = 1; n <= answer.length; n += 3) streamed.rerender(<Markdown>{answer.slice(0, n)}</Markdown>);
    streamed.rerender(<Markdown>{answer}</Markdown>);
    const fresh = render(<Markdown>{answer}</Markdown>);
    await waitFor(() => expect(streamed.container.innerHTML).toBe(fresh.container.innerHTML));
    expect(streamed.container.querySelectorAll('.katex-display')).toHaveLength(1);
  });

  it('renders a different answer in full when the component is reused', async () => {
    const { container, rerender } = render(<Markdown>{'First answer, $x$ and more.\n\nA second paragraph.'}</Markdown>);
    rerender(<Markdown>{'It costs $5 and $10 per month.'}</Markdown>);
    await waitFor(() => expect(container.textContent).toBe('It costs $5 and $10 per month.'));
    expect(container.querySelector('.katex')).not.toBeInTheDocument();
  });

  it('re-renders a long streamed answer as often as its cost allows, not on every token', async () => {
    // One long paragraph: no block of it is final until it ends, so each
    // render parses all of it. Rendering on every token was quadratic.
    const answer = 'The rank is \\(r\\), it costs $5, and $x^2$ holds for every n. '.repeat(200);
    const steps = 60;
    const streamed = render(<Markdown>{answer.slice(0, 64)}</Markdown>);
    normalised.length = 0;
    for (let k = 1; k <= steps; k++) {
      streamed.rerender(<Markdown>{answer.slice(0, Math.ceil((answer.length * k) / steps))}</Markdown>);
    }
    expect(normalised.length).toBeLessThan(steps / 4);
    // And the finished answer is what it ends on.
    const fresh = render(<Markdown>{answer}</Markdown>);
    await waitFor(() => expect(streamed.container.innerHTML).toBe(fresh.container.innerHTML), { timeout: 5_000 });
  });

  it('typesets display maths that the sentence punctuation follows', () => {
    const { container } = render(
      <Markdown>{'The identity\n\\begin{align*}\na &= b\n\\end{align*}.\nholds, and so does\n$$\nx^2\n$$.\n\nNext, $y$ here.'}</Markdown>,
    );
    // Both displays, and the inline maths after the `$$.` that used to be
    // swallowed by a block remark-math never closed.
    expect(container.querySelectorAll('.katex-display')).toHaveLength(2);
    expect(container.querySelectorAll('.katex')).toHaveLength(3);
  });

  it('highlights a fenced code block and adds a copy button', () => {
    const { container, getByLabelText } = render(<Markdown>{'```ts\nconst x: number = 1;\n```'}</Markdown>);
    expect(container.querySelector('pre code')).toBeInTheDocument();
    expect(getByLabelText('Copy')).toBeInTheDocument();
  });

  it('routes a ```mermaid block to the diagram renderer (not a code block)', () => {
    const { getByText } = render(<Markdown>{'```mermaid\ngraph TD; A-->B;\n```'}</Markdown>);
    // Mermaid loads lazily; before the async import resolves it shows a loader.
    expect(getByText(/Rendering diagram/i)).toBeInTheDocument();
  });

  it('does NOT render raw HTML from the model (no rehype-raw)', () => {
    const { container } = render(<Markdown>{'<img src=x onerror="alert(1)"> hello'}</Markdown>);
    // The <img> must not become a real element — it stays inert text.
    expect(container.querySelector('img')).not.toBeInTheDocument();
  });

  describe('a link to a file in the run\'s workspace', () => {
    // A sandbox run wrote [Download the stories PDF](stories.pdf): as a link it opened the
    // site's home page. It must fetch the file from the chat's sandbox, never navigate.
    it('is a button that saves the file from the chat\'s sandbox', async () => {
      const open = vi.fn(async () => true);
      const { getByRole, container } = render(
        <LocalFileContext.Provider value={open}><Markdown>{'[Download the stories PDF](stories.pdf)'}</Markdown></LocalFileContext.Provider>,
      );
      expect(container.querySelector('a')).toBeNull();
      fireEvent.click(getByRole('button', { name: /Download the stories PDF/ }));
      await waitFor(() => expect(open).toHaveBeenCalledWith('stories.pdf'));
    });

    it('says so when the sandbox no longer has it', async () => {
      const open = vi.fn(async () => false);
      const { getByRole, findByRole } = render(
        <LocalFileContext.Provider value={open}><Markdown>{'[View agents.md](agents.md)'}</Markdown></LocalFileContext.Provider>,
      );
      fireEvent.click(getByRole('button', { name: /View agents.md/ }));
      expect((await findByRole('status')).textContent).toMatch(/agents\.md is not in this chat's sandbox/);
    });

    it('is plain text where no sandbox can answer, not a link to the site', () => {
      const { container, getByText } = render(<Markdown>{'[the stories](stories.pdf)'}</Markdown>);
      expect(container.querySelector('a')).toBeNull();
      expect(getByText('the stories').tagName).toBe('SPAN');
    });

    it('leaves web links and site paths as links', () => {
      const { container } = render(<Markdown>{'[site](https://example.com) and [file](/api/files/abc)'}</Markdown>);
      expect([...container.querySelectorAll('a')].map((a) => a.getAttribute('href'))).toEqual(['https://example.com', '/api/files/abc']);
    });
  });

  it('shows its own pictures at once, and one from another site only when it is asked for', () => {
    const { container, getByRole, getByText } = render(<Markdown>{'![mine](/api/files/abc)\n\n[![a chart](https://example.com/c.png?data=secret)](https://example.com/page)'}</Markdown>);
    expect([...container.querySelectorAll('img')].map((i) => i.getAttribute('src'))).toEqual(['/api/files/abc']);
    expect(getByText('example.com')).toBeInTheDocument();
    const button = getByRole('button', { name: 'Show picture' });
    expect(button.closest('[title]')).toHaveAttribute('title', 'https://example.com/c.png?data=secret');
    // In a link: the click shows the picture and goes nowhere.
    expect(fireEvent.click(button)).toBe(false);
    const shown = container.querySelectorAll('img')[1]!;
    expect(shown).toHaveAttribute('src', 'https://example.com/c.png?data=secret');
    expect(shown).toHaveAttribute('referrerpolicy', 'no-referrer');
  });

  it('asks again when the address changes, as it does while an answer is written', async () => {
    const { container, getByRole, rerender } = render(<Markdown>{'![x](https://example.com/a)'}</Markdown>);
    fireEvent.click(getByRole('button', { name: 'Show picture' }));
    expect(container.querySelector('img')).toBeInTheDocument();
    rerender(<Markdown>{'![x](https://example.com/ab)'}</Markdown>);
    await waitFor(() => expect(container.querySelector('[title="https://example.com/ab"]')).toBeInTheDocument());
    expect(container.querySelector('img')).not.toBeInTheDocument();
  });

  it('holds a diagram that may load something, and shows its source meanwhile', () => {
    const { getByRole, getByText } = render(<Markdown>{'```mermaid\nflowchart TD\n A@{ img: "https://example.com/a.png" }\n```'}</Markdown>);
    expect(getByText(/may load something from another site/)).toBeInTheDocument();
    expect(getByText(/A@\{ img/)).toBeInTheDocument();
    fireEvent.click(getByRole('button', { name: 'Show diagram' }));
    expect(getByText('Rendering diagram…')).toBeInTheDocument();
  });
});
