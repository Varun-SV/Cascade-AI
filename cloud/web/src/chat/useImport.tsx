import { useRef } from 'react';
import { importConversation, importMemories } from '../lib/api.js';
import { toast } from '../lib/toast.js';

/** Chats and memories from a file of Cascade's own: `pick` asks for it, `input` has to be on the page. */
export function useImport(onImported: () => void) {
  const file = useRef<HTMLInputElement>(null);

  async function read(e: React.ChangeEvent<HTMLInputElement>) {
    const f = e.target.files?.[0];
    e.target.value = '';
    if (!f) return;
    try {
      const data = JSON.parse(await f.text()) as { sessions?: unknown[]; memories?: unknown[] };
      let chats = 0;
      let mems = 0;
      for (const s of Array.isArray(data.sessions) ? data.sessions.slice(0, 100) : []) {
        const sess = s as { title?: string; messages?: Array<{ role?: string; content?: string }> };
        const messages = (sess.messages ?? [])
          .map((m) => ({ role: String(m.role ?? 'user'), content: String(m.content ?? '') }))
          .filter((m) => m.content.trim());
        if (messages.length) { await importConversation({ title: sess.title ?? null, skillId: null, messages }); chats++; }
      }
      if (Array.isArray(data.memories)) mems = (await importMemories(data.memories as Array<string | { content: string }>)).imported;
      toast(chats || mems ? `Imported ${chats} chat${chats === 1 ? '' : 's'}${mems ? `, ${mems} memor${mems === 1 ? 'y' : 'ies'}` : ''}.` : 'Nothing to import in that file.');
      if (chats) onImported();
    } catch {
      toast('That file could not be imported.');
    }
  }

  return {
    pick: () => file.current?.click(),
    input: <input ref={file} type="file" accept="application/json,.json" className="hidden" onChange={(e) => void read(e)} />,
  };
}
