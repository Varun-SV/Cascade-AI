import { useState } from 'react';
import Modal from './Modal.js';
import { createProject, deleteProject, updateProject, type Project } from '../lib/api.js';

/** Makes a project, or changes or deletes one. */
export default function ProjectDialog({ project, onSaved, onDeleted, onClose }: {
  /** Null for a new one. */
  project: Project | null;
  onSaved: (project: Project) => void;
  onDeleted: () => void;
  onClose: () => void;
}) {
  const [name, setName] = useState(project?.name ?? '');
  const [instructions, setInstructions] = useState(project?.instructions ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function act(work: () => Promise<void>) {
    setBusy(true);
    setError(null);
    try { await work(); } catch (e) { setError(e instanceof Error ? e.message : 'That did not work. Try again.'); setBusy(false); }
  }
  const save = () => act(async () => {
    const input = { name, instructions };
    onSaved((await (project ? updateProject(project.id, input) : createProject(input))).project);
  });
  const remove = () => {
    if (!project || !window.confirm(`Delete “${project.name}”? Its chats stay; they are only no longer grouped, and its instructions no longer apply.`)) return;
    void act(async () => { await deleteProject(project.id); onDeleted(); });
  };

  return (
    <Modal title={project ? 'Project settings' : 'New project'} onClose={onClose} maxWidth="max-w-lg">
      <form onSubmit={(e) => { e.preventDefault(); void save(); }} className="flex flex-col gap-3.5 px-5 pb-5 text-[14px] text-ink-300">
        <label className="flex flex-col gap-1.5">
          Name
          <input autoFocus value={name} maxLength={80} onChange={(e) => setName(e.target.value)} placeholder="Thesis, Goa trip, Client work…" className="cz-field" />
        </label>
        <label className="flex flex-col gap-1.5">
          Instructions for every chat in it (optional)
          <textarea
            value={instructions} maxLength={8000} rows={6} onChange={(e) => setInstructions(e.target.value)}
            placeholder="What Cascade should always know or do here: the background, the tone, the format."
            className="cz-field h-auto resize-y py-2.5"
          />
        </label>
        {error && <p role="alert" className="m-0 text-danger-500">{error}</p>}
        <div className="flex gap-2">
          <button type="submit" disabled={busy || !name.trim()} className="cz-btn">{project ? 'Save' : 'Create project'}</button>
          {project && <button type="button" disabled={busy} onClick={remove} className="cz-btn cz-btn-danger ml-auto">Delete project</button>}
        </div>
      </form>
    </Modal>
  );
}
