// ─────────────────────────────────────────────
//  Cascade AI — `cascade index` Command
// ─────────────────────────────────────────────
//
// Builds or refreshes the workspace code index that powers the `code_search`
// tool. Incremental: only files whose contents changed since the last run are
// re-embedded.

import chalk from 'chalk';
import path from 'node:path';
import fs from 'node:fs';
import { openSqlite } from '../../utils/sqlite.js';
import { ConfigManager } from '../../config/index.js';
import { CascadeIgnore } from '../../config/ignore.js';
import { PrivacyPaths } from '../../core/privacy/paths.js';
import { statePath, STATE } from '../../config/project-state.js';
import { WorkspaceGate } from '../../tools/workspace-gate.js';
import { WorkspaceIndex } from '../../retrieval/workspace-index.js';
import { describeEmbedFailure, embedderFromProviders } from '../../retrieval/embedder.js';
import { LLMReranker, chatCompleterFromProviders } from '../../retrieval/rerank.js';

export async function indexCommand(dirPath?: string): Promise<void> {
  const workspace = path.resolve(dirPath || process.cwd());
  const cm = new ConfigManager(workspace);
  await cm.load();
  const config = cm.getConfig();

  const embedder = embedderFromProviders(config.providers);
  if (!embedder) {
    console.log(chalk.red('\n  No embeddings-capable provider configured.'));
    console.log(chalk.dim('  Add an OpenAI, OpenAI-compatible, Gemini or Ollama provider, then re-run `cascade index`.\n'));
    process.exitCode = 1;
    return;
  }

  // Resolved against the workspace, as a run resolves it: both must open one file.
  const dbPath = config.codeIndex?.dbPath ? path.resolve(workspace, config.codeIndex.dbPath) : statePath(workspace, STATE.codeIndex);
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = openSqlite(dbPath);
  db.pragma('journal_mode = WAL');

  const complete = chatCompleterFromProviders(config.providers);
  const reranker = complete ? new LLMReranker({ complete }) : undefined;

  const ignore = new CascadeIgnore();
  await ignore.load(workspace);
  const privacy = new PrivacyPaths(config.privacy?.paths ?? [], { workspaceRoot: workspace });

  const index = new WorkspaceIndex({
    root: workspace,
    db,
    embedder,
    reranker,
    // Local-only files stay out: indexing would send them to the embedder.
    isIgnored: (abs) => ignore.isIgnored(abs, workspace) || privacy.coversFile(abs, workspace),
    // …and so does what a local-only command in a run is writing meanwhile.
    whileReading: whileReadingIn(workspace),
  });

  console.log(chalk.magenta(`\n  ◈ Indexing ${workspace}`));
  console.log(chalk.dim(`    Embeddings: ${embedder.provider} · ${embedder.model}\n`));
  let seen = 0;
  let res: Awaited<ReturnType<typeof index.refresh>>;
  try {
    res = await index.refresh(() => {
      seen++;
      if (seen % 10 === 0) process.stdout.write(chalk.dim(`  …embedded ${seen} changed files\r`));
    });
  } catch (err) {
    db.close();
    console.log(chalk.red(`  ✗ ${describeEmbedFailure(err, embedder)}\n`));
    process.exitCode = 1;
    return;
  }

  console.log(
    chalk.green(`  ✓ ${res.filesIndexed} file(s) indexed`) +
      chalk.dim(` · ${res.chunks} chunks · ${res.filesUnchanged} unchanged · ${res.filesRemoved} removed`),
  );
  console.log(chalk.dim(`  Index: ${dbPath}`));
  if (!config.codeIndex?.enabled) {
    console.log(chalk.dim('  Tip: set codeIndex.enabled = true in your config to give runs the code_search tool.'));
  }
  console.log('');
  db.close();
}

/**
 * Each file read with the workspace's tool calls, in this process and every
 * other: never while a command — which could swap a file the index checked
 * for a symlink to `.env` — or a local-only one's writes are under way.
 */
export function whileReadingIn(workspace: string): <T>(read: () => Promise<T>) => Promise<T> {
  return async (read) => {
    const leave = await WorkspaceGate.for(workspace).enter('tools', true);
    try { return await read(); } finally { leave(); }
  };
}
