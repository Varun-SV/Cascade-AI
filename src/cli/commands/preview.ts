// ─────────────────────────────────────────────
//  Cascade AI — `cascade preview [page]`
// ─────────────────────────────────────────────

import chalk from 'chalk';
import { FolderPreview, pageIn, previewSaid } from '../preview.js';

/** Shows a website in this folder, live, until it is stopped. */
export async function previewCommand(root: string, page: string | undefined, opts: { open?: boolean } = {}): Promise<void> {
  const preview = new FolderPreview(root, {
    onAsk: (text) => { console.log(`\n${chalk.cyan('For Cascade:')} ${text}`); return 'The words are in the terminal. With /preview in Cascade they go right into your message.'; },
  });
  try {
    console.log(previewSaid(await preview.open(pageIn(root, page), opts.open === false ? () => false : undefined)));
  } catch (err) {
    console.error(chalk.red(err instanceof Error ? err.message : String(err)));
    process.exitCode = 1;
    return;
  }
  console.log(chalk.gray('Press Ctrl+C to stop'));
  // The server alone does not keep the process alive.
  setInterval(() => undefined, 1 << 30);
  await new Promise(() => undefined);
}
