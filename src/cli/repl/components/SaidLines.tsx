// ─────────────────────────────────────────────
//  Cascade AI — what was typed during a run, above the prompt
// ─────────────────────────────────────────────

import React from 'react';
import { Box, Text } from 'ink';
import { standing, type UpNext } from '../../../core/steering/standing.js';
import type { Theme } from '../../../types.js';

const SHOWN = 3;
const MAX_TEXT = 48;
const NEXT = 'Up next  ';

export interface SaidLine { key: string; lead: string; text: string; note: string }

/** One line each: the latest changes and where they stand, then the first that go next. */
export function saidLines(said: readonly UpNext[]): SaidLine[] {
  const short = (text: string) => { const t = text.replace(/\s+/g, ' ').trim(); return t.length > MAX_TEXT ? `${t.slice(0, MAX_TEXT - 1).trimEnd()}…` : t; };
  const lead = (i: number) => (i ? ' '.repeat(NEXT.length) : NEXT);
  const next = said.filter((s) => s.status === 'next');
  return [
    ...said.filter((s) => s.status !== 'next' && s.status !== 'answered').slice(-SHOWN).map((s) => ({ key: s.id, lead: '↳ ', text: short(s.text), note: standing(s) })),
    ...next.slice(0, SHOWN).map((s, i) => ({
      key: s.id, lead: lead(i), text: short(s.text),
      note: !i && s.waiting === 'asks' ? 'Esc to edit or send it' : s.late ? 'came too late for this answer' : '',
    })),
    ...(next.length > SHOWN ? [{ key: 'more', lead: lead(1), text: `and ${next.length - SHOWN} more`, note: '' }] : []),
  ];
}

export function SaidLines({ lines, theme }: { lines: readonly SaidLine[]; theme: Theme }): React.ReactElement | null {
  if (!lines.length) return null;
  return (
    <Box flexDirection="column" paddingLeft={1}>
      {lines.map((l) => (
        <Text key={l.key} wrap="truncate-end">
          <Text color={theme.colors.muted}>{l.lead}</Text>{l.text}{l.note ? <Text color={theme.colors.muted}> · {l.note}</Text> : null}
        </Text>
      ))}
    </Box>
  );
}
