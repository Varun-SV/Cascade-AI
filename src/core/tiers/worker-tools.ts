/**
 * The tools a worker is offered, fitted to its subtask.
 *
 * Every tool definition goes out with every model call a worker makes. On a
 * business-style build the definitions came to about 4,300 tokens a call
 * (22 tools), resent on each of a run's ~120 worker turns, and input was 97%
 * of the run's tokens. Most were tools the subtask could not use: making
 * images, documents, speech or video, searching the web, driving a browser,
 * talking to GitHub. A worker now gets the tools any subtask may need, plus
 * a group only when its subtask, its files or the user's request call for it.
 *
 * Only known optional built-ins are ever left out: a connector's (MCP) tool, a
 * tool made at runtime, or any name not listed here is always offered. And a
 * worker that calls a tool it was not offered gets it (T3Worker.executeTool),
 * so a group missed here costs one turn, never the subtask.
 */
import type { T2ToT3Assignment, ToolDefinition } from '../../types.js';

/** Optional built-in tool groups, and the words and file types that call for each. */
const GROUPS: ReadonlyArray<{ group: string; tools: readonly string[]; words: RegExp; files: RegExp }> = [
  {
    group: 'images',
    tools: ['annotate_image', 'find_image', 'generate_image', 'image_analyze', 'view_image'],
    words: /\b(images?|pictures?|photos?|photograph\w*|illustrat\w*|logos?|icons?|diagrams?|screenshots?|thumbnails?|banners?|posters?|figures?|visuals?|charts?|graphs?|artwork|drawings?|sketch\w*)\b/,
    files: /\.(png|jpe?g|gif|webp|svg|bmp|tiff?)$/,
  },
  {
    group: 'video',
    tools: ['generate_video'],
    words: /\b(videos?|clips?|animations?|animated|movies?|footage|mp4)\b/,
    files: /\.(mp4|mov|webm|avi|mkv)$/,
  },
  {
    group: 'documents',
    tools: ['generate_document', 'pdf_create'],
    words: /\b(pdfs?|docx?|word documents?|pptx|slides?|slide deck|presentations?|xlsx|spreadsheets?|excel|brochures?|letters?|resumes?|cv|ebooks?|novels?|manuscripts?|whitepapers?)\b/,
    files: /\.(pdf|docx?|pptx?|xlsx?|odt|ods|odp|epub)$/,
  },
  {
    group: 'audio',
    tools: ['generate_speech', 'transcribe_audio'],
    words: /\b(audio|speech|voice\w*|narrat\w*|podcasts?|mp3|wav|transcri\w*|spoken|read aloud|text to speech|tts)\b/,
    files: /\.(mp3|wav|m4a|ogg|flac)$/,
  },
  {
    group: 'web',
    tools: ['web_search', 'web_fetch', 'browser', 'browser_control', 'read_current_page'],
    words: /\b(search\w*|web|internet|online|websites?|web ?pages?|urls?|links?|https?|browse\w*|browser|look ?up|latest|news|current|today'?s|research\w*|sources?|cite|citations?|scrap\w*|crawl\w*|documentation|docs|pricing|compare|reviews?)\b/,
    files: /\.(html?)$/,
  },
  {
    group: 'github',
    tools: ['github'],
    words: /\b(github|pull requests?|prs?|issues?|repos?|repositor(y|ies)|releases?|workflows?)\b/,
    files: /^\.github\//,
  },
];

const OPTIONAL = new Map<string, string>(GROUPS.flatMap((g) => g.tools.map((t) => [t, g.group] as const)));

/** The text a subtask's needs are read from: its own fields and the user's request. */
function subtaskText(assignment: T2ToT3Assignment): string {
  return [
    assignment.subtaskTitle,
    assignment.description,
    assignment.expectedOutput,
    assignment.contextBrief,
    assignment.sectionTitle,
    ...(assignment.constraints ?? []),
    ...(assignment.acceptance ?? []),
    assignment.originalRequest,
    // The planner's unstated requirements, where the run has them.
    ...((assignment as { impliedRequirements?: string[] }).impliedRequirements ?? []),
  ].filter(Boolean).join('\n').toLowerCase();
}

/** The optional groups this subtask calls for. */
export function groupsFor(assignment: T2ToT3Assignment): Set<string> {
  const text = subtaskText(assignment);
  const files = (assignment.files ?? []).map((f) => f.toLowerCase());
  const wanted = new Set<string>();
  for (const g of GROUPS) {
    if (g.words.test(text) || files.some((f) => g.files.test(f))) wanted.add(g.group);
  }
  return wanted;
}

/**
 * The tools offered to a worker for this subtask: every tool except the
 * optional built-ins of groups the subtask does not call for.
 */
export function fitToolsToSubtask(tools: readonly ToolDefinition[], assignment: T2ToT3Assignment): ToolDefinition[] {
  const wanted = groupsFor(assignment);
  return tools.filter((t) => {
    const group = OPTIONAL.get(t.name);
    return group === undefined || wanted.has(group);
  });
}
