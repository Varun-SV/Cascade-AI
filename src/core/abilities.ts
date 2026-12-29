// What a chat can do with the tools it has, in the words of a person who asks for it. For an answer that
// is written without them: told only that it has none, it said so of the whole chat.

// Each tool for itself, in this order: one that can only read a page does not search the web.
const WORDS: Readonly<Record<string, string>> = {
  web_search: 'search the web', web_fetch: 'read web pages', read_current_page: 'read the page you have open', browser_control: 'work in a browser', browser: 'work in a browser',
  file_read: 'read files in the folder', file_write: 'change files in the folder', file_edit: 'change files in the folder', file_delete: 'delete files in the folder',
  file_list: 'search the folder', grep: 'search the folder', glob: 'search the folder', code_search: 'search the folder',
  shell: 'run commands', run_code: 'run code', git: 'work with git', github: 'work with GitHub',
  generate_document: 'make documents', pdf_create: 'make documents',
  find_image: 'find pictures', view_image: 'look at pictures', image_analyze: 'look at pictures', annotate_image: 'mark things in pictures',
  generate_image: 'make pictures', generate_video: 'make videos', generate_speech: 'make speech', transcribe_audio: 'write down what is said in a recording',
  knowledge_graph_search: 'look up what is known about the project',
};
/** Between its workers, or for a question back: nothing that a person asks for. */
const INWARD = ['ask_user', 'peer_message'];

export function abilitiesOf(tools: ReadonlyArray<{ name: string }>): string[] {
  const names = new Set(tools.map((tool) => tool.name));
  const can = [...new Set(Object.keys(WORDS).filter((name) => names.has(name)).map((name) => WORDS[name]!))];
  const connected = [...new Set([...names].flatMap((name) => /^mcp__(.+?)__/.exec(name)?.[1]?.replace(/_/g, ' ') ?? []))];
  const added = [...names].filter((name) => !Object.hasOwn(WORDS, name) && !INWARD.includes(name) && !/^mcp__.+?__/.test(name));
  return [...can, ...(added.length ? [`use added tools (${added.join(', ')})`] : []), ...(connected.length ? [`use what is connected (${connected.join(', ')})`] : [])];
}

/**
 * For the one call of a quick answer. `asked`: the person chose one. Then what needs tools comes once that is
 * off, and not all of it is known: a host leaves connected services alone for such an answer.
 */
export function quickAnswerRule(tools: ReadonlyArray<{ name: string }>, asked: boolean): string {
  const can = abilitiesOf(tools);
  return 'This one reply is made without tools: you cannot run code, browse, or create files for it — do not claim to.\n'
    + 'That holds for this reply, not for the chat. '
    + (can.length ? `Asked to${asked ? ' with Fast answer off' : ''}, Cascade works with tools here, alone or as several agents at once: it can ${can.join('; ')}. A tool may ask for permission first, or need a key. ` : '')
    + `Asked what you can do, or whether you can do something, answer for Cascade${can.length ? ', with that' : ''}, and never say that you or this chat have no tools. `
    + (asked
      ? 'What else there is, connected services for one, can\'t be seen from this reply: say so if asked about it, and that Fast answer has to be off for it. '
      : 'What is not in this list may have to be switched on or connected first: say so if asked about it. ')
    + (can.length ? `Where the question itself needs one of them, say what you know, and that you will do it when asked to${asked ? ' with Fast answer off' : ''}.` : '')
    + '\n';
}
