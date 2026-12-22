/** Puts spoken words where the cursor is (over the selection, if any), spaced from their neighbours. */
export function insertSpoken(text: string, start: number, end: number, spoken: string): { text: string; caret: number } {
  const before = text.slice(0, start);
  const after = text.slice(end);
  const left = before && !/\s$/.test(before) ? ' ' : '';
  const right = after && !/^[\s.,;:!?)]/.test(after) ? ' ' : '';
  return { text: before + left + spoken + right + after, caret: before.length + left.length + spoken.length + right.length };
}

/** Where dictated words go. */
export interface DictationTarget {
  /** Listening has begun. */
  begin(): void;
  /** Everything said so far, in place of what was given before. */
  words(text: string): void;
  /** It is over: keep the words, or put everything back as it was. */
  end(keep: boolean): void;
}

export interface MessageBox {
  read(): { text: string; start: number; end: number };
  /** `caret` is given once the words are final. */
  write(text: string, caret?: number): void;
}

/** Writes the words into a message box as they come, at the place the cursor was when it began. */
export function intoBox(box: MessageBox): DictationTarget {
  let before = { text: '', start: 0, end: 0 };
  let next: { text: string; caret: number } | null = null;
  return {
    begin() { before = box.read(); next = null; },
    words(text) {
      next = text ? insertSpoken(before.text, before.start, before.end, text) : null;
      box.write(next?.text ?? before.text);
    },
    end(keep) {
      if (!next) return;
      if (keep) box.write(next.text, next.caret);
      else box.write(before.text, before.end);
      next = null;
    },
  };
}
