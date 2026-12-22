// ─────────────────────────────────────────────
//  Cascade Cloud Server — Projects
// ─────────────────────────────────────────────
//
// A project groups chats that belong together, and may carry instructions that every run in
// them follows. A chat is in one project or in none.

import { randomUUID } from 'node:crypto';
import type { Database } from 'better-sqlite3';
import type { Express, Response } from 'express';
import type { CloudEnv } from './env.js';
import type { CloudStore } from './db.js';
import { sessionMiddleware, type AuthedRequest } from './auth/session.js';

export const MAX_PROJECTS_PER_USER = 100;
export const MAX_PROJECT_NAME = 80;
export const MAX_PROJECT_INSTRUCTIONS = 8_000;

export interface Project {
  id: string;
  name: string;
  instructions: string;
  createdAt: number;
  chats: number;
}

export class ProjectStore {
  constructor(private readonly db: Database) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS projects (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        instructions TEXT NOT NULL DEFAULT '',
        created_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_projects_user ON projects(user_id);
    `);
    const columns = db.prepare('PRAGMA table_info(conversations)').all() as Array<{ name: string }>;
    if (!columns.some((c) => c.name === 'project_id')) {
      // A deleted project lets go of its chats; it does not take them with it.
      db.exec('ALTER TABLE conversations ADD COLUMN project_id TEXT REFERENCES projects(id) ON DELETE SET NULL');
    }
    db.exec('CREATE INDEX IF NOT EXISTS idx_conversations_project ON conversations(project_id)');
  }

  list(userId: string): Project[] {
    return this.db.prepare(`${SELECT} WHERE p.user_id = ? ORDER BY fold_case(p.name), p.created_at`).all(userId) as Project[];
  }

  get(id: string, userId: string): Project | null {
    return (this.db.prepare(`${SELECT} WHERE p.id = ? AND p.user_id = ?`).get(id, userId) as Project | undefined) ?? null;
  }

  /** Null when the user has as many as they may. */
  create(userId: string, input: { name: string; instructions: string }): Project | null {
    const id = randomUUID();
    const made = this.db.prepare(
      `INSERT INTO projects (id, user_id, name, instructions, created_at)
       SELECT ?, ?, ?, ?, ? WHERE (SELECT COUNT(*) FROM projects WHERE user_id = ?) < ?`,
    ).run(id, userId, input.name, input.instructions, Date.now(), userId, MAX_PROJECTS_PER_USER);
    return made.changes ? this.get(id, userId) : null;
  }

  update(id: string, userId: string, input: { name: string; instructions: string }): Project | null {
    this.db.prepare('UPDATE projects SET name = ?, instructions = ? WHERE id = ? AND user_id = ?').run(input.name, input.instructions, id, userId);
    return this.get(id, userId);
  }

  delete(id: string, userId: string): boolean {
    return this.db.prepare('DELETE FROM projects WHERE id = ? AND user_id = ?').run(id, userId).changes > 0;
  }

  /** Puts a chat in a project, or in none. False when either is not this user's. */
  assign(conversationId: string, userId: string, projectId: string | null): boolean {
    if (projectId !== null && !this.get(projectId, userId)) return false;
    return this.db.prepare('UPDATE conversations SET project_id = ? WHERE id = ? AND user_id = ?').run(projectId, conversationId, userId).changes > 0;
  }
}

const SELECT = `SELECT p.id, p.name, p.instructions, p.created_at AS createdAt,
  (SELECT COUNT(*) FROM conversations c WHERE c.project_id = p.id) AS chats FROM projects p`;

/** What a run in one of the project's chats is told. */
export function projectGuidance(project: Pick<Project, 'name' | 'instructions'> | null): string | undefined {
  if (!project?.instructions.trim()) return undefined;
  return `The user keeps this chat in a project called "${project.name}", with these instructions for every chat in it:\n${project.instructions.trim()}`;
}

function parseProject(body: unknown): { name: string; instructions: string } | { error: string } {
  const { name, instructions } = (body ?? {}) as { name?: unknown; instructions?: unknown };
  const trimmed = typeof name === 'string' ? name.trim() : '';
  if (!trimmed || trimmed.length > MAX_PROJECT_NAME) return { error: `Give the project a name of 1 to ${MAX_PROJECT_NAME} characters.` };
  if (instructions !== undefined && typeof instructions !== 'string') return { error: 'The instructions must be text.' };
  if ((instructions ?? '').length > MAX_PROJECT_INSTRUCTIONS) return { error: `Instructions can be up to ${MAX_PROJECT_INSTRUCTIONS.toLocaleString('en')} characters.` };
  return { name: trimmed, instructions: instructions ?? '' };
}

export function registerProjectRoutes(app: Express, env: CloudEnv, store: CloudStore): void {
  const auth = sessionMiddleware(env.SESSION_SECRET);
  const gone = (res: Response) => { res.status(404).json({ error: 'That project is not there any more.' }); };

  app.get('/api/projects', auth, (req: AuthedRequest, res: Response) => {
    res.json({ projects: store.projects.list(req.session!.userId) });
  });

  app.post('/api/projects', auth, (req: AuthedRequest, res: Response) => {
    const input = parseProject(req.body);
    if ('error' in input) { res.status(400).json(input); return; }
    const project = store.projects.create(req.session!.userId, input);
    if (!project) { res.status(409).json({ error: `You have ${MAX_PROJECTS_PER_USER} projects already. Delete one you no longer use first.` }); return; }
    res.status(201).json({ project });
  });

  app.put('/api/projects/:id', auth, (req: AuthedRequest, res: Response) => {
    const input = parseProject(req.body);
    if ('error' in input) { res.status(400).json(input); return; }
    const project = store.projects.update(String(req.params['id']), req.session!.userId, input);
    if (!project) { gone(res); return; }
    res.json({ project });
  });

  app.delete('/api/projects/:id', auth, (req: AuthedRequest, res: Response) => {
    if (!store.projects.delete(String(req.params['id']), req.session!.userId)) { gone(res); return; }
    res.json({ ok: true });
  });

  app.get('/api/projects/:id/conversations', auth, (req: AuthedRequest, res: Response) => {
    const userId = req.session!.userId;
    const project = store.projects.get(String(req.params['id']), userId);
    if (!project) { gone(res); return; }
    res.json({ conversations: store.listConversations(userId, 500, project.id) });
  });

  app.put('/api/conversations/:id/project', auth, (req: AuthedRequest, res: Response) => {
    const projectId = (req.body as { projectId?: unknown } | undefined)?.projectId;
    if (projectId !== null && typeof projectId !== 'string') { res.status(400).json({ error: 'projectId must be a project, or null for none.' }); return; }
    if (!store.projects.assign(String(req.params['id']), req.session!.userId, projectId)) { res.status(404).json({ error: 'Not found' }); return; }
    res.json({ ok: true });
  });
}
