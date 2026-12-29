// What a chat can do with the tools it has, in the words of a person who asks for it. For an answer that
// is written without them: told only that it has none, it said so of the whole chat.

// Each tool for itself, in this order: one that can only read a page does not search the web.
const WORDS: Readonly<Record<string, string>> = {
  web_search: 'search the web', web_fetch: 'read web pages', browser_control: 'work in a browser',
  file_read: 'read files in the folder', file_write: 'change files in the folder', file_edit: 'change files in the folder',
  grep: 'search the folder', glob: 'search the folder', code_search: 'search the folder',
  shell: 'run commands', run_code: 'run code', git: 'work with git', github: 'work with GitHub',
  generate_document: 'make documents', pdf_create: 'make documents',
  generate_image: 'make pictures', generate_video: 'make videos', generate_speech: 'make speech', transcribe_audio: 'write down what is said in a recording',
};

export function abilitiesOf(tools: ReadonlyArray<{ name: string }>): string[] {
  const names = new Set(tools.map((tool) => tool.name));
  const can = [...new Set(Object.keys(WORDS).filter((name) => names.has(name)).map((name) => WORDS[name]!))];
  const connected = [...new Set([...names].flatMap((name) => /^mcp__(.+?)__/.exec(name)?.[1]?.replace(/_/g, ' ') ?? []))];
  return connected.length ? [...can, `use what is connected (${connected.join(', ')})`] : can;
}

/** For the one call of a quick answer. `asked`: the person chose one, so what needs tools comes once that is off. */
export function quickAnswerRule(tools: ReadonlyArray<{ name: string }>, asked: boolean): string {
  const can = abilitiesOf(tools);
  return 'This one reply is made without tools: you cannot run code, browse, or create files for it — do not claim to.\n'
    + (can.length
      ? `That holds for this reply, not for the chat. Asked to, Cascade works with tools here, alone or as several agents at once: it can ${can.join('; ')}. `
        + 'Asked what you can do, or whether you can do one of these, answer for Cascade, that you can, and never say that you or this chat have no tools. What is not in this list is not switched on here: say so if asked about it. '
        + `Where the question itself needs one of them, say what you know, and that you will do it when asked to${asked ? ' with Fast answer off' : ''}.\n`
      : 'No tools are switched on in this chat: asked what you can do, say what you can do without them.\n');
}
