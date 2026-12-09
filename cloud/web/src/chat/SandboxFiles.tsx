import { useCallback, useEffect, useState } from 'react';
import { Download, RefreshCw } from 'lucide-react';
import type { BrowserSandbox, SandboxFile } from '../sandbox/sandbox.js';

interface Props {
  /** This tab's sandbox, or null when it has none. */
  sandbox: Pick<BrowserSandbox, 'files' | 'read'> | null;
  /** Changes when the run does something, so the list is read again. */
  version: unknown;
  /** Makes the download; a test passes its own. */
  save?: (name: string, bytes: Uint8Array) => void;
}

const MIME: Record<string, string> = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml',
  csv: 'text/csv', txt: 'text/plain', md: 'text/markdown', json: 'application/json', html: 'text/html', pdf: 'application/pdf',
};

/** Saves bytes as a download named after the file. */
export function saveBytes(name: string, bytes: Uint8Array): void {
  const ext = name.split('.').pop()?.toLowerCase() ?? '';
  const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type: MIME[ext] ?? 'application/octet-stream' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name.split('/').pop() || 'file';
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

function size(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

/**
 * The files in this tab's sandbox, each with a download: what a run made there (a chart,
 * a cleaned CSV) is the user's to keep. Read from the tab itself, never via the server.
 */
export default function SandboxFiles({ sandbox, version, save = saveBytes }: Props) {
  const [files, setFiles] = useState<SandboxFile[] | null>(null);
  const [failed, setFailed] = useState<string | null>(null);

  const load = useCallback(() => {
    if (!sandbox) return;
    sandbox.files().then((f) => { setFiles(f); setFailed(null); }, (e: unknown) => setFailed(e instanceof Error ? e.message : String(e)));
  }, [sandbox]);

  useEffect(() => { load(); }, [load, version]);

  if (!sandbox) return null;
  const download = (path: string) => {
    sandbox.read(path).then((bytes) => save(path, bytes), (e: unknown) => setFailed(`Could not read ${path}: ${e instanceof Error ? e.message : String(e)}`));
  };

  const refresh = (
    <button type="button" onClick={load} aria-label="Refresh the sandbox's files" className="rounded-md p-1 text-ink-500 hover:bg-elev/[0.05] hover:text-ink-300">
      <RefreshCw size={13} />
    </button>
  );

  // Before any file exists this is one quiet line, not an empty box: a run's first
  // minutes showed two blocks about a sandbox with nothing in it.
  if (files && files.length === 0 && !failed) {
    return (
      <section aria-label="Files in the sandbox" className="flex items-center gap-1.5 px-1 text-[12.5px] text-ink-500">
        <span className="min-w-0 flex-1">No files yet. They stay while this tab is open.</span>
        {refresh}
      </section>
    );
  }

  return (
    <section aria-label="Files in the sandbox" className="rounded-xl bg-sunk/60 p-2.5" style={{ boxShadow: 'inset 0 0 0 1px rgb(var(--c-elev) / 0.1)' }}>
      <div className="mb-1.5 flex items-center gap-2">
        <h3 className="m-0 flex-1 text-[12.5px] font-medium text-ink-300">Files in the sandbox</h3>
        {refresh}
      </div>
      {failed && <p className="m-0 mb-1 text-[12.5px] text-danger-500">{failed}</p>}
      {files && files.length === 0 && <p className="m-0 text-[12.5px] text-ink-500">No files yet. They stay while this tab is open.</p>}
      {files && files.length > 0 && (
        <ul className="m-0 flex list-none flex-col gap-1 p-0">
          {files.map((f) => (
            <li key={f.path} className="flex min-w-0 items-center gap-1.5 px-1 text-[13px] text-ink-100">
              <span className="min-w-0 flex-1 truncate font-mono text-[12.5px]" title={f.path}>{f.path}</span>
              <span className="shrink-0 text-[12px] text-ink-500">{size(f.size)}</span>
              <button type="button" onClick={() => download(f.path)} aria-label={`Download ${f.path}`} className="shrink-0 rounded-md p-1 text-ink-500 hover:bg-elev/[0.05] hover:text-ink-300">
                <Download size={13} />
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
