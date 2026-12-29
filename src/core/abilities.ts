// What a chat can do with the tools it has, in the words of a person who asks for it. For an answer that
// is written without them: told only that it has none, it said so of the whole chat.

const WORDS: ReadonlyArray<[words: string, any: readonly string[]]> = [
  ['search the web and read pages on it', ['web_search', 'web_fetch']],
  ['work in a browser', ['browser_control', 'browser']],
  ['read and change files in the folder', ['file_write', 'file_edit']],
  ['read files in the folder', ['file_read', 'file_list', 'glob', 'grep', 'code_search']],
  ['run commands and code', ['shell', 'run_code']],
  ['make documents', ['generate_document', 'pdf_create']],
  ['make pictures', ['generate_image']],
  ['make videos', ['generate_video']],
  ['make speech', ['generate_speech']],
  ['write down what is said in a recording', ['transcribe_audio']],
  ['work with git', ['git', 'github']],
];

export function abilitiesOf(tools: ReadonlyArray<{ name: string }>): string[] {
  const names = new Set(tools.map((tool) => tool.name));
  const can = WORDS.filter(([, any]) => any.some((name) => names.has(name))).map(([words]) => words);
  // Who changes files reads them, too.
  const said = can.includes(WORDS[2]![0]) ? can.filter((words) => words !== WORDS[3]![0]) : can;
  const connected = [...new Set([...names].flatMap((name) => /^mcp__(.+?)__/.exec(name)?.[1]?.replace(/_/g, ' ') ?? []))];
  return connected.length ? [...said, `use what is connected (${connected.join(', ')})`] : said;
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
