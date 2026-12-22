// Turns the model's token ids into text.

export interface Vocab {
  /** The id that means "nothing here": always the last one. */
  blank: number;
  decode(ids: readonly number[]): string;
}

/** Reads vocab.txt: one `piece id` per line. */
export function parseVocab(text: string): Vocab {
  const pieces: string[] = [];
  for (const line of text.split('\n')) {
    const at = line.lastIndexOf(' ');
    if (at > 0) pieces[Number(line.slice(at + 1))] = line.slice(0, at);
  }
  const blank = pieces.indexOf('<blk>');
  if (blank !== pieces.length - 1 || blank < 1) throw new Error('The speech model\'s vocabulary is not in the expected form.');
  const encoder = new TextEncoder();
  return {
    blank,
    decode(ids) {
      const bytes: number[] = [];
      for (const id of ids) {
        const piece = pieces[id];
        if (piece === undefined) continue;
        const byte = /^<0x([0-9A-F]{2})>$/i.exec(piece);
        if (byte) bytes.push(parseInt(byte[1]!, 16));
        else if (/^<.+>$/.test(piece)) continue; // <unk>, <|endoftext|> and the like: markers, never text
        else bytes.push(...encoder.encode(piece.replaceAll('▁', ' ')));
      }
      return new TextDecoder().decode(Uint8Array.from(bytes)).trim();
    },
  };
}
