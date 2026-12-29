/**
 * What a worker is doing, in plain words. Workers report "Using tool: shell"; on screen
 * that read as jargon, and the same line showed twice. Each known tool says what it does
 * for the person ("Running commands", "Searching the web"); any other tool is named in
 * words, without its underscores.
 */
const TOOL_WORDS: Record<string, string> = {
  shell: 'Running commands',
  run_code: 'Running code',
  write_file: 'Writing a file',
  file_write: 'Writing a file',
  file_edit: 'Editing a file',
  read_file: 'Reading files',
  file_read: 'Reading files',
  file_list: 'Looking through the files',
  glob: 'Looking through the files',
  file_delete: 'Tidying up files',
  grep: 'Searching the files',
  code_search: 'Searching the code',
  web_search: 'Searching the web',
  use_skill: 'Reading one of your skills',
  web_fetch: 'Reading a web page',
  browser: 'Browsing the web',
  browser_control: 'Browsing the web',
  read_current_page: 'Reading the page',
  generate_image: 'Drawing a picture',
  generate_video: 'Making a video',
  generate_speech: 'Recording speech',
  generate_document: 'Building the document',
  pdf_create: 'Building the PDF',
  view_image: 'Checking a picture',
  image_analyze: 'Looking at the image',
  annotate_image: 'Marking up the image',
  find_image: 'Finding a picture',
  transcribe_audio: 'Transcribing the audio',
  git: 'Working with git',
  github: 'Working on GitHub',
  list_issues: 'Reading the issues',
  notion: 'Working in Notion',
  knowledge_graph_search: 'Checking what it already knows',
  ask_user: 'Waiting for your answer',
  peer_message: 'Checking with another worker',
  uploader: 'Uploading',
};

export function plainAction(action: string): string {
  const m = /^using tool:\s*(.+)$/i.exec(action.trim());
  if (!m) return action;
  const name = m[1]!.trim();
  const known = TOOL_WORDS[name];
  if (known) return known;
  // A withheld or unnamed tool ("[unknown tool — name withheld]").
  if (!/^[\w.-]+$/.test(name)) return 'Using a tool';
  // A connector's tool, such as "linear__create_issue": "Using linear create issue".
  return `Using ${name.replace(/^mcp_+/, '').replace(/[_.]+/g, ' ').trim()}`;
}
