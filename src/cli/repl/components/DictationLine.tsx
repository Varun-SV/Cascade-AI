// ─────────────────────────────────────────────
//  Cascade AI — what dictation is doing, above the prompt
// ─────────────────────────────────────────────

import React, { useEffect, useState, useSyncExternalStore } from 'react';
import { Box, Text } from 'ink';
import { DOWNLOAD_QUESTION, percent, recordingClock } from '../../../core/speech/wording.js';
import type { Theme } from '../../../types.js';
import { terminalDictation } from '../../dictation/index.js';

const HEIGHTS = '▁▂▃▄▅▆▇█';
const SHOWN = 16;

export function wave(levels: readonly number[]): string {
  return levels.slice(-SHOWN).map((l) => HEIGHTS[Math.min(HEIGHTS.length - 1, Math.floor(l * HEIGHTS.length))]).join('');
}

export function DictationLine({ theme }: { theme: Theme }): React.ReactElement | null {
  const dictation = terminalDictation();
  const state = useSyncExternalStore(dictation.subscribe, dictation.state);
  if (state.stage === 'idle') return null;
  const hint = (text: string) => <Text color={theme.colors.muted}>  {text}</Text>;
  let line: React.ReactElement;
  switch (state.stage) {
    case 'needs-model':
      line = <Text>{DOWNLOAD_QUESTION}{hint('Enter to download · Esc not now')}</Text>;
      break;
    case 'downloading':
      line = <Text>Downloading the speech model {percent(state.share)}{hint('Esc to stop')}</Text>;
      break;
    case 'starting':
      line = <Text>Starting the microphone…</Text>;
      break;
    case 'recording':
      line = <Listening theme={theme} since={state.startedAt} levels={state.levels} />;
      break;
    case 'transcribing':
      line = <Text>Writing down the last words…{hint('Esc to discard')}</Text>;
      break;
    case 'failed':
      line = <Text color="red">{state.message}</Text>;
      break;
  }
  return <Box paddingX={1}>{line}</Box>;
}

function Listening({ theme, since, levels }: { theme: Theme; since: number; levels: readonly number[] }): React.ReactElement {
  const [now, setNow] = useState(since);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  return (
    <Text>
      <Text color="red">● </Text>Listening {recordingClock(now - since)} <Text color={theme.colors.accent}>{wave(levels)}</Text>
      <Text color={theme.colors.muted}>  Enter when done · Esc to discard</Text>
    </Text>
  );
}
