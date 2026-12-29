import { useEffect, useState } from 'react';
import { Download } from 'lucide-react';
import type { SandboxFile } from '@cascade/sandbox/sandbox.js';
import { PLACES, filesOf } from '../lib/places.js';

const size = (n: number): string => (n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);

/** The system asks where to save it. */
function save(name: string, bytes: Uint8Array): void {
  const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type: 'application/octet-stream' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name.split('/').pop() || 'file';
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

function Files({ place, from: sandbox }: ReturnType<typeof filesOf>[number]) {
  const [files, setFiles] = useState<SandboxFile[]>([]);
  const [problem, setProblem] = useState('');
  useEffect(() => {
    sandbox.files().then(setFiles, () => setProblem('The files could not be read.'));
    void sandbox.lost?.().then((lost) => { if (lost.length) setProblem(`Another chat needed the ${PLACES[place].label}, and this could not be kept: ${lost.join(', ')}.`); });
  }, [sandbox, place]);
  if (!files.length && !problem) return null;
  const { label } = PLACES[place];
  return (
    <section className="cx-result" aria-label={`Files in the ${label}`}>
      <header><strong>Files in the {label}</strong></header>
      {problem && <p role="alert" style={{ padding: '0 15px 8px', color: 'var(--danger)', fontSize: 12.5 }}>{problem}</p>}
      {files.map((f) => (
        <div key={f.path}>
          <span className="cx-name" title={f.path}>{f.path}</span>
          <small>{size(f.size)}</small>
          <button type="button" className="cx-icon" aria-label={`Save ${f.path}`} title="Save it to this computer" onClick={() => { sandbox.read(f.path).then((bytes) => save(f.path, bytes), () => setProblem(`${f.path} could not be read.`)); }}><Download size={14} /></button>
        </div>
      ))}
      <footer><span>They are there until you close Cascade. Save what you want to keep.</span></footer>
    </section>
  );
}

/** What the runs of a chat left in its sandboxes, to be saved. As it was when this came up: it is made anew after each answer. */
export function SandboxFiles({ chat }: { chat: string }) {
  const [all] = useState(() => filesOf(chat));
  return <>{all.map((one, i) => <Files key={i} {...one} />)}</>;
}
