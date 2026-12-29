// What a person coming back to Cascade wants to know, of each of their chats.

import type { CloudConversation } from '../lib/types.js';

/** A chat with a run of this page going on in it, what that is at, and what it waits for, if it does. */
export interface GoingChat { id: string; status: string | null; asks: string | null }

export type News =
  /** Its run can't go on without them. */
  | { kind: 'asks'; chat: CloudConversation; what: string }
  | { kind: 'working'; chat: CloudConversation; what: string }
  /** A run ended while they were not looking. */
  | { kind: 'failed'; chat: CloudConversation; what: string }
  | { kind: 'answer'; chat: CloudConversation; what: string };

const FIRST = ['asks', 'working', 'failed', 'answer'] as const;

/** Of the chats that have some, what matters most first, and within that the newest. */
export function newsOf(chats: readonly CloudConversation[], going: readonly GoingChat[]): News[] {
  const news = chats.flatMap((chat): News[] => {
    const run = going.find((g) => g.id === chat.id);
    if (run?.asks) return [{ kind: 'asks', chat, what: run.asks }];
    if (run) return [{ kind: 'working', chat, what: run.status ?? 'Working…' }];
    if (chat.unseen && chat.failed) return [{ kind: 'failed', chat, what: 'The run stopped with a problem.' }];
    return chat.unseen ? [{ kind: 'answer', chat, what: beginningOf(chat.said ?? '') }] : [];
  });
  return news.sort((a, b) => FIRST.indexOf(a.kind) - FIRST.indexOf(b.kind) || b.chat.updatedAt - a.chat.updatedAt);
}

/** What the inbox holds: not what is still being worked on. */
export const forInbox = (news: readonly News[]): News[] => news.filter((n) => n.kind !== 'working');

/** The first words of an answer, without its title and its markup. */
export function beginningOf(markdown: string): string {
  const text = markdown
    .replace(/<(think|thinking)>[\s\S]*?(<\/\1>|$)/gi, '')
    .replace(/```[\s\S]*?(```|$)/g, ' ')
    .replace(/!\[[^\]\n]*\]\([^)\n]*\)?/g, '')
    .replace(/\[([^\]\n]+)\]\([^)\n]*\)?/g, '$1')
    .replace(/^[ \t]*\|.*$/gm, '')
    .replace(/^[ \t]*(-{3,}|\*{3,})[ \t]*$/gm, '');
  const lines = text.split('\n').map((l) => l.trim()).filter(Boolean);
  // A title says again what the chat is called.
  const body = lines.filter((l) => !/^#{1,6}\s/.test(l));
  const words = (body.length ? body : lines).join(' ')
    .replace(/(^|\s)(#{1,6}|>|[-*+]|\d{1,3}[.)])\s+/g, '$1')
    .replace(/(\*\*|__|~~|`)/g, '')
    .replace(/(^|[\s(])[*_]([^*_\n]+)[*_](?=$|[\s.,;:!?)])/g, '$1$2')
    .replace(/\s+/g, ' ').trim();
  if (words.length <= 140) return words;
  return `${words.slice(0, words.lastIndexOf(' ', 139) > 60 ? words.lastIndexOf(' ', 139) : 139).replace(/[,;:.\s]+$/, '')}…`;
}
