// The answer in the terminal while it is written: drawn at most every 50 ms, and one version at a time.

const EVERY_MS = 50;

export interface AnswerToken { text?: string; tierId?: string; primary?: boolean }

export class LiveAnswer {
  private waiting = '';
  private timer?: NodeJS.Timeout;

  /** `root` is the tier whose words are the answer where an event does not say so itself. */
  constructor(private readonly root: () => string, private readonly draw: { append: (text: string) => void; replace: (text: string) => void }) {}

  readonly token = ({ text, tierId, primary }: AnswerToken): void => {
    // An agent at work, or the root's own correction, which is shown once it is whole.
    if (!(primary ?? tierId === this.root()) || !text) return;
    this.waiting += text;
    this.timer ??= setTimeout(this.flush, EVERY_MS);
  };

  /** Corrected: this takes the place of what was written, or what comes next does. */
  readonly replace = ({ text, primary }: AnswerToken): void => {
    if (primary === false || typeof text !== 'string') return;
    this.waiting = '';
    this.draw.replace(text);
  };

  readonly flush = (): void => {
    this.stop();
    if (this.waiting) this.draw.append(this.waiting);
    this.waiting = '';
  };

  stop(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
  }
}
