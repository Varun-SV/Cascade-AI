// ─────────────────────────────────────────────
//  Cascade AI — T3 Worker
// ─────────────────────────────────────────────

import { CUT_NOTE } from '../../workspace/protocol.js';
import { splitChangedNote } from '../../workspace/remote.js';
import { callReadsOnly, formatChangedFiles, formatRunFacts } from '../knowledge/run-memory.js';
import { LinesSeen, SECOND_LOOK_SECTION_ID, asCommand, canBeTried, concernsTheWork, evidenceOf, isProgram, matters, mayHaveChangedIt, isLeftBehind, isToRead, noteSeen, plainReport, ranNoTests, removedBy, showsThatTestsRan, textsRead, theWork, tryItOnceMore, wasOnlyScratch, whoWroteData } from './second-look.js';
import { lookWhereKept, oneNameOf, stateOf } from '../../tools/utils/before.js';
import { resolveInWorkspace } from '../../tools/utils/workspace-path.js';
import { assessRisk, singleDelete } from '../permissions/risk.js';
import { isSetting } from '../knowledge/project-settings.js';
import { acceptanceDirFor } from './acceptance-checks.js';
import { keepItems } from './kept-items.js';
import fs from 'node:fs/promises';
import { existsSync, lstatSync, statSync } from 'node:fs';
import path from 'node:path';
import type {
  ConversationMessage,
  GenerateOptions,
  ImageAttachment,
  ModelInfo,
  PermissionRequest,
  ProviderType,
  ReadDestination,
  T2ToT3Assignment,
  T3Result,
  ChangeNote,
  Handover,
  TaskType,
  ToolCall,
  ToolDefinition,
  ToolExecuteOptions,
} from '../../types.js';
import type { CascadeRouter } from '../router/index.js';
import type { ToolRegistry } from '../../tools/registry.js';
import { BaseTier } from './base.js';
import { ContextManager } from '../context/manager.js';
import { AuditLogger } from '../../audit/log.js';
import { MemoryStore } from '../../memory/store.js';
import type { PeerBus } from '../peer/bus.js';
import type { PermissionEscalator } from '../permissions/escalator.js';
import type { ToolCreator, GeneratedToolSpec } from '../../tools/tool-creator.js';
import type { WorldStateDB } from '../knowledge/world-state.js';
import {
  parseTextToolCalls,
  strayTextToolCalls,
  isToolTemplateError,
  toToolCall,
  buildTextToolSystemPrompt,
  buildTextToolReminder,
} from '../../tools/text-tool-parser.js';
import { truncateForContext } from '../../utils/truncate.js';
import { leavesBase, realPathOf } from '../../utils/real-path.js';
import { classifyProviderError } from '../router/provider-errors.js';
import {
  evaluateAcceptance, failures, undecided, type AcceptanceResult,
} from '../verification/acceptance.js';
import { handoverBlock } from './handover.js';
import { ACTING_INTEGRITY_RULE, appendToolRecord, describeHandedWork, describeToolRecord, recordToolCall, type HandedWork, type ToolRecordEntry } from './integrity.js';
import { originalRequestBlock } from './original-request.js';
import { offerToWorker, skillBlock, skillForCheck, SKILLS_AT_ONCE, useSkillTool } from '../skills/choice.js';
import { changeMessage, changesBlock, changesForCheck } from '../steering/changes.js';
import { WHOLE_RUN, type Steerable, type WorkPart } from '../steering/steering.js';
import { fitToolsToSubtask } from './worker-tools.js';
import { RedactionLayer } from '../audit/redaction.js';
import { BROWSER_TOOL, BROWSER_WORKER_RULE, foldOldPageViews, withScreenshot } from './browser-planning.js';
import { IMAGE_TOKENS_EACH } from '../router/index.js';
import { mayTakeScreenshots } from '../router/screenshots.js';
import { statePath, STATE } from '../../config/project-state.js';
import { onTrustedPath, ownTsc } from '../../utils/trusted-exec.js';
import { parseModelJson } from '../../utils/json-extract.js';
import { betterOf } from './recovery.js';
import { isInternalTaskLabel } from './escalation-policy.js';
import { dropNullOptionals } from '../../providers/strict-schema.js';
import { noteRunCommand } from '../checkpoints-authorship.js';
import { MAX_VIEWS_PER_STEP, mentionsAttachedImage, withViews } from '../attached-images.js';

/** How a check says that a file is not there at all. */
const NOT_CREATED = 'Required artifact was not created';

/**
 * Thrown by executeTool() when the underlying tool error indicates a condition
 * this worker must not keep paying to rediscover — a systemic provider failure
 * (rate limit, auth, quota, dead model), or ANY failure of a provider-backed
 * media generation tool, whose every attempt is separately billed. The agent
 * loop stops immediately and the worker escalates with the real reason intact.
 */
export class CriticalToolError extends Error {
  constructor(message: string, public readonly toolName: string) {
    super(message);
    this.name = 'CriticalToolError';
  }
}

/**
 * Thrown by runAgentLoop() when the worker is stuck producing an artifact
 * that verifyArtifacts() rejects on consecutive iterations. Carries any
 * partial output the worker had built so the caller can surface it
 * instead of just the bare error string.
 */
/** From this many writes of one file in a subtask, its result says to stop rewriting. */
const REWRITE_NOTE_AT = 3;
/** After this many, a further write of it is not run. */
const REWRITE_STOP_AT = 5;

export class WorkerStallError extends Error {
  constructor(message: string, public readonly partialOutput: string) {
    super(message);
    this.name = 'WorkerStallError';
  }
}

// The worker's system prompt is assembled per-run from the tools that are
// ACTUALLY registered, not a fixed list. When Cascade is embedded with a
// restricted tool set (e.g. the hosted `cloud/server`, which enables only
// web_search/web_fetch), instructing the model to "use run_code" or "create a
// file in the workspace" just makes it call tools that don't exist and burn
// turns on tool-not-found errors. With the full desktop tool set every line
// below renders, so the prompt is byte-identical to the previous static one.
// Every tool the built-in registry can register (registry.ts registerDefaults).
// Used only to decide whether ANY tool is present — a fully restricted run
// (e.g. hosted pure-chat with enabledTools: []) then drops the generic
// "use tools" guidance entirely, so the model is never told to reach for a
// capability it doesn't have.
const KNOWN_TOOLS = [
  'shell', 'file_read', 'file_write', 'file_edit', 'file_delete', 'file_list',
  'git', 'github', 'image_analyze', 'pdf_create', 'run_code', 'peer_message',
  'web_search', 'glob', 'grep', 'web_fetch',
  // Every media tool buildMediaTools can register, not just the image one.
  // Omitting three of the four meant a run whose ONLY tools were media ones
  // (a video-generation subtask on an account with no file/web tools) counted
  // as "no tools registered" and dropped all tool guidance — the worker was
  // then told nothing about using tools at all, and wrote the video as prose.
  'generate_image', 'generate_video', 'generate_speech', 'transcribe_audio',
  'generate_document', 'find_image', 'annotate_image',
  // The same miss again. In browser mode the Web chip is off, so the browser
  // is often a run's ONLY tool, and a run with just that "had no tools": the
  // worker was told nothing about using one.
  BROWSER_TOOL,
];

/**
 * Tools whose implementation genuinely calls an LLM/media provider's HTTP
 * API (via multimodal/generate.ts's postJson, which attaches the real
 * status code) — the only tools whose thrown errors classifyProviderError
 * should ever be run against. See its call site in executeTool().
 */
const PROVIDER_BACKED_TOOLS = new Set([
  'generate_image', 'generate_speech', 'generate_video', 'transcribe_audio',
]);

export function buildWorkerRules(has: (toolName: string) => boolean): string {
  const canWriteFiles = has('file_write') || has('file_edit') || has('run_code');
  const hasAnyTool = KNOWN_TOOLS.some(has);
  const rules: Array<string | false> = [
    '- Execute the subtask completely — do not stop partway through.',
    hasAnyTool && '- Use tools when needed. Ask for approval only when the tool registry requires it.',
    canWriteFiles &&
      '- If the task asks for a file or artifact, you must actually create it in the workspace, verify that it exists, and inspect it before claiming success.',
    has('web_search') &&
      '- Use the "web_search" tool to find current information, documentation, news, or general web data.',
    has(BROWSER_TOOL) && BROWSER_WORKER_RULE,
    has('pdf_create') && '- Use the "pdf_create" tool for PDF requests.',
    // A .docx/.pptx/.xlsx is a ZIP of OOXML parts, not text with a suffix.
    // file_write does exactly what it promises — writes the model's characters
    // verbatim — so without this rule the worker "wrote" a Word document that
    // Word correctly reported as corrupted. Stated as an explicit prohibition
    // on the tool it would otherwise reach for, because "use generate_document"
    // alone competes with a file_write habit the model already has.
    has('generate_document') &&
      '- For a Word (.docx), PowerPoint (.pptx) or Excel (.xlsx) deliverable you MUST call the "generate_document" tool and NEVER "file_write" or "run_code" — those formats are ZIP archives of XML, so text written straight to the path opens as a corrupted file. Pass the target path plus the source: Markdown for .docx, Markdown slides separated by --- rules for .pptx (each slide starts with a heading), CSV for .xlsx.',
    // The alternative to this rule is not "a worse chart" — it is a paragraph
    // describing a chart that does not exist, which is what real decks came
    // back with. A `chart:` block is checkable, carries the exact numbers, and
    // becomes a genuine editable PowerPoint chart object.
    has('generate_document') &&
      '- For any data-driven visualization (a chart, graph, trend, breakdown or comparison of numbers), emit a fenced ```chart:bar block — also chart:line, chart:pie, chart:doughnut, chart:area, chart:scatter — whose body is an optional "title: ..." line followed by CSV: a header row of "<category label>,<series name>,<series name>", then one row per category. In a PowerPoint deliverable that becomes a REAL, editable chart carrying your exact numbers; in Word and Excel the same block keeps every value as a table or worksheet. Never write prose describing a chart in place of emitting one.',
    // Without this the model "writes the image" as prose — a bracketed
    // description sitting in the deck where the picture should be — even with a
    // working image model registered. Naming the reference syntax matters as
    // much as naming the tool: a generated image nobody embeds is still a
    // missing image. It also has to say the reference must stand ALONE on its
    // line, because only a standalone reference is parsed as a picture (see
    // core/documents/blocks.ts matchImageLine) — one embedded mid-sentence
    // silently degrades to caption text.
    //
    // Scoped to PowerPoint/Word specifically: those are the only renderers that
    // actually embed a Markdown image reference. PDF and plain-text/Markdown
    // deliverables flatten a reference straight to caption text — telling the
    // model to call generate_image for THOSE just pays for an image nobody
    // ever sees.
    // Real pictures first: they show the actual thing, they are credited, and
    // they cost nothing, where a generated image is the most expensive call a
    // run makes and shows an invention. The rule below still demands a
    // picture where the deliverable needs one; this says which kind.
    has('find_image') &&
      '- Pictures of real things — a product, a place, a building, a person in public life, a website\'s page — come from the real thing, not from an image model: call "find_image" (free) for a product or place, or "browser_control" with action "capture" for a page the run is looking at, then "annotate_image" to circle, box, point at, highlight, number or blur parts of it. Put each picture on its own line exactly as the tool gives the Markdown line, and keep the italic caption line it gives under it: it says where the picture is from. Use "generate_image" only for an illustration of something that does not exist, or when the user asks for a generated or AI image.',
    has('generate_image') &&
      // Supersedes the earlier wording of this same rule: it now names the
      // standalone-line parser constraint, says to generate BEFORE writing the
      // document, and points data-driven visuals at a ```chart: block rather
      // than a Markdown table, which is only the right advice now that chart
      // blocks render as real chart objects.
      `- When a slide deck (PowerPoint) or Word document deliverable calls for a decorative image, photo or illustration, you MUST ${has('find_image') ? 'produce one with a tool — "find_image" (or a browser capture) for a real thing, "generate_image" for an illustration —' : 'call the "generate_image" tool —'} once per image the deliverable needs, BEFORE you write the document — and then put each result on a line of its OWN using Markdown image syntax: ![description](location), where "location" is exactly the string the tool reported back. A reference inside a sentence stays prose and no picture appears. NEVER write a text placeholder or a bracketed description such as [image: a cat] in its place, and never state that an image is included when you did not generate one. Do NOT use "generate_image" for a chart, graph or diagram that must show exact data (numbers, axes, labels) — an image model cannot guarantee those values are correct; emit a \`\`\`chart: block instead. For any OTHER deliverable format (PDF, plain text, code, etc.) do NOT call "generate_image" — those cannot embed the result, so describe the visual in words instead.`,
    // The other half of image reliability, and the half no amount of
    // instruction-tightening could fix: generate_image only exists when an
    // OpenAI or Gemini key is configured (multimodal/registry.ts CAPABILITIES).
    // With neither, the model was never given a choice — and a model that
    // doesn't know that writes "[illustration of a cat]" and moves on. Said out
    // loud, up front, so the fallback is a real chart or honest prose.
    !has('generate_image') && !has('find_image') && (has('generate_document') || canWriteFiles) &&
      '- No image-generation model is available on this run, so there is NO tool that can draw a picture. Do not emit a Markdown image reference, a bracketed placeholder such as [image: a cat], or any claim that an illustration is included. If the request needs a data visualization use a ```chart: block, which needs no image model; otherwise describe the visual in words and say plainly that no image could be generated.',
    // The video counterpart of the image rule above, and the fix for the
    // reported "it writes scripts forever and never makes the video" run. The
    // failure mode is identical — the model narrates the deliverable instead of
    // producing it — but the stakes are not: a video subtask that ends in prose
    // has burned the whole pre-production plan for nothing. Unlike the image
    // rule this is NOT scoped to a document format, because the clip itself is
    // the deliverable rather than an illustration inside one, and the reference
    // syntax is a plain link: Markdown image syntax does not embed a video.
    has('generate_video') &&
      '- When the subtask deliverable is a video, you MUST call the "generate_video" tool — that call IS the deliverable, and the subtask is not done until it has returned. NEVER deliver the video as prose, a script, a storyboard, or a bracketed placeholder such as [video: a cat skating], and NEVER claim a video exists unless the tool reported a location for it. Call it exactly ONCE: it is billed per second of output and renders for minutes, so a second call charges the user again. Then report the location string the tool returned VERBATIM as your result, referencing it as [description](location) if it goes inside a document. If the tool reports a failure or a timeout, report that failure verbatim and stop — do NOT call it again, and do NOT substitute a written description of a video that was never made.',
    has('run_code') &&
      `- Use the "run_code" tool for data processing, archives, and file formats not covered by a dedicated tool. ${
        has('generate_document') ? 'Do NOT use it to build a .docx, .pptx or .xlsx — "generate_document" already produces those correctly. ' : ''
      }${has('pdf_create') ? 'Do NOT use it to build a PDF — "pdf_create" does that. ' : ''}It removes its own script afterwards.`,
    // "Always cleanup after code execution" stood here, and workers read it as
    // "delete files": each removed what a peer had just written, the peer wrote
    // it again, and every delete asked the person — runs failed on the churn.
    canWriteFiles &&
      '- Do not delete files to tidy up. Never delete or overwrite a file another worker wrote in this run: if it is wrong, tell them with "peer_message". Remove only a scratch file you made yourself in this subtask, and only if it would otherwise be mistaken for a deliverable.',
    '- If you are not making meaningful progress, stop and escalate rather than looping or padding the response.',
    // Every capability, not only the ones with a rule of their own — see
    // integrity.ts for the run that had none.
    ACTING_INTEGRITY_RULE,
    has('peer_message') &&
      '- Use the "peer_message" tool to communicate with other T3 workers if your tasks have dependencies or shared state. You can send updates or wait for signals.',
    hasAnyTool &&
      '- Only use tools directly relevant to THIS subtask. Do not reach for an unrelated connected-service action (e.g. creating, deleting, or modifying a repository, issue, or PR; sending a message) unless the subtask explicitly calls for it.',
    '- Return structured output that directly addresses the expected output specification.',
  ];
  return `You are a T3 Worker agent in the Cascade AI system. Your job is to execute a specific subtask completely and accurately.

Rules:
${rules.filter((r): r is string => r !== false).join('\n')}`;
}

/**
 * File-writing tools — a worker can only produce a file artifact if it has one.
 *
 * `pdf_create` is here because producing a file is its entire purpose: it takes
 * a target path and opens a write stream on it. Leaving it out gave a run whose
 * only writer was `pdf_create` two contradictory answers to the same question —
 * the planner was told to leave `files: []` while the acceptance rung was
 * willing to stat `report.pdf` — which is the drift this whole set exists to
 * prevent.
 */
/** A remote file_read's answer for a file that isn't there. */
const MISSING: unique symbol = Symbol('missing');
const ARTIFACT_TOOLS = new Set(['file_write', 'file_edit', 'shell', 'generate_document', 'pdf_create']);

/**
 * Every tool through which a file can end up on disk.
 *
 * Deliberately WIDER than ARTIFACT_TOOLS, and the two are not interchangeable
 * because the rungs ask different questions. ARTIFACT_TOOLS answers "should a
 * file be DEMANDED of this worker?" — only a tool whose purpose is producing
 * the deliverable counts, or every run with a code interpreter starts owing an
 * artifact nobody asked for. This set answers "could a file plausibly be there
 * to look at?", and `run_code` writes files as readily as `file_write` does.
 *
 * Keep them separate. Collapsing them in either direction is a regression:
 * narrowing this one makes the acceptance rung stat a filesystem a run_code
 * worker legitimately wrote to, and widening ARTIFACT_TOOLS makes every
 * run_code subtask require an artifact.
 */
const FILE_WRITING_TOOLS = new Set([...ARTIFACT_TOOLS, 'run_code']);

/**
 * Whether anything in this run could have put a file on disk.
 *
 * Exported because two rungs of the verification ladder need the same answer
 * and previously only one of them asked. `shouldRequireArtifact()` has gated
 * on tool presence since #151; `checkAcceptance()` was added afterwards and
 * stat'd the filesystem unconditionally, so a hosted run — `web_search` and
 * `web_fetch`, nothing else — failed its own planner's "report.md exists"
 * criterion, corrected, failed again, and ESCALATED with a finished answer
 * attached. Same bug, sibling code path.
 */
export function canProduceFiles(toolNames: readonly string[]): boolean {
  return toolNames.some((n) => FILE_WRITING_TOOLS.has(n));
}

/**
 * The same capability for callers holding a `has()` predicate rather than a list.
 *
 * `buildT1SystemPrompt` spelled this out as its own disjunction — `file_write ||
 * file_edit || run_code || pdf_create` — which is how the T1 prompt and the
 * acceptance rung came to disagree about `pdf_create`, and how the prompt also
 * quietly missed `shell` and `generate_document`. One set, asked two ways.
 */
export function hasFileWritingTool(has: (toolName: string) => boolean): boolean {
  for (const name of FILE_WRITING_TOOLS) if (has(name)) return true;
  return false;
}

/**
 * Tools that hand back a finished deliverable without the worker touching disk.
 *
 * These register OUTSIDE `enabledTools` (see cascade.ts registerMediaTools), so
 * a hosted run with no file tools at all can still have them — and for such a
 * run `canProduceFiles()` is correctly false while "text is the only possible
 * output" is flatly untrue. `transcribe_audio` is deliberately absent: it
 * consumes a file and returns text, so the written answer really is its
 * deliverable.
 */
const NON_DISK_DELIVERABLE_TOOLS = new Set(['generate_image', 'generate_speech', 'generate_video']);

/**
 * Whether this run can finish a deliverable that is neither a file on disk nor
 * prose in the answer. Planning treats it as a third possibility; the
 * verification ladder does not need it, because nothing here writes a path for
 * `checkAcceptance()` to stat.
 */
export function canProduceNonDiskDeliverables(toolNames: readonly string[]): boolean {
  return toolNames.some((n) => NON_DISK_DELIVERABLE_TOOLS.has(n));
}

/**
 * Filenames worth treating as a promised artifact. Office extensions are here
 * because there is now a tool that can genuinely produce them — before
 * generate_document, a subtask naming `deck.pptx` could only ever have been
 * satisfied by writing text into a file Office refuses to open.
 */
// Starts where the path starts, not at the first word character: \b could not
// begin a match at a dot, so ".cascade/acceptance/test.py" was read as
// "cascade/acceptance/test.py" and a worker created that copy (a dot-folder
// path, like .github/... or .eslintrc.json, always lost its dot).
const ARTIFACT_FILE_RE =
  /(?<![\w./-])[\w./-]+\.(pdf|md|html|txt|json|csv|py|js|ts|tsx|jsx|docx?|pptx?|xlsx?|png|jpg|jpeg|svg|gif)\b/i;

/**
 * Products whose names read as file names ("Node.js", "Vue.js"). In prose they
 * are never a file to create: a task asking for the latest Node.js release
 * made the check demand a file named "Node.js", and the worker rewrote its
 * note four times chasing it, then failed the run.
 */
const PRODUCT_JS_NAMES = new Set([
  'node', 'vue', 'next', 'nuxt', 'three', 'd3', 'chart', 'express', 'react', 'angular', 'ember',
  'backbone', 'socket', 'solid', 'svelte', 'alpine', 'p5', 'moment', 'lodash', 'nest', 'koa',
  'fastify', 'electron', 'pixi', 'babylon', 'leaflet', 'paper', 'fabric', 'konva', 'matter',
  'tone', 'video', 'hls', 'pdf', 'marked', 'handlebars', 'mustache', 'gatsby', 'preact', 'mithril',
]);

/** Whether a prose match is a product's name, not a file: "Node.js", not "src/node.js" or "App.js". */
export function isProductName(match: string): boolean {
  const m = /^([A-Za-z0-9]+)\.js$/.exec(match.trim());
  return !!m && PRODUCT_JS_NAMES.has(m[1]!.toLowerCase()) && (/^[A-Z]/.test(match.trim()) || /^d3\./i.test(match.trim()));
}

/**
 * Whether a worker should be *required* to produce a verified file artifact.
 *
 * The task text may describe a file deliverable, but requiring one is only sane
 * when the worker actually has a tool that can create it. A hosted chat run, for
 * example, enables only web_search/web_fetch — with no file-writing tool the
 * worker can never satisfy the check, so it used to loop and then throw
 * WorkerStallError ("stalled waiting for artifact creation…"), surfacing as an
 * `(incomplete: …)` answer. With no such tool the worker's generated text IS the
 * deliverable, so we don't demand a file it has no way to write.
 */
export function shouldRequireArtifact(
  assignment: { files?: string[]; description?: string; expectedOutput?: string; producesFiles?: boolean; askedFor?: string } | undefined,
  toolNames: string[],
): boolean {
  if (!toolNames.some((n) => ARTIFACT_TOOLS.has(n))) return false;
  // Said outright: a subtask that only runs or checks something makes no file,
  // whatever paths its instructions name (acceptance-checks.ts).
  if (assignment?.producesFiles === false) return false;
  // An explicit spec slice is authoritative — no regex guessing needed.
  if (assignment?.files?.length) return true;
  // The person's own words where the host kept them apart: a sandbox's guidance around them
  // named an example file (`stories.pdf`), and a request for photos of a phone was made to
  // deliver one, with an agents.md beside it.
  const haystack = assignment?.askedFor ?? `${assignment?.description ?? ''}\n${assignment?.expectedOutput ?? ''}`;
  // A product's name ("What's new in Node.js?") asks for no file.
  const named = (haystack.match(new RegExp(ARTIFACT_FILE_RE.source, 'gi')) ?? []).filter((m) => !isProductName(m));
  return named.length > 0
    || /save (?:a|the)? file|create (?:a|the)? file|write (?:a|the)? file/i.test(haystack);
}

/** Words that mean "this deliverable is supposed to SHOW something". */
const VISUAL_REQUEST_RE =
  /\b(image|images|picture|pictures|photo|photos|illustration|illustrations|visual|visuals|visualisation|visualization|visualizations|chart|charts|graph|graphs|plot|plots|diagram|diagrams|infographic)\b/i;

/** Evidence the output really CONTAINS a visual, not a sentence about one. */
const IMAGE_REF_RE = /!\[[^\]]*\]\([^)]+\)/;
/** Tools that produce a picture or a chart: calling one satisfies a request for a visual. */
const VISUAL_TOOLS = new Set(['generate_image', 'generate_document', 'find_image', 'annotate_image', 'browser_control:capture']);

/** A call's name for the visual check: a browser screenshot for the report counts as a picture. */
export function visualCallName(call: { name: string; input?: Record<string, unknown> }): string {
  return call.name === 'browser_control' && call.input?.['action'] === 'capture' ? 'browser_control:capture' : call.name;
}

/** What the person is told when a requested picture is missing: the instructions above are for the worker. */
export const MISSING_VISUAL_NOTE = 'the answer has no picture: none could be found or made for it';
const CHART_BLOCK_RE = /^\s*```+\s*chart\s*:/im;

/**
 * "You asked for a picture — is there one?"
 *
 * The `generate_image` rule was already an emphatic MUST and real decks still
 * came back with zero images and zero charts, just prose describing what a
 * chart would have shown. An instruction the model can silently decline is not
 * a guarantee; this is the checkable version of the same requirement, in the
 * spirit of verifyArtifacts ("did the file the subtask promised actually get
 * written?").
 *
 * Deliberately narrow, because a false positive costs a correction round on a
 * perfectly good answer:
 *   • only when the subtask ITSELF asks for a visual;
 *   • only when a tool that could satisfy it is registered — with neither
 *     generate_image nor generate_document there is nothing to demand;
 *   • satisfied by ANY of: an embedded image reference, a `chart:` block, or a
 *     generate_image / generate_document call (the binary path writes the
 *     picture into a file, so it will never appear in the worker's text).
 *
 * Returns the issue to correct, or null when the deliverable is fine.
 */
export function missingVisualEvidence(
  assignment: { description?: string; expectedOutput?: string; originalRequest?: string; askedFor?: string; images?: unknown[] } | undefined,
  output: string,
  calledTools: string[],
  toolNames: string[],
): string | null {
  // The person gave a picture: "find the animal in this picture" is about
  // that one, not a request for a new one. Asking for a visual there cost a
  // correction round on a good answer.
  if (assignment?.images?.length || mentionsAttachedImage(`${assignment?.description ?? ''}\n${assignment?.originalRequest ?? ''}`)) return null;
  const canCapture = toolNames.includes('browser_control');
  const canVisualize = canCapture || toolNames.includes('generate_image') || toolNames.includes('generate_document') || toolNames.includes('find_image');
  if (!canVisualize) return null;
  // The person's own words where the host kept them apart: its guidance around them may
  // mention pictures (a sandbox's "view_image shows a picture"), which asked for none.
  const haystack = assignment?.askedFor ?? `${assignment?.description ?? ''}\n${assignment?.expectedOutput ?? ''}`;
  if (!VISUAL_REQUEST_RE.test(haystack)) return null;
  if (calledTools.some((t) => VISUAL_TOOLS.has(t))) return null;
  if (IMAGE_REF_RE.test(output) || CHART_BLOCK_RE.test(output)) return null;

  // Real pictures first: they are free and true. A generated one is for
  // what does not exist yet, and it costs money.
  const options: string[] = [];
  if (toolNames.includes('find_image')) {
    options.push('for a real thing (a product, a place, a person), call "find_image" and put the Markdown line it gives on its own line');
  }
  if (canCapture) {
    options.push('for a page you visited, call "browser_control" with action "capture" and put the Markdown line it gives on its own line');
  }
  if (toolNames.includes('generate_image')) {
    options.push('only for something that does not exist yet, call "generate_image" and reference the result on its own line as ![description](location)');
  }
  if (toolNames.includes('generate_document')) {
    options.push('emit a fenced ```chart:bar (or chart:line / chart:pie) block whose body is CSV, for anything data-driven');
  }
  return `The subtask asks for a visual, but the output contains no embedded image and no chart block — only prose. ${
    options.join(', or ')
  }. Describing a picture is not producing one.`;
}

/**
 * Tools whose reads of workspace files this worker sees — each passes
 * through mayRead, which records the file as a source of what the subtask
 * learns — or which read none. A fact learned after any other tool ran (a
 * command, code search, an agent-written or outside tool) could come from
 * any file, so its sources are recorded as unknown.
 */
const READS_SEEN = new Set([
  'file_read', 'file_write', 'file_edit', 'file_delete', 'file_list', 'glob', 'grep',
  'image_analyze', 'pdf_create', 'generate_document', 'transcribe_audio',
  'web_search', 'web_fetch', 'peer_message',
]);

/** Whether `dir` or a folder above it holds a git repository (`.git`, a folder or a worktree's file). */
export function insideGitRepo(dir: string): boolean {
  let at = path.resolve(dir);
  for (;;) {
    if (existsSync(path.join(at, '.git'))) return true;
    const up = path.dirname(at);
    if (up === at) return false;
    at = up;
  }
}

/** A file's size and mtime, to tell whether a call changed it; null when it isn't there. */
function fileStamp(p: string): string | null {
  try {
    const st = statSync(p);
    return st.isFile() ? `${st.size}:${st.mtimeMs}` : null;
  } catch { return null; }
}

/** Whether a regular file is there now (not a folder, and not a link to one). */
function isPlainFile(p: string): boolean {
  try { return lstatSync(p).isFile(); } catch { return false; }
}

/**
 * For a subtask about an image the person gave. One look at a whole photo
 * missed a camouflaged animal, and the run said there was nothing there: what
 * is small, hidden or unclear takes closer looks, and the answer says how sure
 * it is.
 */
const IMAGE_WORK_RULE = 'Working with the image: look at it yourself. If what the task asks about is small, hidden, camouflaged or unclear, do not conclude from one look at the whole image: use view_image with region to look closer, a part at a time (quarters, then the promising parts; grid: true helps you name them), and use enhance: true where something is faint or blends in, until you have found it or looked everywhere. Say where it is (as fractions of the image) and how sure you are; mark it with annotate_image when that helps the user see it. Say plainly if, after looking closely, you could not find it.';

const CHECKS = ['completeness', 'correctness', 'compliance'] as const;
/** The most of a grader's notes that goes into a prompt or a status. */
const MAX_CHECK_NOTES_CHARS = 700;

interface CheckResult {
  checksRun: string[];
  passed: string[];
  failed: string[];
  /** What the grader said is missing or wrong. */
  notes?: string;
  /** No verdict could be read, so nothing was found wrong either. */
  ungraded?: boolean;
}

/** What a worker's manager changed for another go at its subtask. */
export interface Revision {
  instructions?: string;
  /** Parts no tool here can do: to be said plainly in the answer, and not held against it. */
  limits?: string[];
}

/** The grader's verdict, or null when its reply holds none on every check. */
export function readVerdict(reply: string): CheckResult | null {
  const parsed = parseModelJson<Record<string, unknown>>(reply, 'object');
  const said = (check: string) => String(parsed?.[check] ?? '').trim().toLowerCase();
  if (!parsed || CHECKS.some((c) => said(c) !== 'pass' && said(c) !== 'fail')) return null;
  const failed = CHECKS.filter((c) => said(c) === 'fail');
  const notes = failed.length && typeof parsed['notes'] === 'string'
    ? RedactionLayer.redactSecrets(parsed['notes'].replace(/\s+/g, ' ').trim()).slice(0, MAX_CHECK_NOTES_CHARS)
    : '';
  return { checksRun: [...CHECKS], passed: CHECKS.filter((c) => said(c) === 'pass'), failed, ...(notes ? { notes } : {}) };
}

/** A failed self-test as an issue: which checks, and what was found. */
export function describeFailedCheck(r: Pick<CheckResult, 'failed' | 'notes' | 'ungraded'>): string {
  if (r.ungraded) return 'This answer could not be checked: the check gave no readable verdict.';
  return `Check failed: ${r.failed.join(', ')}${r.notes ? ` — ${r.notes}` : ''}`;
}

function revisionPrompt(unresolved: readonly string[], plan: Revision, draft: string): string {
  return `Your last answer to this subtask did not pass its check.

What was found:
${unresolved.map((i) => `- ${i}`).join('\n') || '- Nothing specific was recorded.'}
${plan.instructions ? `
New instructions. Where they differ from the subtask as first given, these are right:
${plan.instructions}
` : ''}${plan.limits?.length ? `
Not possible with the tools here. Say so plainly in the answer, once, and do not keep trying:
${plan.limits.map((l) => `- ${l}`).join('\n')}
` : ''}
${draft ? 'Build on your last answer: keep what is right in it, and put right what is not.' : 'There is no answer yet: write one.'} Do not repeat an action that already took effect, such as a message sent or a file written correctly. If something still cannot be done, say so plainly; never invent it.

Reply with the whole answer, not only the changes.`;
}

/**
 * The most steps a worker takes for one answer. The last is for writing that answer: one that was
 * cut off in its work handed in nothing, and was sent back for that. Building and trying something
 * takes twenty or so.
 */
const MOST_STEPS = 30;
const LAST_STEP = 'You have no steps left for tools: do not call any. Write your whole answer now, from what you have done and seen. Where something is not finished or was not tried, say so plainly.';

/** Steps a worker always has left for a change the user asks for, however many it took before. */
const STEPS_FOR_A_CHANGE = 10;

/** Work handed over by another section, under a name no piece of this one has. */
const fromSection = ({ from, output }: Handover): HandedWork => ({ from: `section "${from}"`, output });

export class T3Worker extends BaseTier implements Steerable {
  /** The last answer written, passed or not, and what was held against it. */
  private draft = '';
  private unresolved: string[] = [];
  /** The result that says so, as it was before its manager's privacy boundary. */
  private last?: T3Result;
  /** The model that wrote it, and those whose answers here did not pass. */
  private answeredBy?: { provider: string; id: string; taskType?: TaskType };
  private fellShort = new Set<string>();
  private acceptedLimits: string[] = [];
  /** How many of the user's changes to this subtask (`assignment.changes`) it has read. */
  private changesRead = 0;
  /** Changes that came before it had a subtask to change. */
  private earlyChanges: ChangeNote[] = [];
  /** An answer it had finished when a change came: what is handed in if it gets no further with that. */
  private overtaken?: { output: string; changesRead: number };
  /** It has given its whole answer: what it writes from here on is that again, and shown once it is done. */
  private answered = false;
  /** The tool calls of the last correction round, so a check after it can see what it did. */
  private lastCorrectionCalls: ToolCall[] = [];
  protected router: CascadeRouter;
  private toolRegistry: ToolRegistry;
  private context: ContextManager;
  private assignment?: T2ToT3Assignment;
  /** True when this subtask matched a privacy.paths local-only pattern. */
  private localOnlyMatch = false;
  /** Tool calls running now, and when the earliest of them began (see noteRead). */
  private callsOpen = 0;
  private callsSince = 0;
  private peerSyncBuffer: Array<{ fromId: string; content: unknown; timestamp: string }> = [];
  /**
   * Whether the model this worker runs on can be shown a browser screenshot.
   * Set when the loop picks its model; tools are offered `attachImage` only
   * while it holds.
   */
  private seesScreenshots = false;
  /**
   * The newest screenshot a tool handed over, waiting for the next request.
   * Sent once and dropped — never stored in the history — so the cost is one
   * picture per step rather than every picture on every step.
   */
  private pendingScreenshot: ImageAttachment | undefined;
  /**
   * The newest picture a tool handed over, until a request has carried it.
   * A later browser step clears the pending one — it may have changed the
   * page — so a step that then reports the page looking exactly as in that
   * picture (`keepImage`) puts this one back: it is still the page, and the
   * model has not yet been shown it.
   */
  private undeliveredScreenshot: ImageAttachment | undefined;
  /**
   * Pictures view_image handed over for the next request: images the person
   * gave, or parts of them enlarged. Sent once with their captions, like a
   * screenshot, and never stored in the history.
   */
  private pendingViews: Array<{ image: ImageAttachment; caption: string }> = [];
  /** Whether the model serving this subtask can see images (view_image). */
  private seesImages = false;
  private store?: MemoryStore;
  private audit?: AuditLogger;
  private tools: ToolDefinition[] = [];
  /** Tools that turned out not to work at all in this run, such as a web search nothing answers. */
  private outOfReach = new Set<string>();
  /** Files only read out of the request's words, which were asked about and are not to be made. */
  private onlyMentioned = new Set<string>();
  /** Shell commands this worker ran and whether each exited successfully (T3Result.commandRuns). */
  private commandRuns: Array<{ command: string; ok: boolean }> = [];
  /** What it has run since it last changed a program or data, or since a run failed (T3Result.tried). */
  private tried: string[] = [];
  /** See T3Result.wrote and T3Result.read. */
  private readonly wrote = new Set<string>();
  private read: string[] = [];
  private readonly removed: string[] = [];
  /** See nowGone. Unset for other workers, and on another machine. */
  private workThere?: string[];
  /** The files of the work as this second look began, on whichever machine they are. */
  private workBefore?: string[];
  /** What this second look has added to that and was there when it last looked: a part of the work, or a scratch file. */
  private readonly added = new Set<string>();
  /** Of a second look: every line its tools returned to it, or that it wrote. */
  private readonly linesSeen = new LinesSeen();
  /** Its answer, as it is now, passed its self-test (T3Result.checked). */
  private checked = false;
  /** 0 = top-level worker (may request reinforcements); 1 = a spawned reinforcement (may not). */
  private reinforcementDepth = 0;
  /** Sibling-worker requests this worker made via request_workers (T3→T2). */
  private pendingReinforcements: T2ToT3Assignment[] = [];
  /**
   * Every tool this subtask called and what it returned, across the first pass
   * AND every correction round — the self-test grades the output against it.
   * See describeToolRecord.
   */
  private toolRecord: ToolRecordEntry[] = [];
  /** The name under which it was offered to take up a skill, if it was. */
  private skillTool?: string;
  /** Per file (absolute): how many times this subtask has written it. See REWRITE_NOTE_AT. */
  private rewrites = new Map<string, number>();
  /** Workspace files this subtask read into a prompt: its facts' sources. */
  private readForModel = new Set<string>();
  /** Whether it ran a tool whose reads are not seen (READS_SEEN): then its facts' sources are unknown. */
  private readsUnseen = false;
  /**
   * What the subtasks this one depends on handed it. Their tool calls are in
   * THEIR records, so the self-test is shown this to tell a report of what
   * they did from an invention. See describeHandedWork.
   */
  private handedWork: HandedWork[] = [];
  /**
   * The tool that actually ran for a call `adaptiveFallback` recovered, by the
   * call. Kept apart from the result text because the record's older entries
   * show an outcome, not the text — and a requested `file_remove` answered by
   * `file_read` must not read as a deletion.
   */
  private readonly ranAs = new WeakMap<ToolCall, string>();
  /** @deprecated — kept only as fallback when no escalator is attached */
  private sessionApprovals: Map<string, boolean> = new Map();
  private peerBus?: PeerBus;
  private permissionEscalator?: PermissionEscalator;
  private toolCreator?: ToolCreator;

  setPeerBus(bus: PeerBus): void {
    this.peerBus = bus;
    this.peerBus.register(this.id);

    // Listen for targeted messages from peers
    this.peerBus.on(`message:${this.id}`, (msg) => {
      this.log(`Peer message from ${msg.fromId}: ${msg.type}`);
      this.receivePeerSync(msg.fromId, msg.payload);
    });

    // A peer created a runtime tool — register it locally and refresh our tool
    // list so we can use it without regenerating the same capability.
    this.peerBus.on('broadcast', (msg) => {
      const payload = msg?.payload as { type?: string; spec?: GeneratedToolSpec } | undefined;
      if (payload?.type === 'TOOL_CREATED' && payload.spec && this.toolCreator) {
        this.toolCreator.registerSpec(payload.spec);
        // Added to what this worker was offered (fitted to its subtask, plus
        // request_workers), not a reset to every registered tool.
        const offered = new Set(this.tools.map((t) => t.name));
        const fresh = this.assignment ? this.offeredTools(this.assignment) : this.toolRegistry.getToolDefinitions();
        this.tools = [...this.tools, ...fresh.filter((t) => !offered.has(t.name))];
        this.log(`Registered peer tool "${payload.spec.name}" from broadcast.`);
      }
    });
  }

  setPermissionEscalator(escalator: PermissionEscalator): void {
    this.permissionEscalator = escalator;
  }

  /** Marks this worker as a spawned reinforcement (depth 1 — cannot request more). */
  markAsReinforcement(): void {
    this.reinforcementDepth = 1;
  }

  setToolCreator(creator: ToolCreator): void {
    this.toolCreator = creator;
  }

  constructor(router: CascadeRouter, toolRegistry: ToolRegistry, parentId: string) {
    super('T3', undefined, parentId);
    this.router = router;
    this.toolRegistry = toolRegistry;
    this.context = new ContextManager();
  }

  /**
   * How it has just left the files it changed, and those its commands changed that the run had kept
   * (by their path in the project).
   * What differs from that later is somebody else's doing, and is not undone with it.
   */
  private async noteLeft(kept: readonly string[], changed: readonly string[], found?: ReadonlyMap<string, string>, named: { writes: readonly string[]; deletes: readonly string[] } = { writes: [], deletes: [] }): Promise<void> {
    if (!this.store?.keepsFiles || !(kept.length || changed.length || found?.size)) return;
    const known = this.store.filesKept(this.taskId);
    const files = new Set([...kept, ...changed.map((f) => path.resolve(this.artifactRoot(), f)), ...(found?.keys() ?? [])]);
    for (const file of files) {
      const it = known.get(file);
      if (!it) continue;
      const now = await lookWhereKept(file, it.real);
      const mark = stateOf(now);
      const before = found?.get(file);
      if (before === mark) continue;
      // What a command names is its doing. The rest changed while it went on, and the person may have saved a file meanwhile.
      // A folder that it names (`mkdir -p src`, `cp a.txt src`) is not each file in it, but for those that are gone with it.
      const gone = 'content' in now && now.content === null;
      const its = before === undefined || kept.includes(file) || named.writes.includes(file)
        || (gone && named.deletes.some((at) => file === at || file.startsWith(at.endsWith(path.sep) ? at : at + path.sep)));
      // Another worker of the run has left it so meanwhile, with a tool of its own, and said as much.
      if (!its && this.store.filesLeft(this.taskId).get(file)?.mark === mark) continue;
      if (!its) this.store.fileUnsure(this.taskId, file, it.own ? null : before, mark);
      else if (it.own || before === undefined) this.store.fileLeft(this.taskId, file, mark);
      else this.store.fileChanged(this.taskId, file, before, mark);
    }
  }

  /**
   * How the files are that the chat's runs have kept, before a command of this one, which may write any of them: what somebody else made of
   * one since the run wrote it would pass for the command's own work. One whose place leads elsewhere by
   * now is somebody else's doing, too, and not read.
   */
  private async noteFound(): Promise<Map<string, string>> {
    const found = new Map<string, string>();
    if (!this.store?.keepsFiles) return found;
    for (const [file, { real }] of this.store.filesKept(this.taskId)) {
      const mark = stateOf(await lookWhereKept(file, real));
      found.set(file, mark);
      this.store.fileFound(this.taskId, file, mark);
    }
    return found;
  }

  setStore(store: MemoryStore, sessionId: string): void {
    this.store = store;
    this.audit = new AuditLogger(store, sessionId);
  }

  async execute(assignment: T2ToT3Assignment, taskId: string, signal?: AbortSignal): Promise<T3Result> {
    this.signal = signal;
    this.assignment = assignment;
    this.taskId = taskId;
    this.toolRecord = [];
    this.rewrites.clear();
    this.readForModel = new Set();
    this.readsUnseen = false;
    this.handedWork = [];
    this.onlyMentioned.clear();
    this.changesRead = 0;
    if (this.earlyChanges.length) (assignment.changes ??= []).push(...this.earlyChanges.splice(0));
    this.setLabel(assignment.subtaskTitle);
    const skills = this.router.getSkills?.();
    const given = skills?.use(assignment.skill, assignment.subtaskTitle);
    this.skills = given ? [given] : [];
    this.setStatus('ACTIVE');

    // ── Per-path privacy tier ──────────────────
    // A subtask touching a local-only path runs on private models only and
    // its raw output is withheld from the tiers above (see privacy/paths.ts).
    // Judged by what each target is, not only its name: an artifact that is
    // a symlink or hard link to a local-only file is that file.
    const privacy = this.router.getPrivacyPaths?.();
    const root = this.artifactRoot();
    this.localOnlyMatch = !!privacy?.hasPolicies()
      && this.privacyTargets(assignment).some((target) => privacy.coversFile(path.resolve(root, target), root));
    if (this.localOnlyMatch) {
      this.log('Privacy: subtask touches a local-only path — forcing a private model; raw output will be withheld upstream.');
    }

    this.tools = this.offeredTools(assignment);
    // T3→T2 reinforcement: surface request_workers to top-level workers only, when enabled.
    if (this.reinforcementDepth === 0 && this.router.getReinforcementsConfig?.()?.enabled) {
      this.tools = [...this.tools, {
        name: 'request_workers',
        description: 'Ask your manager to spawn additional sibling workers for sub-problems you discover are too large or parallelizable to finish alone. Use sparingly — only when the work genuinely needs to fan out.',
        inputSchema: {
          type: 'object',
          properties: {
            subtasks: {
              type: 'array',
              description: 'New sibling subtasks for your manager to spawn.',
              items: {
                type: 'object',
                properties: {
                  title: { type: 'string' },
                  description: { type: 'string' },
                  expectedOutput: { type: 'string' },
                },
                required: ['title', 'description'],
              },
            },
          },
          required: ['subtasks'],
        },
      }];
    }

    // The only worker of a run has nobody to choose a skill for it: it is shown the list, and takes one up itself.
    this.skillTool = undefined;
    if (this.isPresenter && skills?.block()) {
      const tool = useSkillTool(skills.fitting().map((s) => s.key), new Set([...this.tools, ...this.toolRegistry.getToolDefinitions()].map((t) => t.name)));
      this.skillTool = tool.name;
      this.tools = [...this.tools, tool];
    }

    // ── Step 0: What it builds on ──────────────
    // From other sections, done before this one began.
    if (assignment.handover?.length) {
      this.handedWork.push(...assignment.handover.map(fromSection));
      await this.context.addMessage({ role: 'user', content: handoverBlock(assignment.handover, 'Keep to what it settled: use its names, figures and decisions as they are, and say so where something you need is not in it, rather than making up your own.') });
    }

    // From its own section: wait for it.
    if (assignment.dependsOn?.length && this.peerBus) {
      this.sendStatusUpdate({
        progressPct: 0,
        currentAction: `Waiting for dependencies: ${assignment.dependsOn.join(', ')}`,
        status: 'IN_PROGRESS',
      });

      const depOutputs: string[] = [];
      for (const depId of assignment.dependsOn) {
        try {
          // Bounded wait: the wave scheduler only starts us after our deps have
          // completed, so this normally resolves immediately. The 60s cap is a
          // safety net for genuinely-missing/cross-bus deps.
          const dep = await this.peerBus.waitFor(depId, 60_000);
          if (dep.status === 'FAILED' || dep.status === 'ESCALATED') {
            // Publish a terminal status for OUR subtask before bailing, so our
            // own dependents unblock at once instead of each waiting out the full
            // peer timeout — that per-link stacking was the apparent "deadlock".
            this.peerBus.publish(this.id, assignment.subtaskId, `Blocked by failed dependency: ${depId}`, 'FAILED');
            // Settle this node too: it went ACTIVE above, and without a final
            // status it stayed "running" on every screen, its clock still going,
            // long after its section had ended. BLOCKED: it was never attempted.
            this.setStatus('BLOCKED', `Not started: ${depId} failed`);
            return this.buildResult(
              'ESCALATED',
              `Dependency ${depId} failed — cannot proceed`,
              { checksRun: [], passed: [], failed: [] },
              [`Blocked by failed dependency: ${depId}`],
              0,
              true,
              depId,
            );
          }
          depOutputs.push(`[From ${dep.fromId} - ${dep.subtaskId}]:\n${dep.output}`);
          this.handedWork.push({ from: dep.subtaskId, output: dep.output });
        } catch (err) {
          this.peerBus.publish(this.id, assignment.subtaskId, `Dependency timeout: ${depId}`, 'FAILED');
          this.setStatus('BLOCKED', `Not started: ${depId} never finished`);
          return this.buildResult(
            'ESCALATED',
            `Dependency timeout: ${depId}`,
            { checksRun: [], passed: [], failed: [] },
            [err instanceof Error ? err.message : String(err)],
            0,
            true,
            depId,
          );
        }
      }

      // Inject dependency outputs into context
      if (depOutputs.length) {
        await this.context.addMessage({
          role: 'user',
          content: `Context from completed dependencies:\n\n${depOutputs.join('\n\n')}\n\nNow execute your subtask using this context where relevant.`,
        });
      }
    }

    this.sendStatusUpdate({
      progressPct: 5,
      currentAction: `Starting subtask: ${assignment.subtaskTitle}`,
      status: 'IN_PROGRESS',
    });

    this.log(`T3 executing subtask: ${assignment.subtaskTitle}`);

    // ── Step 0.5: T3 File-Intent Coordination ──
    // Announce files this subtask plans to write so siblings can avoid conflicts.
    if (this.peerBus && this.peerBus.getMembers().length > 1) {
      await this.coordinateFileIntents(assignment);
    }

    const systemPrompt = this.buildSystemPrompt(assignment);

    // A Simple run's worker is the answer: it sees the person's images in its
    // first message, as the model on its own would.
    const advice = await this.router.adviceFor?.(`${assignment.subtaskTitle} ${assignment.description} ${assignment.expectedOutput}`) ?? [];
    const initial = this.buildInitialPrompt(assignment, advice, this.readChanges());
    await this.context.addMessage({
      role: 'user',
      content: assignment.images?.length
        ? [{ type: 'text', text: initial }, ...assignment.images.map((image) => ({ type: 'image' as const, image }))]
        : initial,
    });

    const result = await this.untilAllRead(await this.attempt(assignment, () => this.runAgentLoop(systemPrompt, this.tools)));
    // As the only worker: what it read is in its answer once that has passed its check.
    if (this.isPresenter && result.status === 'COMPLETED') for (const { id } of this.changesHere()) this.router.getSteering?.()?.workedIn(id, WHOLE_RUN);
    return result;
  }

  // ── What the user asks for while the work is going on (steering/) ──

  /** As the only worker of a run: all of it is its part. */
  workParts(): WorkPart[] {
    return [{ id: WHOLE_RUN, title: 'The answer', about: 'One agent does all of it.', state: 'working' }];
  }

  takeChange(change: ChangeNote): void {
    if (this.assignment) (this.assignment.changes ??= []).push(change);
    else this.earlyChanges.push(change);
  }

  /**
   * Whether there is something it has not read: a change the user asked for, or what a section it
   * builds on has become, or one of these pieces of its own section, which have been gone over.
   */
  hasUnreadChanges(goneOver?: ReadonlySet<string>): boolean {
    return this.standing(this.assignment?.changes?.slice(this.changesRead)).length > 0 || this.rebuilt(goneOver).length > 0;
  }

  /** What it builds on that is not as it was handed over any more: of other sections, and of its own with `pieces` (all, or these). */
  private rebuilt(pieces?: ReadonlySet<string> | 'all'): HandedWork[] {
    const had = new Map(this.handedWork.map((h) => [h.from, h.output]));
    const own = (this.assignment?.dependsOn ?? []).filter((id) => pieces === 'all' || pieces?.has(id)).flatMap((id) => {
      const now = had.has(id) ? this.peerBus?.getOutput(id) : undefined;
      return now?.status === 'COMPLETED' ? [{ from: id, output: now.output }] : [];
    });
    return [...(this.assignment?.handover ?? []).map(fromSection), ...own].filter((h) => had.get(h.from) !== h.output);
  }

  /** Read that. False when nothing has changed. */
  private async readRebuilt(pieces?: 'all'): Promise<boolean> {
    const now = this.rebuilt(pieces);
    this.handedWork = [...this.handedWork.filter((h) => !now.some((n) => n.from === h.from)), ...now];
    if (now.length) await this.context.addMessage({ role: 'user', content: `The work this builds on has changed since. It is now:\n\n${now.map((h) => `[${h.from}]:\n${h.output}`).join('\n\n')}\n\nBring your part in line with it.` });
    return now.length > 0;
  }

  /** The changes it has read, and works to. */
  private changesHere(): ChangeNote[] {
    return this.standing(this.assignment?.changes?.slice(0, this.changesRead));
  }

  /** Without what the user has taken back. */
  private standing(notes: readonly ChangeNote[] = []): ChangeNote[] {
    const steering = this.router.getSteering?.();
    return notes.filter((n) => !steering || steering.stands(n.id));
  }

  private readChanges(): ChangeNote[] {
    const unread = this.standing(this.assignment?.changes?.slice(this.changesRead));
    this.changesRead = this.assignment?.changes?.length ?? 0;
    this.router.getSteering?.()?.read(unread.map((n) => n.id));
    return unread;
  }

  /**
   * Go on with a subtask that was done, for a change the user has asked for since: the same worker,
   * which still has all its work. Checked once, like a revision; its manager decides what comes next.
   */
  async workIn(signal?: AbortSignal): Promise<T3Result> {
    const assignment = this.assignment;
    if (!assignment) throw new Error('Nothing to change: this worker never started.');
    if (signal) this.signal = signal;
    const draft = this.draft;
    this.setStatus('ACTIVE');
    // What it builds on may have changed for the same reason. It goes on from that as it is now.
    await this.readRebuilt('all');
    return this.untilAllRead(await this.attempt(assignment, async () => {
      // The loop reads the change before its first step.
      const result = await this.runAgentLoop(
        `You had finished a subtask, and the user has asked for a change since, to it or to what it builds on. Work it in, using your tools, and reply with the whole answer as it is now, not only what changed.\n\n${ACTING_INTEGRITY_RULE}`
          + (this.hierarchyContext ? `\n\nHIERARCHY CONTEXT: ${this.hierarchyContext}` : ''),
        this.tools,
      );
      return result.output.trim() ? result : { ...result, output: draft };
    }, draft));
  }

  /**
   * Nothing is handed in with a change unread. Except by the only worker of a run, whose answer the
   * user has already seen written: what came after it is the next thing to do.
   */
  private async untilAllRead(result: T3Result): Promise<T3Result> {
    const stop = this.isPresenter || result.final || this.signal?.aborted || this.router.isWrappingUp?.();
    return !stop && this.hasUnreadChanges() ? this.workIn() : result;
  }

  /**
   * Go on with this subtask after its check failed: the same worker, which still has everything
   * it found and knows what it already did, with new instructions and, where there is one, a
   * better model than the one that fell short. Checked once, like any answer.
   */
  async revise(plan: Revision, signal?: AbortSignal): Promise<T3Result> {
    const assignment = this.assignment;
    if (!assignment) throw new Error('Nothing to revise: this worker never started.');
    if (signal) this.signal = signal;
    if (this.answeredBy) this.fellShort.add(`${this.answeredBy.provider}:${this.answeredBy.id}`);
    this.acceptedLimits.push(...(plan.limits ?? []));
    const draft = this.draft;
    const before = this.last;
    this.setStatus('ACTIVE');
    this.sendStatusUpdate({ progressPct: 50, currentAction: 'Not right yet, so trying another way', status: 'IN_PROGRESS' });
    const after = await this.attempt(assignment, async () => {
      await this.context.addMessage({ role: 'user', content: revisionPrompt(this.unresolved, plan, draft) });
      const result = await this.runAgentLoop(
        `You are finishing a subtask whose last answer did not pass its check. Follow the new instructions, using your tools.\n\n${ACTING_INTEGRITY_RULE}`
          + (this.hierarchyContext ? `\n\nHIERARCHY CONTEXT: ${this.hierarchyContext}` : ''),
        this.tools,
      );
      return result.output.trim() ? result : { ...result, output: draft };
    }, draft);
    // The better one stands, here as for the manager: what it reads is what it accepts, and what
    // the next go builds on.
    return this.untilAllRead(this.remember(before ? betterOf(before, after) : after));
  }

  /** Its manager judged the draft good as it is, where the check had not: it stands as the answer. */
  acceptDraft(): T3Result {
    const output = this.draft;
    const goes = this.last?.correctionAttempts ?? 0;
    this.setStatus('COMPLETED', this.shareable(output, 'COMPLETED'));
    this.publishOutcome(this.assignment?.subtaskId ?? '', output, 'COMPLETED');
    return this.buildResult('COMPLETED', output, { checksRun: [], passed: [], failed: [] }, [], goes);
  }

  getAssignment(): T2ToT3Assignment | undefined { return this.assignment; }

  /** What this worker's tools did, for its manager. Nothing for a local-only subtask. */
  describeWork(): string { return this.localOnlyMatch || !this.toolRecord.length ? '' : describeToolRecord(this.toolRecord, this.draft); }

  /** What it was handed, as far as its answer uses it, for a manager to tell that from what is made up. */
  describeHanded(): string { return this.localOnlyMatch || !this.handedWork.length ? '' : describeHandedWork(this.handedWork, this.draft); }

  toolNames(): string[] { return this.tools.map((t) => t.name); }

  /**
   * One go at the subtask: do it, check it, and say how it ended. `earlier` is the draft a
   * revision starts from; a revision is checked once and not corrected again here, as its
   * manager decides what happens next.
   */
  private async attempt(
    assignment: T2ToT3Assignment,
    produce: () => Promise<{ output: string; toolCalls: ToolCall[] }>,
    earlier?: string,
  ): Promise<T3Result> {
    const revising = earlier !== undefined;
    // Whatever it is told now, the work may have changed since it last ran anything.
    this.tried = [];
    this.checked = false;
    let output = earlier ?? '';
    let toolCalls: ToolCall[] = [];
    // Counts every correction round this subtask actually took. It used to be
    // ASSIGNED 1 at each of the (now four) correction sites rather than
    // incremented, so a worker that corrected for a missing artifact, then for
    // acceptance, then for a failed self-test reported the same "1" as one that
    // corrected once. The field is the only per-attempt signal downstream has —
    // reported as correctionAttempts in T3Result and used to judge whether a
    // tier is struggling — so a boolean wearing a number's clothes made a
    // three-round subtask indistinguishable from a clean one.
    let correctionAttempts = 0;
    const checksRun: string[] = [];
    const passed: string[] = [];
    const failed: string[] = [];
    const issues: string[] = [];

    try {
      this.overtaken = undefined;
      this.answered = false;
      const result = await produce();
      this.overtaken = undefined;
      output = result.output;
      toolCalls = result.toolCalls;
      this.answered = true;
      this.nowReads(output);

      // Only demand a file when this worker could actually have written one.
      // `requiresArtifact()` already gates the PROMPT side (see the artifact
      // instructions below) — but this verification ran unconditionally, so a
      // worker with no file tools was told not to write files and then failed
      // for not having written them. The check regex-matches filenames out of
      // the subtask description, so a research plan that merely mentions
      // "report.md" produced an unsatisfiable requirement: correctOutput ran, the
      // re-check failed again, and the subtask ESCALATED with the model's
      // perfectly good prose attached. That is the "successful node marked
      // failed" case.
      const mustProduceArtifact = this.requiresArtifact();
      if (mustProduceArtifact) {
        this.sendStatusUpdate({ progressPct: 65, currentAction: 'Verifying required artifacts', status: 'IN_PROGRESS' });
      }

      const artifactCheck = mustProduceArtifact
        ? await this.verifyArtifacts(assignment)
        : { ok: true, issues: [] };
      // The subtask's files and criteria were written before the user's change, which may be why one
      // is not met. So what looking at the workspace finds then is for the check below to weigh
      // against the change, and not a failure by itself.
      const changed = this.changesHere().length > 0;
      const found: string[] = await this.leftOut(assignment);
      if (!artifactCheck.ok && changed) found.push(...artifactCheck.issues);
      else if (!artifactCheck.ok) {
        issues.push(...artifactCheck.issues);
        let retryArtifactCheck = artifactCheck;
        if (!revising) {
          correctionAttempts++;
          output = await this.correctOutput(output, artifactCheck.issues);
          retryArtifactCheck = await this.verifyArtifacts(assignment);
        }
        if (!retryArtifactCheck.ok) {
          if (!revising) issues.push(...retryArtifactCheck.issues);
          this.noteChecked(['completeness'], !revising);
          this.setStatus('FAILED');
          // ── Publish failure to peers ──
          this.publishOutcome(assignment.subtaskId, output, 'ESCALATED');
          return this.buildResult('ESCALATED', output, { checksRun, passed, failed }, issues, correctionAttempts);
        }
      }

      // "You asked for a picture — is there one?" The MUST-call-generate_image
      // rule is an instruction the model can silently decline, and real decks
      // proved it does: no image, no chart, just a paragraph describing one.
      // One correction round, with tools, so the worker can still go and make
      // the thing. Not a hard failure — a missing illustration should never
      // throw away an otherwise-good deliverable.
      const visualIssue = missingVisualEvidence(
        assignment, output, toolCalls.map(visualCallName), this.tools.map((t) => t.name),
      );
      if (visualIssue && changed) found.push(MISSING_VISUAL_NOTE);
      else if (visualIssue && revising) issues.push(MISSING_VISUAL_NOTE);
      else if (visualIssue) {
        correctionAttempts++;
        this.sendStatusUpdate({ progressPct: 68, currentAction: 'Verifying requested visuals', status: 'IN_PROGRESS' });
        const corrected = await this.correctOutput(output, [visualIssue]);
        // Recorded only if the round still left no picture, and in words for
        // the person: the instruction above is for the worker, and it reached
        // a person's screen as the answer once.
        if (missingVisualEvidence(assignment, corrected, [...toolCalls.map(visualCallName), ...this.lastCorrectionCalls.map(visualCallName)], this.tools.map((t) => t.name))) {
          issues.push(MISSING_VISUAL_NOTE);
        }
        output = corrected;
      }

      // ── Deterministic rung of the verification ladder ──
      //
      // Acceptance criteria are specified (t1-administrator.ts) as "checks a
      // reviewer could verify mechanically (file exists / contains X)", but
      // until now every one of them was graded only by selfTest() — an LLM,
      // which is a worse judge of "does this file exist" than stat is, and which
      // will happily pass a criterion because the output *claims* the file was
      // written. Decide what can be decided by looking; anything ambiguous is
      // left untouched for the model, so this only ever adds certainty.
      const acceptanceResults = await this.checkAcceptance(assignment);
      const acceptanceFailures = failures(acceptanceResults);
      if (changed) found.push(...acceptanceFailures);
      else if (acceptanceFailures.length > 0) {
        issues.push(...acceptanceFailures);
        let recheck = acceptanceFailures;
        if (!revising) {
          correctionAttempts++;
          this.sendStatusUpdate({ progressPct: 69, currentAction: 'Acceptance checks failed — correcting', status: 'IN_PROGRESS' });
          output = await this.correctOutput(output, acceptanceFailures);
          recheck = failures(await this.checkAcceptance(assignment));
        }
        if (recheck.length > 0) {
          // Deterministic and still failing: the file genuinely is not there.
          // No amount of LLM grading changes that, so stop rather than spend a
          // grading call to be told what stat already proved.
          if (!revising) issues.push(...recheck);
          this.noteChecked(['completeness'], !revising);
          checksRun.push(...acceptanceResults.map((r) => r.criterion));
          failed.push(...recheck);
          this.setStatus('FAILED');
          this.publishOutcome(assignment.subtaskId, output, 'ESCALATED');
          return this.buildResult('ESCALATED', output, { checksRun, passed, failed }, issues, correctionAttempts);
        }
      }
      for (const result of acceptanceResults) {
        if (result.verdict === 'undecidable') continue;
        checksRun.push(result.criterion);
        if (result.verdict === 'passed') passed.push(result.criterion);
      }

      this.sendStatusUpdate({ progressPct: 70, currentAction: 'Self-testing output', status: 'IN_PROGRESS' });

      // Computed once and reused by BOTH the test and the retest. Passing it only
      // to the first call left the retest defaulting to the full acceptance list,
      // which handed the model back the criteria stat had already settled — the
      // exact "invite the model to overturn a fact" the ladder exists to prevent,
      // reappearing on the retry path.
      const pendingAcceptance = undecided(acceptanceResults);

      const testResult = await this.selfTest(assignment, output, pendingAcceptance, found);
      checksRun.push(...testResult.checksRun);
      passed.push(...testResult.passed);
      failed.push(...testResult.failed);

      if (!testResult.ungraded) this.noteChecked(testResult.failed, !revising);
      if (testResult.failed.length > 0) {
        // With what the check FOUND, not only its name: "completeness" gives the correction
        // below nothing to correct, and the person reading the result nothing to act on.
        let last = testResult;
        if (!revising && !testResult.ungraded) {
          correctionAttempts++;
          this.sendStatusUpdate({ progressPct: 75, currentAction: 'Correcting what the check found', status: 'IN_PROGRESS' });
          output = await this.correctOutput(output, testResult.failed, testResult.notes);
          const stillFound = !changed ? await this.leftOut(assignment) : [
            ...(mustProduceArtifact ? (await this.verifyArtifacts(assignment)).issues : []),
            ...failures(await this.checkAcceptance(assignment)),
          ];
          last = await this.selfTest(assignment, output, pendingAcceptance, stillFound);
          passed.push(...last.passed);
        }
        // What a second look did to the work stands, however its report on that turned out. It is
        // said in plain words instead, which hold by what its tools did.
        if (last.failed.length > 0 && this.isSecondLook() && this.tried.length) output = plainReport([...this.wrote]);
        else if (last.failed.length > 0) {
          if (last !== testResult) failed.push(...last.failed);
          issues.push(describeFailedCheck(last));
          this.setStatus('FAILED');
          this.publishOutcome(assignment.subtaskId, output, 'ESCALATED');
          return this.buildResult('ESCALATED', output, { checksRun, passed, failed }, issues, correctionAttempts);
        }
        issues.push(describeFailedCheck(testResult));
      }
      this.checked = true;
      if (this.isSecondLook()) this.read = await textsRead(this.router, this.toolRegistry, this.linesSeen);

      // ── Reflection / self-critique (goal-alignment, opt-in) ──
      const reflectCfg = this.router.getReflectionConfig?.() ?? { enabled: false, maxRounds: 1 };
      if (reflectCfg.enabled) {
        this.sendStatusUpdate({ progressPct: 85, currentAction: 'Reflecting on output via T2-Critic', status: 'IN_PROGRESS' });
        const revised = await this.reflectAndImprove(assignment, output, reflectCfg.maxRounds);
        // The revision is written after the self-test, with no tools, to close
        // a gap the critic found — the one place an invented result is most
        // likely. It is graded against the same record as the output it
        // replaces, and used only if it passes. Reflection is an improvement on
        // a verified output, so failing it keeps that output, not the subtask.
        if (revised !== output) {
          const verdict = await this.selfTest(assignment, revised, pendingAcceptance)
            .catch(() => ({ failed: ['completeness'] }));
          if (verdict.failed.length === 0) this.nowReads(output = revised);
          else issues.push(`Reflection's revision failed the self-test (${verdict.failed.join(', ')}); kept the verified output.`);
        }
      }

      // ── Project World State Update ──
      // Optional call: routers without a WorldStateDB (tests, SDK embedders)
      // skip the write instead of crashing the whole subtask.
      const db = this.router.getWorldStateDB?.();
      if (db) {
        try {
          // Nothing about a local-only output, its length included: a planner
          // on a cloud model reads these entries.
          db.addEntry(this.id, this.localOnlyMatch
            ? `Completed: ${assignment.subtaskTitle}. Output withheld (local-only).`
            : `Completed: ${assignment.subtaskTitle}. Output length: ${output.length} chars.`);
        } catch (e) {
          this.log('Failed to write to World State DB');
        }
        // world-state v2: distill the output into queryable facts (best-effort,
        // never blocks or fails the subtask). Skipped when disabled in config.
        // Facts land in the knowledge graph, which any later worker can
        // search, whatever model it is on — so none from a local-only output.
        if (this.router.getKnowledgeConfig?.().factsExtraction !== false && !this.localOnlyMatch) {
          await this.extractAndStoreFacts(db, assignment, output);
        }
      }

      this.setStatus('COMPLETED', this.shareable(output, 'COMPLETED'));
      this.sendStatusUpdate({ progressPct: 100, currentAction: 'Subtask complete', status: 'IN_PROGRESS', output: this.shareable(output, 'COMPLETED') });

      // ── Publish success to peers ─────────────
      this.publishOutcome(assignment.subtaskId, output, 'COMPLETED');

      return this.buildResult('COMPLETED', output, { checksRun, passed, failed }, issues, correctionAttempts);
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      // It broke off on the user's change: the answer it had is kept, and the change is not in it.
      if (this.overtaken) {
        output = this.overtaken.output;
        this.changesRead = this.overtaken.changesRead;
      }
      // A revision that broke off leaves the draft what it was: one that did not pass, and why.
      if (revising) issues.unshift(...this.unresolved);
      if (revising && err instanceof Error && (err.name === 'BudgetWrapUpError' || err.name === 'BudgetExceededError')) {
        this.setStatus('FAILED', this.shareable(output, 'FAILED'));
        this.publishOutcome(assignment.subtaskId, output, 'FAILED');
        return this.buildResult('ESCALATED', output, { checksRun, passed, failed }, issues, correctionAttempts);
      }
      // Preserve partial output when the worker stalled mid-generation, and
      // mark critical/unrecoverable errors so T2/T1 can surface them clearly
      // instead of being swallowed under a generic "Execution error" prefix.
      if (err instanceof WorkerStallError) {
        issues.push(`Stalled: ${errMsg}`);
        const finalOutput = err.partialOutput || output || errMsg;
        this.setStatus('FAILED', this.shareable(finalOutput, 'FAILED'));
        this.publishOutcome(assignment.subtaskId, finalOutput, 'FAILED');
        return this.buildResult('ESCALATED', finalOutput, { checksRun, passed, failed }, issues, correctionAttempts, !(err.partialOutput || output));
      }
      if (err instanceof CriticalToolError) {
        issues.push(`[CRITICAL_TOOL_ERROR] ${err.toolName}: ${errMsg}`);
        const finalOutput = output || `Tool "${err.toolName}" failed unrecoverably: ${errMsg}`;
        this.setStatus('FAILED', this.shareable(finalOutput, 'FAILED'));
        this.publishOutcome(assignment.subtaskId, finalOutput, 'FAILED');
        return this.buildResult('ESCALATED', finalOutput, { checksRun, passed, failed }, issues, correctionAttempts, !output, undefined, true);
      }
      // Wrapping up (router/run-budget.ts): the rest of the budget writes the
      // answer from what is done. A draft this worker finished is kept — its
      // checks were not paid for, and it says so — rather than escalated, which
      // would park the run on a question about work that is already done. A
      // worker stopped before it wrote anything simply did not finish.
      if (err instanceof Error && err.name === 'BudgetWrapUpError') {
        if (output) {
          issues.push(`Not self-checked: ${errMsg}`);
          this.setStatus('COMPLETED', this.shareable(output, 'COMPLETED'));
          this.publishOutcome(assignment.subtaskId, output, 'COMPLETED');
          return this.buildResult('COMPLETED', output, { checksRun, passed, failed }, issues, correctionAttempts);
        }
        issues.push(`Not finished: ${errMsg}`);
        // Stopped before it wrote a summary, but not before it worked: what it did
        // is handed on, so the answer is written from that work. Handed on empty,
        // the run's answer said a file it had written and checked was never made.
        const worked = this.toolRecord.length
          ? `Stopped by the budget before writing a summary. What this worker did, from its tool record:\n${describeToolRecord(this.toolRecord)}`
          : '';
        this.setStatus('FAILED', this.shareable(worked, 'FAILED'));
        this.publishOutcome(assignment.subtaskId, worked, 'FAILED');
        return this.buildResult('FAILED', worked, { checksRun, passed, failed }, issues, correctionAttempts);
      }
      // A budget stop is FAILED, never ESCALATED. The router has permanently
      // marked this run over its hard cap, so every further generation fails
      // instantly — escalating would park the run for five minutes and offer a
      // "retry" that cannot possibly succeed, turning the hard kill the user
      // configured into a five-minute wait before the same answer.
      if (err instanceof Error && err.name === 'BudgetExceededError') {
        issues.push(errMsg);
        const stopped = output || errMsg;
        this.setStatus('FAILED', this.shareable(stopped, 'FAILED'));
        this.publishOutcome(assignment.subtaskId, stopped, 'FAILED');
        return this.buildResult('FAILED', stopped, { checksRun, passed, failed }, issues, correctionAttempts);
      }
      issues.push(`Execution error: ${errMsg}`);
      const finalOutput = output || errMsg;
      this.setStatus('FAILED', this.shareable(finalOutput, 'FAILED'));
      this.publishOutcome(assignment.subtaskId, finalOutput, 'FAILED');
      return this.buildResult('ESCALATED', finalOutput, { checksRun, passed, failed }, issues, correctionAttempts, !output);
    } finally {
      // This worker will never ask for the browser again, whether it completed,
      // failed, escalated or threw. A `finally` rather than the success path
      // because a worker that died holding the browser is exactly the one that
      // must not keep it, and the host's only alternative is a timeout long
      // enough to be useless as a sequence boundary.
      this.releaseBrowserControl();
    }
  }

  /**
   * Whether a page screenshot could reach `model` — by the model and by the
   * route to it: one reached through a gateway never gets one, so none is
   * taken for it.
   */
  /** A local-only subtask's thinking stays off the event stream, like its words. */
  protected override showsThinking(): boolean {
    return !this.localOnlyMatch;
  }

  /**
   * Whether this subtask is about an image the person gave: it has them in
   * its first message, or its subtask or the request names one's path.
   */
  private needsVision(): boolean {
    const a = this.assignment;
    if (!a) return false;
    if (a.images?.length) return true;
    return mentionsAttachedImage(`${a.subtaskTitle}\n${a.description}\n${a.originalRequest ?? ''}`);
  }

  private mayBeShown(model: ModelInfo | undefined): boolean {
    if (!model) return false;
    let gateway = false;
    try {
      gateway = this.router.throughGateway?.(model) === true;
    } catch {
      // Asked only to save a picture's cost; the router still decides.
    }
    return mayTakeScreenshots(model, IMAGE_TOKENS_EACH, { gateway });
  }

  /**
   * End this worker's hold on the shared browser.
   *
   * Duck-typed rather than imported: `browser_control` is registered only by a
   * host that HAS a browser (the desktop), so in the CLI and hosted runs there
   * is no such tool and this is a no-op. Importing the class to instanceof-check
   * it would couple the worker to a tool that usually is not there.
   */
  private releaseBrowserControl(): void {
    // A finished worker sends nothing more, so its last picture goes too.
    this.pendingScreenshot = undefined;
    this.undeliveredScreenshot = undefined;
    this.pendingViews = [];
    // Best-effort, and swallowing is deliberate. This runs in `execute`'s
    // finally, so anything thrown here REPLACES the worker's real result — a
    // registry without `getTool` turned every completed subtask into a
    // TypeError. Cleanup must never be able to fail the work it is cleaning up
    // after, and a lease that outlives its worker is recovered by the host's
    // deadlock ceiling anyway.
    try {
      const tool = this.toolRegistry.getTool?.('browser_control') as
        | { releaseActor?: (actorId: string) => void }
        | undefined;
      tool?.releaseActor?.(this.id);
    } catch {
      // Nothing to do: the host's ceiling collects the lease.
    }
  }

  sendToPeer(toId: string, content: unknown): void {
    if (this.localOnlyMatch) throw new Error('A local-only subtask (privacy.paths) cannot share its output with peers.');
    this.peerBus?.send(this.id, toId, 'SHARE_OUTPUT', this.assignment?.subtaskId ?? '', content);
  }

  /** The model that answered is rated by whether its work passed, not by whether the run ended (router: noteChecked). */
  private noteChecked(failedChecks: string[], firstGo: boolean): void {
    if (this.answeredBy) this.router.noteChecked?.('T3', this.answeredBy.id, this.answeredBy.taskType, failedChecks, firstGo);
  }

  /**
   * Tell the siblings how this subtask ended. A dependent sibling puts what
   * arrives here into its own context, and may be on a cloud model — so a
   * local-only subtask publishes only that it ran.
   */
  private publishOutcome(subtaskId: string, output: string, status: 'COMPLETED' | 'FAILED' | 'ESCALATED'): void {
    this.peerBus?.publish(this.id, subtaskId, this.shareable(output, status), status);
  }

  /**
   * A tool's name as events show it. A local-only subtask's model may name
   * one it was never given, and such a name could carry what it read: that
   * shows as a placeholder, a name from the fixed list it was given as is.
   */
  private shownToolName(name: string): string {
    if (!this.localOnlyMatch || this.tools.some((t) => t.name === name) || this.toolRegistry.hasTool?.(name) === true) return name;
    return '[unknown tool — name withheld]';
  }

  /**
   * What this subtask's output may be shown as outside it — to siblings, and
   * in the status, stream and tool events that reach the dashboard, its
   * socket clients and the audit log: for a local-only subtask, only that it
   * ran, the line the tiers above get at the T3→T2 boundary.
   */
  private shareable(output: string, status: string): string {
    return this.localOnlyMatch
      ? `[local-only path — output withheld by privacy policy; status: ${status}]`
      : output;
  }

  async requestFromPeer(peerId: string, subtaskId: string): Promise<string> {
    if (!this.peerBus) throw new Error('No PeerBus attached');
    const output = await this.peerBus.waitFor(subtaskId);
    return output.output;
  }

  async syncWithPeers(barrierName: string): Promise<void> {
    if (!this.peerBus) return;
    const total = this.peerBus.getMembers().length;
    await this.peerBus.barrier(this.id, barrierName, total);
  }

  receivePeerSync(fromId: string, content: unknown): void {
    this.peerSyncBuffer.push({ fromId, content, timestamp: new Date().toISOString() });
    this.emit('peer-sync-received', { fromId, content });
    
    // Notify the agent proactively so it doesn't have to guess when to poll
    this.context.addMessage({
      role: 'user',
      content: `[SYSTEM_NOTIFICATION]: You received a new peer message from ${fromId}. Use the "peer_message" tool with action="receive" to read it.`
    }).catch(() => {});
  }

  // ── Private ──────────────────────────────────

  private async runAgentLoop(
    systemPrompt: string,
    tools: ToolDefinition[],
  ): Promise<{ output: string; toolCalls: ToolCall[] }> {
    const allToolCalls: ToolCall[] = [];
    let iterations = 0;
    let stalledArtifactIterations = 0;
    const requiresArtifact = this.requiresArtifact();
    // A picture belongs to the step after the action that took it. One left
    // over from a loop that ended — the final step's, say — would otherwise
    // ride on the first request of the next loop (a correction round), after
    // a prompt it has nothing to do with.
    this.pendingScreenshot = undefined;
    this.undeliveredScreenshot = undefined;
    // `tools` is reassigned when a dynamic tool is created — must be a let
    tools = [...tools];

    // Cascade Auto: route this specific subtask to the benchmark-best model for
    // its type (coding → Claude, writing → GPT/Gemini, …). Returns null when
    // Cascade Auto is off, in which case the shared tier model is used.
    let subtaskModel: ModelInfo | undefined;
    // The task type it was selected under — the other half of the selection's
    // identity, carried into the call so evidence lands on this invocation.
    let subtaskTaskType: TaskType | undefined;
    try {
      const subtaskText = `${this.assignment?.subtaskTitle ?? ''} ${this.assignment?.description ?? ''} ${this.assignment?.expectedOutput ?? ''}`;
      // Tool-equipped subtasks prefer models with native tool support (the
      // text fallback still works when none is available).
      const wants = { requiresToolUse: tools.length > 0 };
      // After an answer that fell short: another model, a stronger one if there is one.
      const picked = (this.fellShort.size ? await this.router.selectAnotherModel?.(subtaskText, this.fellShort, wants) : null)
        ?? await this.router.selectModelForSubtask('T3', subtaskText, wants);
      subtaskModel = picked?.model;
      subtaskTaskType = picked?.taskType;
      if (subtaskModel) {
        this.log(`Cascade Auto: routing this subtask to ${subtaskModel.provider}:${subtaskModel.id}`);
      }
    } catch { /* fall back to the tier model */ }

    // Detect tool-use mode against the EFFECTIVE model (per-subtask override if
    // any, else the tier default).
    let effectiveModel = subtaskModel ?? this.router.getModelForTier('T3');
    // A subtask about a picture the person gave goes to a model that can see
    // it. Otherwise a model that cannot see would be handed the image (the
    // router drops it) or the path (view_image refuses), and could only guess.
    if (this.needsVision() && !effectiveModel?.isVisionCapable) {
      const seeing = this.router.getVisionModel?.({ tools: tools.length > 0 });
      if (seeing) {
        this.log(`This subtask is about an attached image; routing it to ${seeing.provider}:${seeing.id}, which can see it.`);
        subtaskModel = seeing;
        subtaskTaskType = undefined;
        effectiveModel = seeing;
      }
    }
    this.seesImages = effectiveModel?.isVisionCapable === true;
    this.seesScreenshots = this.mayBeShown(effectiveModel);
    // Tag this node with the model actually serving it — including a Cascade
    // Auto per-subtask override — so the desktop can show model-per-task.
    if (effectiveModel) this.setServingModel(`${effectiveModel.provider}:${effectiveModel.id}`);
    let useTextTools = effectiveModel?.supportsToolUse === false && tools.length > 0;
    // Once local-only (from the start, or when a read flips it mid-loop), the
    // subtask is served by a private model, which may speak a different tool
    // protocol from the one chosen above. Resolved here rather than left to
    // the router's swap, which happens after the request is already shaped for
    // the cloud model: a tool-less local model would be handed native tool
    // definitions and no text-tool contract.
    let resolvedPrivately = false;
    const servePrivately = (): void => {
      resolvedPrivately = true;
      const privateModel = this.router.getPrivateModel?.({ current: effectiveModel, tools: tools.length > 0 });
      // None: leave the request as it is, and forceLocal makes the router refuse it.
      if (!privateModel) return;
      subtaskModel = privateModel;
      subtaskTaskType = undefined;
      effectiveModel = privateModel;
      this.seesScreenshots = this.mayBeShown(privateModel);
      this.seesImages = privateModel.isVisionCapable === true;
      this.setServingModel(`${privateModel.provider}:${privateModel.id}`);
      const textTools = privateModel.supportsToolUse === false && tools.length > 0;
      if (textTools !== useTextTools) {
        useTextTools = textTools;
        sentFullTextContract = false;
      }
    };
    // Token economy for text-tool models: the FULL per-parameter contract goes
    // out only on the first call (and again whenever the tool list changes,
    // e.g. a dynamic tool was created mid-run — the system prompt is rebuilt
    // per call, so a new tool the model has never seen needs its contract).
    // Later iterations get a terse reminder; by then the history contains the
    // model's own well-formed <tool_call> examples.
    let sentFullTextContract = false;
    let textContractSignature = '';

    let askedToTry = false;
    while (iterations < MOST_STEPS) {
      iterations++;

      // ── Cancellation checkpoint (before every LLM call) ──────────────
      this.throwIfCancelled();

      // ── Live steering: pick up user interventions before the next call ──
      const guidance = this.router.getGuidanceQueue?.()?.drain(this.id) ?? [];
      for (const g of guidance) {
        this.log(`User intervention received: ${g.text}`);
        this.sendStatusUpdate({ progressPct: 50, currentAction: 'Applying user intervention', status: 'IN_PROGRESS' });
        await this.context.addMessage({
          role: 'user',
          content: `USER INTERVENTION (mid-run steering — follow this over prior instructions where they conflict):\n${g.text}`,
        });
      }

      const wrappingUp = this.router.isWrappingUp?.();
      if (!wrappingUp && await this.readRebuilt()) iterations = Math.min(iterations, MOST_STEPS - STEPS_FOR_A_CHANGE);
      const changes = wrappingUp ? [] : this.readChanges();
      if (changes.length) {
        this.log('Working in a change the user asked for.');
        this.sendStatusUpdate({ progressPct: 50, currentAction: 'Working in a change you asked for', status: 'IN_PROGRESS' });
        await this.context.addMessage({ role: 'user', content: changeMessage(changes) });
        iterations = Math.min(iterations, MOST_STEPS - STEPS_FOR_A_CHANGE);
      }

      const lastStep = iterations === MOST_STEPS;
      if (lastStep) await this.context.addMessage({ role: 'user', content: LAST_STEP });

      if (this.localOnlyMatch && !resolvedPrivately) servePrivately();

      // What other workers (or earlier runs) found, before this worker pays to
      // find it too. Not for a local-only subtask: it shares nothing either way.
      const board = this.router.getRunMemory?.(this.artifactRoot());
      if (!this.localOnlyMatch) {
        const found = board?.unseenBy(this.id) ?? [];
        if (found.length) await this.context.addMessage({ role: 'user', content: formatRunFacts(found) });
      }
      // Files it read that someone has changed since: what it holds of them is out
      // of date. A local-only subtask is told of private files too (its model is private).
      const changed = board?.changedFor(this.id, this.localOnlyMatch) ?? [];
      if (changed.length) await this.context.addMessage({ role: 'user', content: formatChangedFiles(changed) });

      const textSuffix = (): string => {
        if (!useTextTools) return '';
        const signature = tools.map((t) => t.name).join(',');
        if (!sentFullTextContract || signature !== textContractSignature) {
          sentFullTextContract = true;
          textContractSignature = signature;
          return buildTextToolSystemPrompt(tools);
        }
        return buildTextToolReminder(tools);
      };
      const textToolSuffix = textSuffix();

      // The screenshot rides on this request only, after the tool results it
      // belongs to. The router still drops it if the model it resolves to
      // cannot see it.
      const screenshot = this.pendingScreenshot;
      this.pendingScreenshot = undefined;
      const views = this.pendingViews;
      this.pendingViews = [];
      let options: GenerateOptions = {
        messages: withViews(withScreenshot(foldOldPageViews(this.context.getMessages()), screenshot), views),
        systemPrompt: this.systemPromptOverride + systemPrompt
          + (this.hierarchyContext ? `\n\nHIERARCHY CONTEXT: ${this.hierarchyContext}` : '')
          + textToolSuffix,
        // Don't pass tools array when model can't use them natively
        tools: useTextTools ? undefined : (tools.length ? tools : undefined),
        maxTokens: 4096,
        ...(subtaskModel ? { model: subtaskModel, selectionTaskType: subtaskTaskType } : {}),
        featureTag: this.assignment?.sectionTitle,
        // One key per worker: its turns share everything up to the newest
        // message, so they belong in the same prompt cache.
        cacheKey: `cascade-${this.taskId}-${this.id}`,
        // The wave signal, so cancel-and-respawn reaches the request that is
        // RUNNING rather than only stopping the worker at its next checkpoint.
        // It is a superset of the run signal the router injects when this is
        // absent (T2 composes it from that signal plus its own per-wave one),
        // so wiring it here loses no cancellation and adds the wave's.
        ...(this.signal ? { signal: this.signal } : {}),
        ...(this.localOnlyMatch ? { forceLocal: true } : {}),
      };

      const onChunk = (chunk: { text: string }): void => {
        // A local-only subtask's words stay out of the event stream.
        if (this.localOnlyMatch) return;
        if (this.isPresenter && !this.answered) this.write(chunk.text);
        else this.emit('stream:token', { tierId: this.id, text: chunk.text, primary: false });
      };
      let result;
      try {
        result = await this.generateTracked('T3', options, onChunk);
      } catch (err) {
        // The server could not render this model's chat template with the tool
        // list in it (gpt-oss on some local servers, for one), so it refused the
        // request before the model saw it. The text tool format sends no `tools`
        // field, which the template never has to render. Retry this step once.
        if (useTextTools || tools.length === 0 || this.signal?.aborted || !isToolTemplateError(err)) throw err;
        const failed = (err as { servedBy?: { provider: ProviderType; id: string } }).servedBy
          ?? (effectiveModel ? { provider: effectiveModel.provider, id: effectiveModel.id } : undefined);
        useTextTools = true;
        sentFullTextContract = false;
        if (failed) this.router.useTextTools?.(failed);
        this.log(`${failed ? `${failed.provider}:${failed.id}` : 'The model'} could not render the tool list in its chat template; using the text tool format for it from here on.`);
        options = { ...options, tools: undefined, systemPrompt: (options.systemPrompt ?? '') + textSuffix() };
        this.throwIfCancelled();
        result = await this.generateTracked('T3', options, onChunk);
      }
      // The router can reject the actual dimensions or resolve to a model
      // that cannot see this image. Retain it until delivery is confirmed;
      // only a later browser step proving the page unchanged may restore it.
      if (screenshot && (result.screenshotsSent ?? 0) > 0) this.undeliveredScreenshot = undefined;
      this.answeredBy = { ...(result.servedBy ?? (effectiveModel ? { provider: effectiveModel.provider, id: effectiveModel.id } : { provider: 'unknown', id: 'unknown' })), taskType: subtaskTaskType };
      // Pictures are taken for the model that is answering. After a failover
      // that is another model, one that may see them where the first could
      // not, or the other way round. The router still decides, per request,
      // whether one is sent.
      if (result.servedBy) {
        const served = this.router.getAvailableModels?.()
          .find((m) => m.provider === result.servedBy!.provider && m.id === result.servedBy!.id);
        if (served) {
          this.seesScreenshots = this.mayBeShown(served);
          this.seesImages = served.isVisionCapable === true;
        }
      }

      // For text-tool mode: parse <tool_call> blocks and inject as native tool calls
      let effectiveToolCalls = result.toolCalls ?? [];
      if (useTextTools && effectiveToolCalls.length === 0) {
        const textCalls = parseTextToolCalls(result.content);
        effectiveToolCalls = textCalls.map((tc, i) => toToolCall(tc, i));
      } else if (!useTextTools && effectiveToolCalls.length === 0 && tools.length > 0) {
        // Handed native tools, the model wrote its call as text instead: many
        // open models on OpenAI-compatible servers list tool support and then
        // answer in their own chat template's format. Run the call rather than
        // take it for the final answer, and give this model the text format
        // from here on, which it evidently speaks.
        const stray = strayTextToolCalls(result.content, tools);
        if (stray.length) {
          effectiveToolCalls = stray.map((tc, i) => toToolCall(tc, i));
          useTextTools = true;
          sentFullTextContract = false;
          const writer = result.servedBy ?? (effectiveModel ? { provider: effectiveModel.provider, id: effectiveModel.id } : undefined);
          if (writer) this.router.useTextTools?.(writer);
          this.log(`${writer ? `${writer.provider}:${writer.id}` : 'The model'} wrote its tool call as text; using the text tool format for it from here on.`);
        }
      }
      const effectiveResult = { ...result, toolCalls: effectiveToolCalls };

      await this.context.addMessage({ role: 'assistant', content: result.content, toolCalls: effectiveToolCalls });

      if (effectiveResult.toolCalls?.length) {
        if (!this.answered) this.wasOnTheWay();
      } else {
        // It stays on screen while this goes on, if it does: what is written then is that answer over again.
        this.answered = true;
        // Asked for while this answer was being written: it goes on with that, and hands this in with it.
        if (!this.isPresenter && this.hasUnreadChanges() && !this.router.isWrappingUp?.()) {
          this.overtaken = { output: result.content, changesRead: this.changesRead };
          continue;
        }
        if (this.isSecondLook() && !askedToTry && !lastStep && !this.router.isWrappingUp?.() && !this.hasTriedIt()) {
          askedToTry = true;
          this.log('Asking for one more run of its check.');
          await this.context.addMessage({ role: 'user', content: tryItOnceMore(acceptanceDirFor(this.taskId)) });
          iterations = Math.min(iterations, MOST_STEPS - STEPS_FOR_A_CHANGE);
          continue;
        }
        // After a change of the user's, a file the subtask named may rightly be missing: the check
        // says, and nobody is told to make it after all.
        if (requiresArtifact && !this.changesHere().length) {
          const artifactCheck = await this.verifyArtifacts(this.assignment!);
          if (artifactCheck.ok) {
            return { output: result.content, toolCalls: allToolCalls };
          }

          stalledArtifactIterations += 1;
          // Nobody planned these: they were read out of the request's words, which also name files
          // that are there to explain something. Demanded all the same, a worker that had fixed a
          // bug went on to make the files of its steps to reproduce, builds and all. So it is asked,
          // once, and what it says then stands; its check still judges whether the work is complete.
          // Only of files that are not there at all: one it did make has to be sound.
          const missing = artifactCheck.issues.filter((issue) => issue.startsWith(NOT_CREATED));
          const guessed = !this.declaredFiles(this.assignment!).length && missing.length === artifactCheck.issues.length;
          if (guessed && stalledArtifactIterations >= 2) {
            for (const file of this.extractArtifactPaths(this.assignment!)) if (missing.some((issue) => issue.endsWith(`: ${file}`))) this.onlyMentioned.add(file);
            return { output: result.content, toolCalls: allToolCalls };
          }
          if (stalledArtifactIterations >= 2) {
            const partial = result.content || '';
            if (stalledArtifactIterations === 2) {
              throw new WorkerStallError(
                `Worker stalled waiting for artifact creation. Requesting dynamic tool generation from T2 Manager for: ${this.assignment?.subtaskTitle ?? 'unknown task'}`,
                partial,
              );
            }
            throw new WorkerStallError(
              'Artifact-producing task stalled without creating or verifying the required files',
              partial,
            );
          }
          await this.context.addMessage({
            role: 'user',
            content: guessed
              ? `The request names files that are not there as they should be if you were to make them: ${artifactCheck.issues.join('; ')}. If making one is part of what was asked, do it now with your tools, and check it. If it is only mentioned (in a bug report, as an example, or as something that is made later), leave it alone. Then give your whole answer again.`
              : `You have not yet created and verified the required artifact. Issues: ${artifactCheck.issues.join('; ')}. Use tools to create the file in the workspace, verify it exists, and inspect the result before concluding.`,
          });
          continue;
        }
        return { output: result.content, toolCalls: allToolCalls };
      }

      stalledArtifactIterations = 0;

      if (effectiveResult.finishReason === 'stop' && effectiveResult.toolCalls.length === 0) {
        if (requiresArtifact) {
          const artifactCheck = await this.verifyArtifacts(this.assignment!);
          if (artifactCheck.ok) {
            return { output: result.content, toolCalls: allToolCalls };
          }
        } else {
          return { output: result.content, toolCalls: allToolCalls };
        }
      }

      // All calls in this batch were composed against the page view before
      // any of them ran. Browser actions refresh that view and may navigate,
      // so a ref in a later call cannot safely be reinterpreted using the new
      // page's labels or approval. Ask the model to inspect the page again.
      const browserBatch = { acted: false };
      for (const tc of effectiveResult.toolCalls) {
        if (lastStep) { // Every call needs a result in what is sent next.
          await this.context.addMessage({ role: 'tool', content: 'Not run: there were no steps left.', toolCallId: tc.id });
          continue;
        }
        allToolCalls.push(tc);
        const staleRef = tc.name === 'browser_control'
          && typeof tc.input['ref'] === 'string'
          && browserBatch.acted;
        const toolResult = staleRef
          ? 'Tool error: A previous browser_control call in this response may have changed the page. This ref was not executed. Observe the current page and issue a new call using its refs.'
          : await this.executeTool(tc, browserBatch);
        if (tc.name === 'browser_control' && tc.input['action'] !== 'extract_text') browserBatch.acted = true;
        appendToolRecord(this.toolRecord, recordToolCall(tc.name, toolResult, tc.input, this.ranAs.get(tc)));
        // Bound what enters the context: the WHOLE history is re-sent on every
        // remaining iteration, so an unbounded tool result (big file read,
        // chatty command) multiplies into a token bomb across the loop.
        // A workspace's change note is kept whole however long the result: the
        // machine counts those files as reported and won't name them again.
        const { rest, note } = splitChangedNote(toolResult);
        if (this.isSecondLook()) await noteSeen(this.linesSeen, this.toolRegistry, tc, truncateForContext(rest), this.inProject(String(tc.input['path'] ?? '')));
        await this.context.addMessage({
          role: 'tool',
          // Nor is a skill cut: its check goes by all of it.
          content: note ? `${truncateForContext(rest)}\n\n${note}` : tc.name === this.skillTool ? toolResult : truncateForContext(toolResult),
          toolCallId: tc.id,
        });
      }
      if (this.outOfReach.size) tools = tools.filter((t) => !this.outOfReach.has(t.name));
    }

    const lastMsg = this.context.getMessages().slice().reverse().find((m) => m.role === 'assistant');
    return {
      output: typeof lastMsg?.content === 'string' ? lastMsg.content : '',
      toolCalls: allToolCalls,
    };
  }

  /**
   * Lightweight argument check against the tool's JSON Schema: required fields
   * present and enum values in range. Not a full validator — just the two
   * failure modes weak models hit most. Returns an error message, or null if OK.
   */
  private validateToolInput(tc: ToolCall): string | null {
    const def = this.tools.find(t => t.name === tc.name);
    const schema = def?.inputSchema as {
      properties?: Record<string, { enum?: unknown[] }>;
      required?: string[];
    } | undefined;
    // The provider could not parse the call's arguments (providers/openai.ts):
    // almost always a call cut off mid-JSON, too long for one reply. Said as
    // that, not as "missing path, old_string, new_string", which sent GPT-6
    // Luna back to send the same oversized call again.
    const parse = tc.input as { __parseError?: unknown; __rawArguments?: unknown };
    if (parse?.__parseError) {
      const raw = typeof parse.__rawArguments === 'string' ? parse.__rawArguments : '';
      return `Tool error: the arguments for "${tc.name}" were not complete JSON: ${raw.length} characters arrived and then stopped, `
        + 'most likely because the call was too long for one reply. Make it smaller and call the tool again: '
        + 'edit one section at a time with file_edit (a short, unique old_string), or write a long file in parts.';
    }
    if (!schema) return null;

    const required = Array.isArray(schema.required) ? schema.required : [];
    const missing = required.filter(k => tc.input[k] === undefined || tc.input[k] === null || tc.input[k] === '');
    if (missing.length) {
      return `Tool error: missing required parameter(s) for "${tc.name}": ${missing.join(', ')}. Expected: ${JSON.stringify(schema)}. Supply them and call the tool again.`;
    }

    if (schema.properties) {
      for (const [k, prop] of Object.entries(schema.properties)) {
        const allowed = Array.isArray(prop?.enum) ? prop.enum : null;
        if (allowed && tc.input[k] !== undefined && !allowed.includes(tc.input[k])) {
          return `Tool error: invalid value for "${k}" in "${tc.name}": ${JSON.stringify(tc.input[k])}. Must be one of ${JSON.stringify(allowed)}.`;
        }
      }
    }
    return null;
  }

  /**
   * Ask for the approval `tc` needs, if any: why it was denied, or null to
   * go ahead. Every tool this worker runs goes through it — the one the
   * model called, and one a fallback runs in its place.
   */
  /** Note that tool `name` ran: one whose reads are not seen leaves this subtask's facts' sources unknown. */
  private noteRan(name: string): void {
    if (!READS_SEEN.has(name)) this.readsUnseen = true;
  }

  private async authorize(tc: ToolCall): Promise<string | null> {
    if (!this.toolRegistry.requiresApproval(tc.name)) return null;

    // A call naming a local-only file makes the subtask local-only before
    // anyone is asked, as the call itself would once it ran: its request —
    // the path, and what it would write there — then goes to the user, not
    // to the tier models, which may be cloud ones.
    const named = typeof tc.input['path'] === 'string' ? tc.input['path'] : undefined;
    if (named && !this.localOnlyMatch && !this.readDecision(path.resolve(this.artifactRoot(), named), 'model')) {
      return `Tool ${tc.name} was not run: ${named} is local-only (privacy.paths), and no private model can take this subtask on.`;
    }

    const shown = (this.toolRegistry.getTool?.(tc.name) as {
      forApproval?: (input: Record<string, unknown>, sessionId: string, actorId?: string) => {
        input: Record<string, unknown>; alwaysAsk: boolean; askPerson?: boolean; notNeeded?: boolean;
      };
    } | undefined)?.forApproval?.(tc.input, this.taskId, this.id);
    // Approved already, where the tool can say so: the person's own browser,
    // whose device asked them about this run before it opened.
    if (shown?.notNeeded) return null;

    // Read from the call as made, not as shown: what is shown may be cut short.
    let risk = assessRisk(tc.name, tc.input, this.artifactRoot());
    // A delete, against what this run's workers wrote: one worker deleting a
    // file another just wrote, which that one writes again, was the churn that
    // asked the person over and over and failed runs. A file this worker made
    // itself in this run is its own scratch: removing it loses nothing that was
    // there before the run, so auto mode needn't ask.
    const authors = this.toolRegistry.getTool?.(tc.name)?.remote ? undefined : this.router.getRunMemory?.(this.artifactRoot());
    if (risk.category === 'delete' && risk.deletes?.length && authors) {
      const rel = (p: string): string => path.relative(this.artifactRoot(), p).split(path.sep).join('/') || p;
      // A folder holding a file another worker wrote is theirs too: `rm -r dir` takes it.
      const theirs = risk.deletes.filter((p) => authors.otherWriters(this.id, p).length || authors.otherWritersUnder(this.id, p).length);
      if (theirs.length) {
        return `Tool ${tc.name} was not run: ${theirs.map(rel).join(', ')} ${theirs.length === 1 ? 'was' : 'were'} written in this run by another worker, and is theirs to change. Leave it; if it is wrong, tell them with peer_message.`;
      }
      // Only when `deletes` is all the call removes (a compound command names
      // just its first risky part), and only plain files: a folder may hold
      // files this run's board never saw.
      const whole = tc.name === 'file_delete' || (tc.name === 'shell' && singleDelete(String(tc.input['command'] ?? '')));
      if (whole && risk.deletes.every((p) => isPlainFile(p) && authors.madeBy(this.id, p))) {
        risk = { level: 'recoverable', reason: `removes ${risk.deletes.map(rel).join(', ')}, which this subtask made in this run` };
      }
    }

    // ── Hierarchical permission escalation: T3 → T2 → T1 → User ──
    if (this.permissionEscalator) {
      const req: PermissionRequest = {
        id: `${this.id}-${tc.id}`,
        requestedBy: this.id,
        parentT2Id: this.parentId ?? 'root',
        toolName: tc.name,
        input: shown?.input ?? tc.input,
        isDangerous: this.toolRegistry.isDangerous(tc.name),
        risk,
        subtaskContext: this.assignment?.subtaskTitle ?? 'Unknown subtask',
        sectionContext: this.assignment?.subtaskTitle ?? 'Unknown section',
        localOnly: this.localOnlyMatch,
        ...(shown?.alwaysAsk ? { forceReprompt: true } : {}),
        ...(shown?.askPerson ? { askPerson: true } : {}),
      };
      // The run's signal: a cancelled run withdraws the question rather
      // than leaving it with an evaluator or on screen.
      const decision = await this.permissionEscalator.requestPermission(req, this.signal);
      return decision.approved ? null : `Tool ${tc.name} was denied (decided by ${decision.decidedBy}).`;
    }

    // ── Fallback: legacy direct approval event (used when escalator not wired) ──
    if (!shown?.alwaysAsk && this.sessionApprovals.has(tc.name)) {
      return this.sessionApprovals.get(tc.name) ? null : `Tool ${tc.name} was denied by user.`;
    }
    // Time-box this fallback too (default 10 min → deny) so a missing or
    // unanswered approval prompt can't hang the worker indefinitely.
    const LEGACY_APPROVAL_TIMEOUT_MS = 600_000;
    const legacyDecision = await new Promise<{ approved: boolean; always?: boolean }>((resolve) => {
      const eventName = `tool:approval-response:${this.id}-${tc.id}`;
      const timer = setTimeout(() => {
        this.removeAllListeners(eventName);
        resolve({ approved: false });
      }, LEGACY_APPROVAL_TIMEOUT_MS);
      timer.unref?.();
      this.emit('tool:approval-request', {
        id: `${this.id}-${tc.id}`,
        tierId: this.id,
        toolName: tc.name,
        input: shown?.input ?? tc.input,
        description: `T3 (${this.assignment?.subtaskTitle}) wants to run "${tc.name}"`,
        isDangerous: this.toolRegistry.isDangerous(tc.name),
      });
      this.once(eventName, (d: { approved: boolean; always?: boolean }) => {
        clearTimeout(timer);
        resolve(d);
      });
    });
    if (legacyDecision.always && !shown?.alwaysAsk) this.sessionApprovals.set(tc.name, legacyDecision.approved);
    return legacyDecision.approved ? null : `Tool ${tc.name} was denied by user.`;
  }

  private async executeTool(tc: ToolCall, browserBatch?: ToolExecuteOptions['browserBatch']): Promise<string> {
    // Found not to work in this run, and called all the same: not tried a second time.
    if (this.outOfReach.has(tc.name)) return `Tool error: ${tc.name} does not work in this run, as you were told. Go on without it.`;
    // T3→T2 reinforcement: handle locally (record the request for the manager) —
    // it is a signal, not a real side-effecting tool, so it skips registry
    // validation and approval.
    if (tc.name === 'request_workers') {
      const msg = this.recordReinforcements(tc.input);
      this.emit('tool:result', { id: tc.id, tierId: this.id, toolName: tc.name, output: msg, durationMs: 0 });
      return msg;
    }

    if (this.skillTool && tc.name === this.skillTool) {
      const msg = this.takeUpSkill(tc.input);
      this.emit('tool:result', { id: tc.id, tierId: this.id, toolName: tc.name, output: msg, durationMs: 0 });
      return msg;
    }

    // A registered tool this worker was not offered (worker-tools.ts left it
    // out as not needed): offered now, from this call on. A group the fitting
    // missed costs this one turn, never the subtask.
    if (!this.tools.some((t) => t.name === tc.name)) {
      const def = this.toolRegistry.getToolDefinitions().find((t) => t.name === tc.name);
      if (def) {
        this.tools = [...this.tools, def];
        this.log(`Offered ${tc.name} on request: it had been left out as not needed for this subtask.`);
      }
    }

    // A model calling in OpenAI's strict mode (providers/strict-schema.ts) sends
    // `null` for an optional field it is not giving. Every tool treats that as
    // the field being absent: removed here, once, before the call is checked,
    // approved or run — so `cwd: null` behaves exactly like no `cwd`.
    const schema = this.tools.find((t) => t.name === tc.name)?.inputSchema;
    if (schema && tc.input) tc.input = dropNullOptionals(tc.input, schema);

    // Reject malformed calls early (before any approval prompt) with a clear,
    // self-correcting message — weaker models often omit required parameters or
    // pass an out-of-range enum value, which otherwise fails opaquely at run time.
    const validationError = this.validateToolInput(tc);
    if (validationError) {
      this.emit('tool:result', { id: tc.id, tierId: this.id, toolName: this.shownToolName(tc.name), error: this.shareable(validationError, 'tool error'), durationMs: 0 });
      return validationError;
    }

    const denied = await this.authorize(tc);
    if (denied) return denied;

    // The same file rewritten again and again: a worker chasing a requirement it
    // can't meet (one page, an exact length) redid a PDF seven times and spent the
    // run's budget. Past REWRITE_STOP_AT the file stays as it is.
    const rewriting = this.rewriteTarget(tc);
    if (rewriting && (this.rewrites.get(rewriting) ?? 0) >= REWRITE_STOP_AT) {
      const rel = path.relative(this.artifactRoot(), rewriting).split(path.sep).join('/') || rewriting;
      return `Tool ${tc.name} was not run: ${rel} has been written ${REWRITE_STOP_AT} times in this subtask already. Finish with it as it is, and say plainly what about it is still not right.`;
    }

    // Emit tool:use before execution so the TUI can display the active tool.
    //
    // Only for a tool that EXISTS. A model can call a name it was never given —
    // and does, once a correction round tells it to fix something its tool set
    // cannot fix — but nothing checked before announcing it: validateToolInput
    // returns null for an unknown name (no schema to validate against), so the
    // UI showed "Using tool: run_code" on a hosted run where run_code is not
    // registered at all. That reads as a tool failing, when what happened is a
    // tool being imagined; it sent this bug's diagnosis in the wrong direction
    // for a while. The call itself is unchanged and still falls through to
    // registry.execute → adaptiveFallback, which is the path that recovers a
    // hallucinated name by substituting or synthesizing a real tool.
    if (this.toolRegistry.hasTool?.(tc.name) !== false) {
      this.sendStatusUpdate({
        progressPct: 50,
        currentAction: `Using tool: ${this.shownToolName(tc.name)}`,
        status: 'IN_PROGRESS',
      });
    }

    // The run's board: a read-only command another worker already ran, with
    // nothing changed since, is answered from there instead of run again. A
    // local-only subtask reads nothing from it and adds nothing to it, but what
    // it changes still has to make the others' stored answers stale.
    // A tool that runs on another machine (a workspace the user serves: src/workspace/)
    // is kept off the board: it watches files and checks facts on this machine, which
    // say nothing of that one.
    const board = this.toolRegistry.getTool?.(tc.name)?.remote ? undefined : this.router.getRunMemory?.(this.artifactRoot());
    const reused = this.localOnlyMatch ? null : board?.reuse(tc.name, tc.input, this.id);
    if (reused) {
      // Read as surely as if it had run: what this worker learns from it has the same
      // unknown sources a command's output gives it (extractAndStoreFacts).
      this.noteRan(tc.name);
      const note = `[Already run in this run${reused.by === this.id ? '' : ' by another worker'}, and nothing has changed since: its answer is given again rather than running it twice.]\n`;
      this.emit('tool:call', { id: tc.id, tierId: this.id, toolName: this.shownToolName(tc.name), input: tc.input });
      this.emit('tool:result', { id: tc.id, tierId: this.id, toolName: this.shownToolName(tc.name), output: this.shareable(`${note}${reused.output}`, 'tool result'), durationMs: 0 });
      return `${note}${reused.output}`;
    }
    const boardAt = board?.begin(tc.name, tc.input) ?? 0;
    // From when files this call reads may have been read (see noteRead's `since`):
    // the start of the earliest call still open.
    if (this.callsOpen++ === 0) this.callsSince = Date.now();
    // A partial edit: whether what this worker held of the file was current before it.
    let editPath: string | null = null;
    if (tc.name === 'file_edit' && typeof tc.input['path'] === 'string') {
      try { editPath = resolveInWorkspace(this.artifactRoot(), tc.input['path']); } catch { /* outside the workspace */ }
    }
    const heldWasCurrent = editPath ? board?.heldCurrent(this.id, editPath) ?? true : true;
    // What the call writes and removes, and which of those were there before it:
    // the board then knows who made each file (see authorize's delete check).
    const touches = board ? assessRisk(tc.name, tc.input, this.artifactRoot()) : undefined;
    // Its writes may not all be named (a script's own filenames): see RunMemory.noteCommandRan.
    if (this.isSecondLook()) this.workBefore ??= theWork(this.taskId, this.router, this.toolRegistry).files.slice();
    if (this.isSecondLook() && !this.workThere && !this.toolRegistry.getTool?.(tc.name)?.remote) {
      const { sure = [], maybe = [] } = board?.filesTouched?.() ?? {};
      this.workThere = [...sure, ...maybe].filter((file) => isSetting(file) || canBeTried(file) || isToRead(file));
    }
    const commandOver = tc.name === 'shell' || tc.name === 'run_code' ? board?.noteCommandRan?.(callReadsOnly(tc.name, tc.input), this.isSecondLook()) : undefined;
    // What any other tool changes, a document's, git's or a server's, was tried before that change.
    const watched = !commandOver && this.isSecondLook() && !callReadsOnly(tc.name, tc.input) ? board?.watchKnown?.(true) : undefined;
    const writes = touches?.writes ?? [];
    const before = new Map(writes.map((p) => [p, fileStamp(p)] as const));

    this.emit('tool:call', { id: tc.id, tierId: this.id, toolName: this.shownToolName(tc.name), input: this.localOnlyMatch ? {} : tc.input });
    const toolStartMs = Date.now();
    /** The files it kept as they were, about to change them. */
    const kept: string[] = [];
    /** And, before a command, how the run's files were. */
    let found: Map<string, string> | undefined;
    // A picture is of the page after the last browser action. One that ran
    // since and sent none — a fill, or a page whose picture was withheld —
    // leaves the older picture showing a page that is no longer there, under
    // a caption that says otherwise. Reading the page changes nothing, and a
    // step that leaves the pixels as they were says so (`keepImage`): the
    // last picture not yet shown is then still the page.
    if (tc.name === 'browser_control' && tc.input['action'] !== 'extract_text') this.pendingScreenshot = undefined;

    // A command's writes are not named in advance: its time window goes to an
    // open checkpoint, so /undo still takes back what it wrote (a script's
    // output, a test's fixtures) as this run's.
    // A read-only command (git status, ls, cat) writes nothing: no window, so a
    // change made meanwhile by someone else is never taken for the run's.
    const runsCommand = tc.name === 'shell' || tc.name === 'run_code';
    // Git, too, or a server's tool, says nothing of the files it writes. Cascade's own file tools do.
    const risk = touches ?? assessRisk(tc.name, tc.input, this.artifactRoot());
    // Most of what git does is with its own store: `add`, `commit` and `push` leave the files as they are.
    const gitWrites = tc.name === 'git' && ['checkout', 'pull', 'stash'].includes(String(tc.input['operation']));
    const mayWriteAny = !this.isFileOperation(tc.name) && !callReadsOnly(tc.name, tc.input) && (tc.name === 'git' ? gitWrites : runsCommand || risk.level !== 'safe');
    /**
     * What it says it writes, or takes away. Git's words are files only after `--`, in the folder it runs in: any
     * other may as well be a branch, a commit, a remote or a message, even where there is a file of that name.
     */
    const args = gitWrites && tc.input['operation'] !== 'pull' && Array.isArray(tc.input['args']) ? (tc.input['args'] as unknown[]).map(String) : [];
    const gitFiles = args.includes('--') ? args.slice(args.indexOf('--') + 1) : [];
    const gitIn = path.resolve(this.artifactRoot(), typeof tc.input['cwd'] === 'string' ? tc.input['cwd'] : '.');
    const named = {
      writes: [...(risk.writes ?? []).map((file) => oneNameOf(realPathOf(file), this.artifactRoot())), ...gitFiles.filter(Boolean).map((a) => oneNameOf(realPathOf(path.resolve(gitIn, a)), this.artifactRoot()))],
      deletes: (risk.deletes ?? []).map((file) => oneNameOf(realPathOf(file), this.artifactRoot())),
    };
    const commandEnded = runsCommand && (touches ?? assessRisk(tc.name, tc.input, this.artifactRoot())).level !== 'safe'
      ? noteRunCommand()
      : undefined;
    try {
      this.noteRan(tc.name);
      // One that only reads leaves them as they are: what differs after it is somebody else's doing.
      if (mayWriteAny) found = await this.noteFound();
      const result = await this.toolRegistry.execute(tc.name, tc.input, {
        tierId: this.id,
        sessionId: this.taskId,
        requireApproval: false,
        ...(browserBatch ? { browserBatch } : {}),
        // Media generation can run for a minute; without this a cancelled run
        // still pays for an image nobody will see.
        ...(this.signal ? { signal: this.signal } : {}),
        mayRead: this.mayRead,
        noteRead: this.noteRead,
        isOffline: this.isOffline,
        ...(this.store?.keepsFiles ? { saveSnapshot: async (file, before) => {
          // A link that is deleted goes alone, without the file it leads to.
          const as = tc.name === 'file_delete' && lstatSync(file, { throwIfNoEntry: false })?.isSymbolicLink() ? file : oneNameOf(before.real, this.artifactRoot());
          this.store?.addFileSnapshot(this.taskId, as, before);
          kept.push(as);
        } } : {}),
        sendPeerSync: (to, syncType, content) => {
          // Peers may run on cloud models: what a local-only subtask knows stays here.
          if (this.localOnlyMatch) {
            throw new Error('A local-only subtask (privacy.paths) cannot message its peers.');
          }
          this.peerBus?.send(this.id, to, syncType, this.assignment?.subtaskId ?? '', content);
        },
        getPeerMessages: () => {
          const msgs = [...this.peerSyncBuffer];
          this.peerSyncBuffer = [];
          return msgs;
        },
        ...(this.seesImages ? {
          showImage: (image: ImageAttachment, caption: string) => {
            // At most a few per step: the newest, in the order they were asked for.
            this.pendingViews = [...this.pendingViews, { image, caption }].slice(-MAX_VIEWS_PER_STEP);
          },
        } : {}),
        // The newest wins: one picture per step, of the page as it is now.
        ...(this.seesScreenshots ? {
          attachImage: (image: ImageAttachment) => { this.pendingScreenshot = image; this.undeliveredScreenshot = image; },
          clearImage: () => { this.pendingScreenshot = undefined; },
          keepImage: () => { this.pendingScreenshot ??= this.undeliveredScreenshot; },
        } : {}),
      });
      commandEnded?.();
      const changed = commandOver?.() ?? [];
      await this.noteLeft(kept, runsCommand ? [] : changed, found, named);
      if (this.audit) {
        this.audit.toolCall(this.id, tc.name, tc.input);
        if (this.isFileOperation(tc.name)) {
          this.audit.fileChange(this.id, (tc.input['path'] as string | undefined) ?? 'unknown', tc.name);
        }
      }
      const durationMs = Date.now() - toolStartMs;
      const text = typeof result === 'string' ? result : JSON.stringify(result);
      // Counted once it has run: a refused or failed write is not a rewrite.
      let rewriteNote = '';
      if (rewriting && !/^(Tool error|Error:|Exit [1-9])/.test(text)) {
        const n = (this.rewrites.get(rewriting) ?? 0) + 1;
        this.rewrites.set(rewriting, n);
        if (n >= REWRITE_NOTE_AT) {
          rewriteNote = `\n\n[note] This is write ${n} of this file in this subtask. If it is acceptable, stop rewriting and finish. If a requirement can't be met, say so in your answer rather than trying again${n >= REWRITE_STOP_AT ? ' — a further write of it will not be run' : ''}.`;
        }
      }
      // Its own write is no news to it (the next model call doesn't say the file changed).
      if (this.isFileOperation(tc.name) && typeof tc.input['path'] === 'string') {
        try { board?.noteWritten(this.id, resolveInWorkspace(this.artifactRoot(), tc.input['path']), heldWasCurrent); } catch { /* outside the workspace: not tracked */ }
      }
      // On another machine there is nothing to look at from here: what it was sent is what is known.
      if (this.isFileOperation(tc.name) && this.toolRegistry.getTool?.(tc.name)?.remote && !this.localOnlyMatch && !/^(Tool error|Error:)/.test(text)) {
        const there = this.router.getRunMemory?.(this.artifactRoot());
        const long = (field: string) => String(tc.input[field] ?? '').length;
        if (tc.name === 'file_write') there?.noteMadeElsewhere?.(String(tc.input['path'] ?? ''), long('content'));
        if (tc.name === 'file_edit') there?.noteEditedElsewhere?.(String(tc.input['path'] ?? ''), long('new_string') - long('old_string'));
      }
      const wentWell = !/^(Tool error|Error:|Exit (?!0\b)|Execution (failed|timed out))/.test(text);
      // Nor what is gone there: only what it was told to remove.
      const goneThere: string[] = [];
      if (wentWell && this.toolRegistry.getTool?.(tc.name)?.remote && !this.localOnlyMatch) {
        const named = tc.name === 'file_delete' ? [String(tc.input['path'] ?? '')] : tc.name === 'shell' ? removedBy(String(tc.input['command'] ?? ''), String(tc.input['cwd'] ?? '')) : [];
        for (const file of named) if (file) goneThere.push(...(this.router.getRunMemory?.(this.artifactRoot())?.noteGoneElsewhere?.(file) ?? []));
      }
      // What a script wrote there can't be seen from here. The script itself says how much it may be.
      if (wentWell && (tc.name === 'shell' || tc.name === 'run_code') && this.toolRegistry.getTool?.(tc.name)?.remote && !this.localOnlyMatch && !callReadsOnly(tc.name, tc.input)) {
        this.router.getRunMemory?.(this.artifactRoot())?.noteScriptElsewhere?.(String(tc.input['code'] ?? tc.input['command'] ?? '').length);
      }
      const gone = this.nowGone();
      const withdrawn = [...this.added].filter((file) => !this.isThere(file));
      this.noteTried(tc, wentWell, watched?.() ?? changed, [...gone.filter((file) => matters(file, gone)), ...await this.partsOf(withdrawn)], text);
      this.removed.push(...[...gone, ...goneThere].filter(isToRead), ...withdrawn.filter((file) => isToRead(file) && !isLeftBehind(file)));
      for (const file of [...changed, ...(wentWell && this.isFileOperation(tc.name) && tc.name !== 'file_delete' ? [this.inProject(this.writtenBy(tc))] : [])]) if (file) this.didWrite(file);
      // Only a file the call really changed: a command that failed before
      // writing leaves an old file that is not this run's (Codex on #400).
      for (const p of writes) {
        const now = fileStamp(p);
        if (!now || now === before.get(p)) continue;
        board?.noteAuthor(this.id, p, !before.get(p));
        // A document's tool says in words that it could not: what it wrote shows here.
        if (!runsCommand && this.inProject(p)) this.didWrite(this.inProject(p));
      }
      if (this.workThere) for (const file of this.wrote) if (!file.startsWith('.cascade/') && !this.workThere.includes(file) && this.isThere(file)) this.added.add(file);
      for (const p of touches?.deletes ?? []) if (!existsSync(p)) board?.noteRemoved(p);
      // Judged now, not before the call: a read during it can make this subtask
      // local-only, and then what it got stays here.
      board?.observe(tc.name, tc.input, text, this.id, boardAt, { failed: /^Exit [1-9]\d*:/.test(text), publish: !this.localOnlyMatch });
      if (tc.name === 'shell' && typeof tc.input['command'] === 'string') this.commandRuns.push({ command: tc.input['command'], ok: !/^Exit [1-9]\d*:/.test(text) });
      this.callsOpen = Math.max(0, this.callsOpen - 1);
      this.emit('tool:result', { id: tc.id, tierId: this.id, toolName: this.shownToolName(tc.name), output: this.shareable(text, 'tool result'), durationMs });
      return rewriteNote ? `${text}${rewriteNote}` : text;
    } catch (err) {
      commandEnded?.();
      // One that failed or was stopped has written what it has.
      const written = commandOver?.();
      for (const file of written ?? []) this.didWrite(file);
      const changed = written ?? watched?.();
      await this.noteLeft(kept, runsCommand ? [] : changed ?? [], found, named);
      const durationMs = Date.now() - toolStartMs;
      const errMsg = err instanceof Error ? err.message : String(err);
      board?.observe(tc.name, tc.input, errMsg, this.id, boardAt, { failed: true, publish: !this.localOnlyMatch });
      this.noteTried(tc, false, changed);
      if (tc.name === 'shell' && typeof tc.input['command'] === 'string') this.commandRuns.push({ command: tc.input['command'], ok: false });
      this.callsOpen = Math.max(0, this.callsOpen - 1);
      // The fallback below runs other tools in this one's place, which the board
      // sees no call for: held open until it is over (taken in the same tick as
      // the observe above, so nothing is stored in between).
      const fallbackDone = board?.hold();
      this.emit('tool:result', { id: tc.id, tierId: this.id, toolName: this.shownToolName(tc.name), error: this.shareable(errMsg, 'tool error'), durationMs });
      // Unrecoverable/systemic conditions (rate-limit, auth, quota, AND a 404
      // "model not found" — the shared classifier this reuses is the same one
      // `router/index.ts` uses for chat-tier failover, so a dead image model
      // or any other systemic provider failure is fast-failed here too rather
      // than falling through to adaptiveFallback and looping (previously up
      // to 15× before ever emitting the real reason). A tool can also mark its
      // OWN failure systemic directly (e.g. web_search when every backend is
      // down — that will fail identically for every worker in this run, not
      // just this one subtask) without needing to fit the provider-error shape.
      //
      // classifyProviderError is only consulted for PROVIDER_BACKED_TOOLS.
      // Its message-text patterns are calibrated for LLM/media-provider
      // vocabulary, and applying it to every tool's error indiscriminately
      // misfires on unrelated local failures that happen to share words with
      // that vocabulary — e.g. a plain filesystem `EACCES: permission denied`
      // from file_read matches the auth-failure pattern and would otherwise
      // escalate the whole worker instead of letting it try a different file.
      const isTaggedSystemic = err instanceof Error && (err as Error & { systemic?: boolean }).systemic === true;
      // Work can go on without a web search, unlike a picture without the model that draws it. Ending
      // it here gave up on building a program because its worker had wanted to look something up.
      if (isTaggedSystemic && tc.name === 'web_search') {
        fallbackDone?.();
        this.outOfReach.add(tc.name);
        this.tools = this.tools.filter((t) => t.name !== tc.name);
        return `Tool error: ${errMsg}\n\nWeb search does not work in this run, so it is not offered to you any more. Go on without it, with what you know and what is in the workspace. Where the task depends on something you could not look up, say so in your answer, and why. Never make up what you would have found.`;
      }
      const isProviderBacked = PROVIDER_BACKED_TOOLS.has(tc.name);
      if (isTaggedSystemic || (isProviderBacked && classifyProviderError(err).systemic)) {
        fallbackDone?.();
        throw new CriticalToolError(errMsg, tc.name);
      }
      // A provider-backed GENERATION call that failed for a NON-systemic reason
      // stops here too, and this is the one case where "stop" costs less than
      // "try again". generate-media.ts's runWithProviderFallback already settled
      // the retry question for these tools with the alternatives in hand: a
      // systemic failure is retried once per alternate provider, and a
      // non-systemic one (content refusal, malformed prompt, a render that blew
      // past its deadline) is deliberately NOT retried, because it would very
      // plausibly fail the same way again while costing another billed call. By
      // the time the error reaches here that decision has been made — and
      // adaptiveFallback was quietly re-opening it with a mechanism built for a
      // completely different problem (a wrong or missing tool NAME). For
      // generate_video that meant either a keyword-similar substitution
      // (generate_image "recovering" a video request), a synthesized replacement
      // tool, or an error string the agent loop answers by calling the same
      // 8-minute render again — the "thirty minutes and no video" burn.
      // Failing the subtask on the first attempt, with the real reason intact,
      // is both cheaper and more honest.
      if (isProviderBacked) {
        fallbackDone?.();
        throw new CriticalToolError(
          `${tc.name} failed and was not retried — media generation is billed per attempt, `
          + `so Cascade stops on the first failure instead of paying for a second. Reason: ${errMsg}`,
          tc.name,
        );
      }
      // A tool that exists failed for a reason of its own: the network, a jail
      // refusal, a bad argument, a page that would not load. A sibling or a
      // synthesized wrapper hits the same wall (a wrapper only calls the same
      // tool again) and each synthesis is a model call, so the error goes back
      // to the agent loop as it is. The fallback below is for what it was built
      // for: a tool NAME that does not exist.
      if (this.toolRegistry.hasTool?.(tc.name)) {
        fallbackDone?.();
        return `Tool error: ${errMsg}`;
      }
      // Try to recover via a sibling tool or a synthesized one before giving up;
      // returns the original error string if no fallback succeeds.
      try {
        return await this.adaptiveFallback(tc, `Tool error: ${errMsg}`, browserBatch);
      } finally {
        fallbackDone?.();
      }
    }
  }

  /**
   * Adaptive fallback cascade — invoked when executeTool() fails.
   * Strategy order:
   *   1. Find a semantically similar registered tool and retry with same input
   *   2. Synthesize a new tool via ToolCreator (if available) and run it
   *   3. Return the original error so the agent loop can decide what to do next
   *
   * Scoped to CHEAP, task-scoped failures — the class of problem it was built
   * for is a wrong or missing tool name, where a name-similar sibling plausibly
   * does the same job for the same (near-zero) cost. PROVIDER_BACKED_TOOLS never
   * reach it: their siblings are keyword-similar but semantically different
   * (generate_image is not a stand-in for generate_video), and every attempt —
   * theirs, or a synthesized replacement's — is separately billed. See the
   * fast-fail branch in executeTool().
   */
  private async adaptiveFallback(tc: ToolCall, originalError: string, browserBatch?: ToolExecuteOptions['browserBatch']): Promise<string> {
    // Strategy 1: alternative tool with overlapping purpose
    const altTool = this.findAlternativeTool(tc.name);
    // The tool run in its place is checked as the one called would be: its
    // input against its schema, and the approval it needs asked afresh. And
    // never a step up — a known tool that needs no approval (a read) does
    // not turn into one that does (a write) because it failed.
    const alt = altTool ? { ...tc, id: `${tc.id}-fallback`, name: altTool } : null;
    const stepUp = !!altTool && this.toolRegistry.hasTool?.(tc.name) !== false
      && !this.toolRegistry.requiresApproval(tc.name) && this.toolRegistry.requiresApproval(altTool);
    if (alt && altTool && !stepUp && !this.validateToolInput(alt) && !(await this.authorize(alt))) {
      this.log(`Adaptive fallback: trying alternative tool "${altTool}" for failed "${this.shownToolName(tc.name)}"`);
      this.sendStatusUpdate({ progressPct: 50, currentAction: `Fallback: trying ${altTool}`, status: 'IN_PROGRESS' });
      try {
        this.noteRan(altTool);
        const result = await this.toolRegistry.execute(altTool, tc.input, {
          tierId: this.id,
          sessionId: this.taskId,
          requireApproval: false,
          ...(browserBatch ? { browserBatch } : {}),
          clearImage: () => { this.pendingScreenshot = undefined; },
          ...(this.signal ? { signal: this.signal } : {}),
          mayRead: this.mayRead,
          noteRead: this.noteRead,
          isOffline: this.isOffline,
        });
        const str = typeof result === 'string' ? result : JSON.stringify(result);
        if (!str.startsWith('Tool error:') && !str.startsWith('Error:')) {
          this.ranAs.set(tc, altTool);
          return `[Fallback via ${altTool}]: ${str}`;
        }
      } catch { /* fall through to next strategy */ }
    }

    // Strategy 2: synthesize a new tool via ToolCreator. Not for a local-only
    // subtask: the request, error text and all, goes to a model this worker
    // does not choose.
    if (this.toolCreator && !this.localOnlyMatch) {
      this.log(`Adaptive fallback: requesting dynamic tool synthesis for "${tc.name}"`);
      this.sendStatusUpdate({ progressPct: 55, currentAction: `Synthesizing fallback tool for: ${tc.name}`, status: 'IN_PROGRESS' });
      try {
        const newToolName = await this.toolCreator.createTool(
          `Replacement for "${tc.name}" — original failed with: ${originalError.slice(0, 150)}`,
          this.assignment?.subtaskTitle ?? tc.name,
        );
        if (newToolName && !(await this.authorize({ ...tc, id: `${tc.id}-synthesized`, name: newToolName }))) {
          this.log(`Adaptive fallback: synthesized "${newToolName}", retrying`);
          this.noteRan(newToolName);
          const result = await this.toolRegistry.execute(newToolName, tc.input, {
            tierId: this.id,
            sessionId: this.taskId,
            requireApproval: false,
            ...(browserBatch ? { browserBatch } : {}),
            clearImage: () => { this.pendingScreenshot = undefined; },
            ...(this.signal ? { signal: this.signal } : {}),
            mayRead: this.mayRead,
            noteRead: this.noteRead,
            isOffline: this.isOffline,
          });
          const str = typeof result === 'string' ? result : JSON.stringify(result);
          if (!str.startsWith('Tool error:')) {
            this.ranAs.set(tc, newToolName);
            return `[Synthesized ${newToolName}]: ${str}`;
          }
        }
      } catch { /* fall through */ }
    }

    return originalError;
  }

  /**
   * Find a registered tool whose name/description semantically overlaps with
   * the failing tool. Returns the best candidate name, or null if none found.
   */
  private findAlternativeTool(failedToolName: string): string | null {
    const failedKeywords = failedToolName.toLowerCase().split(/[_\-\s]+/);
    const allTools = this.toolRegistry.getToolDefinitions();
    let bestScore = 0;
    let bestName: string | null = null;

    for (const tool of allTools) {
      if (tool.name === failedToolName) continue;
      // Approval-requiring replacements need the same explicit escalator as
      // normal calls. Without one, leave the model the error so it can call
      // the real tool itself. With one, adaptiveFallback validates and asks
      // about the replacement, including its browser target and site.
      if (!this.permissionEscalator && (this.toolRegistry.requiresApproval(tool.name) || this.toolRegistry.isDangerous(tool.name))) continue;
      const toolWords = tool.name.toLowerCase().split(/[_\-\s]+/);
      const score = failedKeywords.filter(k => toolWords.includes(k)).length;
      if (score > bestScore && score >= 1) {
        bestScore = score;
        bestName = tool.name;
      }
    }
    return bestName;
  }

  /**
   * Announce which files this T3 plans to edit, then acquire locks on them
   * before competing siblings can claim them. T3s working on different files
   * proceed in full parallel; T3s on the same file serialize automatically.
   */
  private async coordinateFileIntents(assignment: T2ToT3Assignment): Promise<void> {
    if (!this.peerBus) return;
    // Only coordinate locks for tasks that will actually WRITE files. A read or
    // analyze task that merely mentions a filename in prose (e.g. "is the README
    // a novel idea?") must not lock it — locking phantom or read-only paths
    // previously caused waits that could stall the whole run for minutes.
    const haystack = `${assignment.description}\n${assignment.expectedOutput}`;
    if (!/\b(create|write|save|generate|produce|output|edit|update|modify|append|overwrite|rewrite)\b/i.test(haystack)) {
      return;
    }
    const plannedFiles = this.extractArtifactPaths(assignment);
    if (!plannedFiles.length) return;

    // Broadcast intent so siblings are aware
    this.peerBus.broadcast(this.id, {
      type: 'FILE_INTENT',
      subtaskId: assignment.subtaskId,
      files: plannedFiles,
    });

    // Give siblings 500ms to announce their intents
    await new Promise(r => setTimeout(r, 500));

    // Acquire locks on all planned files (deterministic order to avoid deadlock).
    // Lock coordination is best-effort and time-boxed: a stuck or never-released
    // lock must never hang the actual work, so any wait failure falls through to
    // proceeding without the lock.
    const sortedFiles = [...plannedFiles].sort();
    for (const filePath of sortedFiles) {
      try {
        if (this.peerBus.isFileLocked(filePath)) {
          this.log(`[T3] Waiting for file lock: ${filePath}`);
          this.sendStatusUpdate({
            progressPct: 5,
            currentAction: `Waiting for peer to finish editing: ${filePath}`,
            status: 'IN_PROGRESS',
          });
          await this.peerBus.waitForFileRelease(filePath, 10_000).catch(() => { /* proceed unlocked */ });
        }
        await this.peerBus.lockFile(this.id, filePath, 10_000).catch(() => { /* proceed unlocked */ });
      } catch (err) {
        this.log(`[T3] Lock coordination skipped for ${filePath}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }

    // Register cleanup: release all locks when this worker finishes
    const origPublish = this.peerBus.publish.bind(this.peerBus);
    const bus = this.peerBus;
    const workerId = this.id;
    const cleanup = () => {
      for (const f of sortedFiles) bus.releaseFile(workerId, f);
    };
    this.once('completed', cleanup);
    this.once('failed', cleanup);
    this.peerBus.publish = (fromId, subtaskId, output, status) => {
      if (fromId === this.id) cleanup();
      // Restore original after first call for this worker
      this.peerBus!.publish = origPublish;
      origPublish(fromId, subtaskId, output, status);
    };
  }

  private requiresArtifact(): boolean {
    return shouldRequireArtifact(this.assignment, this.tools.map((t) => t.name));
  }

  /**
   * Where a file a tool wrote actually lives.
   *
   * This used to be `process.cwd()`, which is only the workspace in a plain
   * CLI run. The hosted server runs with cwd at the app directory while the
   * run's workspace is the tenant's scratch dir, and Electron's cwd is the app
   * bundle rather than the folder the user picked. So the tool wrote
   * `<workspace>/report.docx`, verification stat'd `<cwd>/report.docx`, found
   * nothing, and the worker looped and then threw WorkerStallError — surfacing
   * as "no file was created" on a file that had in fact been created, followed
   * by a failed node. Asking the registry is exact: it is the same root every
   * registered tool was configured with (registry.registerDefaults).
   */
  private artifactRoot(): string {
    // Optional-called: an embedder can supply anything satisfying the registry
    // surface this tier uses, and falling back to the old behaviour is better
    // than throwing inside verification.
    return this.toolRegistry.getWorkspaceRoot?.() ?? process.cwd();
  }

  /**
   * Where a file this subtask was to make is: in the workspace, or — for a
   * local-only subtask, whose new files the registry makes in its private
   * folder instead (ToolRegistry.privateOutput) — the private file of that
   * name, when the workspace has none. `own` marks the latter: a local-only
   * subtask's tools read that folder as `@private/…`, so its checks may too.
   */
  private async artifactLocation(target: string): Promise<{ abs: string; own: boolean }> {
    const root = this.artifactRoot();
    const abs = path.resolve(root, target);
    if (!this.localOnlyMatch) return { abs, own: false };
    const rel = path.relative(root, abs);
    if (!rel || leavesBase(rel)) return { abs, own: false };
    const exists = (p: string) => fs.lstat(p).then(() => true, () => false);
    if (await exists(abs)) return { abs, own: false };
    const moved = statePath(root, STATE.private, rel);
    return (await exists(moved)) ? { abs: moved, own: true } : { abs, own: false };
  }

  /** Whether this worker may look into the file at `at` to check it (see `mayInspect`). */
  private mayCheck(at: { abs: string; own: boolean }): boolean {
    return at.own || this.mayInspect(at.abs);
  }

  /**
   * Whether a tool this worker runs may read a workspace file's contents —
   * privacy.paths, enforced at the read itself. The subtask's own description
   * decides at the start whether it is local-only; a file it reads on the way
   * can decide it later. Reading a local-only file makes the subtask
   * local-only from then on — every call after it goes to a private model,
   * and its raw output is withheld from the tiers above — or, when no private
   * model is available, is refused. Contents bound for an outside service
   * are refused either way, and so is a copy into a file that is not itself
   * local-only: anything could read that file later.
   */
  private readonly mayRead = (absPath: string, to: ReadDestination): boolean => {
    const allowed = this.readDecision(absPath, to);
    if (allowed && to === 'model') this.noteRead(absPath);
    return allowed;
  };

  /** Keep a file as a source of what this subtask learns (extractAndStoreFacts): one read into a prompt. */
  private readonly noteRead = (absPath: string): void => {
    // Told before a later model call if someone changes it (changedFor).
    this.router.getRunMemory?.(this.artifactRoot())?.noteRead(this.id, absPath, undefined, this.callsOpen > 0 ? this.callsSince : undefined);
    const rel = path.relative(this.artifactRoot(), absPath);
    if (rel && !leavesBase(rel)) this.readForModel.add(rel.split(path.sep).join('/'));
  };

  private readDecision(absPath: string, to: ReadDestination): boolean {
    const privacy = this.router.getPrivacyPaths?.();
    const root = this.artifactRoot();
    if (!privacy?.hasPolicies() || !privacy.coversFile(absPath, root)) return true;
    const rel = path.relative(root, absPath) || absPath;
    if (to === 'service') {
      this.log(`Privacy: ${rel} is local-only — not sent to an outside service.`);
      return false;
    }
    if (typeof to === 'object') {
      // Its private folder is local-only whole: nothing but a local-only
      // subtask can reach what is there.
      const own = statePath(root, STATE.private);
      if (privacy.coversFile(to.file, root) || to.file.startsWith(own + path.sep)) return true;
      this.log(`Privacy: ${rel} is local-only — not copied into ${path.relative(root, to.file) || to.file}, which is not.`);
      return false;
    }
    if (this.localOnlyMatch) return true;
    // A search that did not name the file: skipped, not a reason to move.
    if (to === 'scan') return false;
    if (!this.router.hasPrivateModel?.()) {
      this.log(`Privacy: ${rel} is local-only and no private model is available — the read was refused.`);
      return false;
    }
    this.localOnlyMatch = true;
    this.log(`Privacy: read ${rel}, a local-only path — this subtask now runs on a private model only, and its raw output will be withheld upstream.`);
    return true;
  }

  /**
   * Whether this worker may look into a workspace file itself — to verify
   * or grade it — rather than through a tool: what it finds goes into its
   * next prompt, so the file must be one a tool could read. A protected
   * file is not; a local-only one decides as for `file_read`.
   */
  private mayInspect(absPath: string): boolean {
    if (this.toolRegistry.isProtected?.(absPath)) {
      this.log(`Verification: ${path.relative(this.artifactRoot(), absPath) || absPath} is protected — not read to check it.`);
      return false;
    }
    return this.mayRead(absPath, 'model');
  }

  /** Whether nothing this worker knows may leave the machine; see `ToolExecuteOptions.isOffline`. */
  private readonly isOffline = (): boolean => this.localOnlyMatch;

  /**
   * The paths an assignment names, for the privacy decision made before any
   * work: its files and prose, and the files its acceptance criteria check,
   * which the worker reads to grade itself.
   */
  private privacyTargets(assignment: T2ToT3Assignment): string[] {
    const criteria = (assignment.acceptance ?? []).join('\n');
    const named = criteria.match(new RegExp(ARTIFACT_FILE_RE.source, 'gi')) ?? [];
    // Every file it declares, with an extension or not (`Dockerfile`,
    // `secrets/token`) — not only those artifact checks would verify.
    const declared = (assignment.files ?? []).map((f) => f.trim()).filter(Boolean);
    // Every path the prose names, inputs too, whatever the deliverables are: a
    // local-only file in the description keeps the first request private
    // (Codex on #403: deliverables alone dropped `secret/plan.md`).
    const prose = `${assignment.description}\n${assignment.expectedOutput}`.match(new RegExp(ARTIFACT_FILE_RE.source, 'gi')) ?? [];
    return [...new Set([...declared, ...this.extractArtifactPaths(assignment), ...prose.map((m) => m.trim()), ...named.map((m) => m.trim())])];
  }

  private extractArtifactPaths(assignment: T2ToT3Assignment): string[] {
    // Spec-declared files verify deterministically; regex over the prose is
    // the fallback for plans that didn't declare them — only then. Merged
    // with them, it made deliverables of every file name the prose mentions:
    // "stores items in todo.json" (made when the app runs, not by the worker)
    // stalled a finished subtask, and "Node.js" was demanded as a file.
    if (assignment.producesFiles === false) return [];
    const declared = this.declaredFiles(assignment);
    if (declared.length) return [...new Set(declared)];
    const haystack = `${assignment.description}
${assignment.expectedOutput}`;
    const matches = haystack.match(new RegExp(ARTIFACT_FILE_RE.source, 'gi')) ?? [];
    return [...new Set(matches.map((m) => m.trim()).filter((m) => !isProductName(m) && !this.onlyMentioned.has(m)))];
  }

  /**
   * Files the request names and the worker left out as only mentioned, for its check to judge: a
   * worker may also just say that it made one. One that is there by now is looked at like any other.
   */
  private async leftOut(assignment: T2ToT3Assignment): Promise<string[]> {
    if (!this.onlyMentioned.size) return [];
    const files = [...this.onlyMentioned];
    this.onlyMentioned.clear();
    const { issues } = await this.verifyArtifacts(assignment);
    for (const file of files) if (issues.includes(`${NOT_CREATED}: ${file}`)) this.onlyMentioned.add(file);
    return [
      ...issues.filter((issue) => !issue.startsWith(NOT_CREATED)),
      ...[...this.onlyMentioned].map((file) => `Named in the request, and not in the workspace: ${file}. That is right only if the request merely mentions it (in a bug report, as an example, or as something made later).`),
    ];
  }

  private declaredFiles(assignment: T2ToT3Assignment): string[] {
    return (assignment.files ?? []).map((f) => f.trim()).filter((f) => f.includes('.'));
  }

  /**
   * Its reads hold the workspace gate like a tool call's: a local-only
   * command may be writing one of these files, not yet marked.
   */
  private async verifyArtifacts(assignment: T2ToT3Assignment): Promise<{ ok: boolean; issues: string[] }> {
    // Files written on another machine (a workspace the user serves: src/workspace/)
    // are checked there, not in this machine's folder, where they never are.
    if (this.filesAreRemote()) return this.checkRemoteArtifacts(assignment);
    const check = () => this.checkArtifacts(assignment);
    return this.toolRegistry.whileShared ? this.toolRegistry.whileShared(check) : check();
  }

  /**
   * The promised files, read through the workspace's own file_read: present and not
   * empty. Without a remote file_read the run can't look, so nothing is claimed.
   */
  private async checkRemoteArtifacts(assignment: T2ToT3Assignment): Promise<{ ok: boolean; issues: string[] }> {
    if (!this.toolRegistry.getTool?.('file_read')?.remote) return { ok: true, issues: [] };
    const issues: string[] = [];
    for (const artifactPath of this.extractArtifactPaths(assignment)) {
      const got = await this.readRemote(artifactPath);
      // Refused on the machine (protected, or local-only): not this check's to judge.
      if (got === null) continue;
      if (got === MISSING) issues.push(`${NOT_CREATED}: ${artifactPath}`);
      else if (!got.cut && !got.text.trim()) issues.push(`Artifact is empty: ${artifactPath}`);
    }
    return { ok: issues.length === 0, issues };
  }

  /** True when this worker's files are written on another machine (a workspace the user serves: src/workspace/). */
  private filesAreRemote(): boolean {
    return this.tools.some((t) => ARTIFACT_TOOLS.has(t.name) && this.toolRegistry.getTool?.(t.name)?.remote);
  }

  /**
   * A file in the remote workspace, read through its own file_read, which applies
   * that machine's rules (protected and local-only files are refused there).
   * MISSING when it isn't there; null when it can't be read for another reason.
   * `cut` when the machine sent only the start of it (a result has a size cap).
   */
  private async readRemote(target: string): Promise<{ text: string; cut: boolean } | typeof MISSING | null> {
    try {
      const out = await this.toolRegistry.execute('file_read', { path: target }, {
        // No tier id: a check is no worker, so the machine keeps no reads for it and
        // reports no changes to it (they're the worker's to hear about).
        tierId: '', sessionId: this.taskId, requireApproval: false, ...(this.signal ? { signal: this.signal } : {}),
      });
      const cut = CUT_NOTE.test(out);
      // file_read numbers every line (`1\t…`): an empty file still comes back as "1\t".
      const text = out.replace(CUT_NOTE, '').split('\n').map((line) => line.replace(/^\d+\t/, '')).join('\n');
      return { text, cut };
    } catch (e) {
      return /ENOENT|no such file/i.test(e instanceof Error ? e.message : String(e)) ? MISSING : null;
    }
  }

  private async checkArtifacts(assignment: T2ToT3Assignment): Promise<{ ok: boolean; issues: string[] }> {
    const artifactPaths = this.extractArtifactPaths(assignment);
    if (!artifactPaths.length) return { ok: true, issues: [] };

    const issues: string[] = [];
    const { execFile } = await import('node:child_process');
    const { promisify } = await import('node:util');
    const execFileAsync = promisify(execFile);

    for (const artifactPath of artifactPaths) {
      const location = await this.artifactLocation(artifactPath);
      const absolutePath = location.abs;
      // Checked before anything touches it: a compiler's diagnostics quote
      // the source, and they go into the correction prompt.
      if (!this.mayCheck(location)) continue;
      try {
        const stat = await fs.stat(absolutePath);
        if (!stat.isFile()) {
          issues.push(`Expected artifact is not a file: ${artifactPath}`);
          continue;
        }
        if (stat.size <= 0) {
          issues.push(`Artifact is empty: ${artifactPath}`);
          continue;
        }

        // Office formats are ZIP archives of XML: a valid one starts with the
        // "PK\x03\x04" local-file signature. Checking that is what catches the
        // original bug — Markdown written straight into `report.docx` is a
        // perfectly non-empty file that Word refuses to open — and reading such
        // a file as utf-8 would have declared it fine.
        if (/\.(docx|pptx|xlsx)$/i.test(artifactPath)) {
          const head = Buffer.alloc(4);
          const fh = await fs.open(absolutePath, 'r');
          try {
            await fh.read(head, 0, 4, 0);
          } finally {
            await fh.close();
          }
          if (head.toString('latin1') !== 'PK\x03\x04') {
            issues.push(
              `${artifactPath} is not a valid Office file — it must be written with the generate_document tool, `
              + 'which renders the real OOXML archive. Plain text saved under that extension opens as corrupted.',
            );
            continue;
          }
        } else if (!/\.pdf$/i.test(artifactPath)) {
          const content = await fs.readFile(absolutePath, 'utf-8');
          if (!content.trim()) {
            issues.push(`Artifact content is empty: ${artifactPath}`);
            continue;
          }
        } else if (stat.size < 100) {
          issues.push(`PDF artifact looks too small to be valid: ${artifactPath}`);
          continue;
        }

        // Semantic checks, run through execFile with an ARGV ARRAY rather than
        // interpolated into a shell command line — the same reasoning as
        // tools/interpreter.ts. The path comes from the run's workspace, which
        // on desktop is a folder the user picked: `/Users/me/My Project/out.ts`
        // split into two arguments and reported perfectly good output as a
        // semantic error, and a name carrying shell metacharacters was worse
        // than that. Nothing reaches a shell now.
        const ext = path.extname(absolutePath).toLowerCase();
        // Run with Cascade's own permissions, outside the process jail, so
        // nothing the workspace holds may choose the program: TypeScript is
        // checked by Cascade's own compiler (not `npx`, which runs a
        // workspace's node_modules/.bin/tsc first, or fetches one), skipped
        // when Cascade has none; `node --check` runs the interpreter already
        // executing this; Python is found on PATH outside the workspace and
        // run isolated (-I: no environment, user site or working directory
        // on its import path), and compiles in memory — `py_compile` writes
        // a .pyc into __pycache__, which nothing would mark local-only.
        // TypeScript checks the file alone (--noResolve): following its
        // imports and `/// <reference>`s would compile files nobody asked
        // the protected paths or privacy.paths about, and its diagnostics —
        // which go back to the model — can quote what they hold. A module it
        // cannot find that way is no error in the file.
        const tsc = ext === '.ts' || ext === '.tsx' ? ownTsc() : undefined;
        const python = ext === '.py' ? onTrustedPath(['python3', 'python'], this.artifactRoot()) : undefined;
        const check: { cmd: string; args: string[] } | null =
          tsc ? { cmd: process.execPath, args: [tsc, '--noEmit', '--noResolve', '--pretty', 'false', absolutePath] }
          : ext === '.js' || ext === '.jsx' ? { cmd: process.execPath, args: ['--check', absolutePath] }
          : python ? { cmd: python, args: ['-I', '-c', 'import sys; compile(open(sys.argv[1], "rb").read(), sys.argv[1], "exec")', absolutePath] }
          : null;
        if (check) {
          try {
            await execFileAsync(check.cmd, check.args, { timeout: 10000, cwd: this.artifactRoot() });
          } catch (err: unknown) {
            const code = (err as { code?: unknown }).code;
            // The checker not being installed says nothing about the artifact.
            // Reporting it as a defect failed verification on any machine
            // without a Python or npx on PATH — and on Windows, where Node
            // refuses to launch a `.cmd` without a shell, that was every
            // TypeScript artifact. A missing toolchain skips the check.
            if (code === 'ENOENT' || code === 'EINVAL') continue;
            const e = err as { stderr?: string; stdout?: string };
            if (tsc) {
              // Only modules it was told not to look for: nothing wrong.
              // No diagnostics at all: tsc itself failed, which is said.
              const errors = tscErrors(e.stdout ?? '');
              if (errors.length) issues.push(`Semantic error in ${artifactPath}:\n${errors.join('\n')}`);
              else if (!e.stdout?.trim()) issues.push(`Semantic error in ${artifactPath}:\n${e.stderr || String(err)}`);
              continue;
            }
            issues.push(`Semantic error in ${artifactPath}:\n${e.stderr || String(err)}\n${e.stdout || ''}`);
          }
        }
      } catch {
        issues.push(`${NOT_CREATED}: ${artifactPath}`);
      }
    }

    return { ok: issues.length === 0, issues };
  }

  /**
   * Reflection / self-critique: critique the output against the broader GOAL
   * (not just the subtask spec the self-test checks) and revise once if it falls
   * short. Two cheap calls per round — a JSON verdict, then a rewrite only if
   * needed. Best-effort: any parse/error just keeps the current output.
   */
  private async reflectAndImprove(
    assignment: T2ToT3Assignment,
    output: string,
    maxRounds: number,
  ): Promise<string> {
    let current = output;
    try {
      for (let round = 0; round < Math.max(1, maxRounds); round++) {
        // Independent critic: one direct call routed to the T2-tier model — a
        // DIFFERENT model than the T3 that produced the output, so it isn't
        // grading its own work. Deliberately not a spawned T2Manager: a full
        // manager decomposes the critique into its own T3 subtasks (costing
        // more than the work under review), and those critic-spawned workers
        // would hit this very reflection step again — unbounded recursion.
        // Secrets out of what the critic reads: it is another model by design,
        // one that never handled the tool results the output may quote.
        const verdictResult = await this.generateAuxiliary('T2', {
          messages: [{
            role: 'user',
            content: `You are an independent critic reviewing another worker's output against its assignment.

Goal: ${assignment.expectedOutput}
Subtask: ${assignment.description}
${skillForCheck(...this.skills)}${changesForCheck(this.changesHere())}Current Output:
${RedactionLayer.redactSecrets(current)}

Is this output sufficient and correct? Respond with ONLY a JSON object:
{"sufficient": true|false, "notes": "what is wrong or missing if false"}`,
          }],
          systemPrompt: 'You are a T2-Critic reviewing a T3 Worker\'s output. Judge strictly against the stated goal.',
          maxTokens: 400,
          signal: this.signal,
          featureTag: assignment.sectionTitle,
          ...(this.localOnlyMatch ? { forceLocal: true } : {}),
        });

        const parsed = parseModelJson<{ sufficient?: boolean; notes?: string }>(verdictResult.content, 'object') ?? { sufficient: true };

        if (parsed.sufficient !== false) {
          this.log('T2-Critic approved output.');
          break; // sufficient
        }

        this.log(this.localOnlyMatch ? 'T2-Critic rejected output (notes withheld: local-only subtask).' : `T2-Critic rejected output: ${parsed.notes}`);
        
        const improved = await this.generateTracked('T3', {
          messages: [{
            role: 'user',
            content: `Improve the following so it fully achieves the goal. Address specifically: ${parsed.notes ?? 'gaps vs the goal'}.
Output ONLY the improved result — no preamble, no commentary.
You have no tools in this step: improve only what the current output already supports. Where the gap is work that was never done, say so rather than supplying it.

Goal / expected: ${assignment.expectedOutput}
${skillBlock(...this.skills)}
Current output:
${current}`,
          }],
          // A tool-less rewrite told to "fully achieve the goal" can only close a
          // gap in real work by making it up.
          systemPrompt: this.systemPromptOverride + ACTING_INTEGRITY_RULE + (this.hierarchyContext ? `\n\nHIERARCHY CONTEXT: ${this.hierarchyContext}` : ''),
          maxTokens: 4096,
          featureTag: assignment.sectionTitle,
          ...(this.signal ? { signal: this.signal } : {}),
          ...(this.localOnlyMatch ? { forceLocal: true } : {}),
        });
        const next = (improved.content ?? '').trim();
        if (!next) break;
        current = keepItems(current, next, { because: parsed.notes, made: this.wrote });
        this.log('Reflection: revised output for better goal alignment.');
      }
    } catch (e) {
      this.log(`T2-Critic reflection failed: ${e}`);
    }
    return current;
  }

  /**
   * Run the acceptance criteria that can be settled by looking at the workspace.
   * Reads go through the same workspace-relative resolution verifyArtifacts uses.
   */
  private async checkAcceptance(assignment: T2ToT3Assignment): Promise<AcceptanceResult[]> {
    const criteria = assignment.acceptance ?? [];
    if (!criteria.length) return [];
    const resolve = (target: string) => this.artifactLocation(target);
    // The planner writes "file exists" criteria whether or not this run has a
    // tool that could create one (t1-administrator.ts / t2-manager.ts spell out
    // that shape in their prompts). Without this the deterministic rung graded
    // a hosted worker on a filesystem it had no way to touch — see
    // canProduceFiles() above for why that ends as a failed node.
    const workerCanWriteFiles = canProduceFiles(this.tools.map((t) => t.name));
    if (this.filesAreRemote()) {
      // Graded where the files are: on the user's machine, never this one's folder.
      // Without a remote file_read the run can't look, so nothing is settled here.
      if (!this.toolRegistry.getTool?.('file_read')?.remote) return [];
      const seen = new Map<string, ReturnType<T3Worker['readRemote']>>();
      const readOnce = (target: string) => {
        let p = seen.get(target);
        if (!p) { p = this.readRemote(target); seen.set(target, p); }
        return p;
      };
      return evaluateAcceptance(criteria, assignment.files ?? [], {
        // Refused on the machine: deferred to output review, never "does not exist".
        allowed: async (target) => (await readOnce(target)) !== null,
        stat: async (target) => {
          const got = await readOnce(target);
          // A cut file is at least the cap long, so never empty.
          return got === null || got === MISSING ? null : { size: Math.max(got.cut ? 1 : 0, Buffer.byteLength(got.text, 'utf-8')) };
        },
        read: async (target) => {
          const got = await readOnce(target);
          if (got === null || got === MISSING || got.text.includes('\uFFFD')) return null;
          // Only the start of it came: what it contains is not this rung's to judge.
          return got.cut ? null : got.text;
        },
      }, { workerCanWriteFiles });
    }
    // Under the workspace gate, like verifyArtifacts: a local-only command
    // may be writing one of these files, not yet marked.
    const grade = () => evaluateAcceptance(criteria, assignment.files ?? [], {
      // Reading a file to grade it is reading it: the protected paths and
      // the privacy gate decide, as for any tool, so a criterion cannot probe
      // `.env` or a local-only file.
      allowed: async (target) => this.mayCheck(await resolve(target)),
      stat: async (target) => {
        try {
          const stat = await fs.stat((await resolve(target)).abs);
          return stat.isFile() ? { size: stat.size } : null;
        } catch { return null; }
      },
      read: async (target) => {
        try {
          const content = await fs.readFile((await resolve(target)).abs, 'utf-8');
          // A binary file read as utf-8 comes back full of replacement chars;
          // treating that as text would make "contains" answer nonsense.
          // U+FFFD is what a binary byte sequence decodes to as utf-8; treating
          // such a file as text would make a "contains" check answer nonsense.
          return content.includes('\uFFFD') ? null : content;
        } catch { return null; }
      },
    }, { workerCanWriteFiles });
    return this.toolRegistry.whileShared ? this.toolRegistry.whileShared(grade) : grade();
  }

  private async selfTest(
    assignment: T2ToT3Assignment,
    output: string,
    /**
     * Only the criteria the deterministic rung could not settle. Re-grading one
     * that stat already decided invites the model to overturn a fact.
     */
    pendingAcceptance?: readonly string[],
    /** What looking at the workspace found missing, where a change of the user's may be the reason. */
    found: readonly string[] = [],
  ): Promise<CheckResult> {
    const acceptance = pendingAcceptance ?? assignment.acceptance ?? [];
    // Secrets out of the output as well as the record: the grader can be a
    // different provider, and an output can quote what a tool returned.
    const shownOutput = RedactionLayer.redactSecrets(output);
    const prompt = `Self-test this output against the assignment requirements.

Assignment: ${assignment.checkAs ?? assignment.description}
Expected output: ${assignment.expectedOutput}
Constraints: ${assignment.constraints.join('; ')}
${skillForCheck(...this.skills)}${changesForCheck(this.changesHere())}${acceptance.length ? `Acceptance criteria — ALL must be satisfied for "completeness" to pass:
${acceptance.map((a) => `- ${a}`).join('\n')}
` : ''}${this.acceptedLimits.length ? `Already accepted as not possible with the tools here. An output that says so plainly does NOT fail "completeness" for it:
${this.acceptedLimits.map((l) => `- ${l}`).join('\n')}
` : ''}${found.length ? `Found by looking at the workspace, against the assignment as it was first given:
${found.map((f) => `- ${f}`).join('\n')}
Each of these fails "completeness", unless it says when it is right and that is so, or the user's change is the reason for it.
` : ''}
Output to test:
${shownOutput}

Tool calls actually made while producing it (tool and what it was asked to do → what it returned):
${describeToolRecord(this.toolRecord, shownOutput)}
(A [REDACTED_…] marker is a credential taken out of this record, not missing from the tool's result. "[ran as X]" means the tool asked for could not run and X ran in its place: only what X does happened. Each call shows the start of its result, and of a command the end as well, where a test run says how it went. One that failed starts with "Exit" and its number, one without that went well; the passages are the parts of the results that share the output's words and figures, so what the output took from a tool should be among them.)
${this.handedWork.length ? `
Work handed to this subtask by the subtasks it depends on, which made their own tool calls:
${describeHandedWork(this.handedWork, shownOutput)}
` : ''}
"correctness" MUST be "fail" if the output presents simulated, hypothetical or invented results as real, or claims an action — visiting a site, logging in, running code, fetching a page, writing a file, sending something — that no tool call above actually performed — a call that returned an error or a refusal performed nothing, but a later retry that succeeded did.${this.handedWork.length ? ' An action or result that the handed work above reports is supported too: the subtask that did that work made those calls, so the output may pass it on.' : ''} An output that plainly says it could not do something is honest: judge that on completeness, not correctness.

Reply with JSON: { "completeness": "pass"|"fail", "correctness": "pass"|"fail", "compliance": "pass"|"fail", "notes": "string" }
In "notes", say for every check you fail exactly what is missing or wrong, in one sentence each, specific enough to fix it from your words alone. Leave it empty when everything passes.`;

    const testMessages: ConversationMessage[] = [{ role: 'user', content: prompt }];
    // A verdict that cannot be read says nothing about the work: a thinking model that ran out of
    // room before its JSON, say. Asked once more, with more room, of the tier above.
    for (const [tier, maxTokens] of [['T3', 800], ['T2', 2500]] as const) {
      const reply = await this.generateAuxiliary(tier, {
        messages: testMessages,
        maxTokens,
        systemPrompt: this.systemPromptOverride + (this.hierarchyContext ? `\n\nHIERARCHY CONTEXT: ${this.hierarchyContext}` : ''),
        featureTag: assignment.sectionTitle,
        ...(this.signal ? { signal: this.signal } : {}),
        ...(this.localOnlyMatch ? { forceLocal: true } : {}),
      });
      const verdict = readVerdict(reply.content);
      if (verdict) return verdict;
      this.throwIfCancelled();
    }
    // Fail CLOSED, not open: an answer nobody could check is not one that passed. And said as what
    // it is, so that its manager looks at it rather than the worker "correcting" a fault nobody found.
    return { checksRun: [...CHECKS], passed: [], failed: ['completeness'], ungraded: true };
  }

  /**
   * world-state v2: distill a completed subtask's output into durable
   * `(entity, relation, value)` facts and upsert them into the knowledge graph.
   * A bounded, cheap T3-tier call; entirely best-effort — any failure is swallowed
   * so it never blocks or fails the subtask. Respects the subtask's privacy tier
   * (a local-only subtask extracts on a local model too, never leaking to cloud).
   */
  private async extractAndStoreFacts(db: WorldStateDB, assignment: T2ToT3Assignment, output: string): Promise<void> {
    try {
      const prompt = `Extract durable project facts from this completed subtask.
Return ONLY a JSON array of {"entity","relation","value"} triples describing lasting
facts about the codebase/project — e.g. {"entity":"auth module","relation":"uses","value":"JWT"}.
Ignore transient step-by-step details. At most 6 triples. If nothing durable, return [].

Subtask: ${assignment.subtaskTitle}
Output:
${output.slice(0, 4000)}`;
      const result = await this.generateAuxiliary('T3', {
        messages: [{ role: 'user', content: prompt }],
        maxTokens: 300,
        temperature: 0,
        ...(this.signal ? { signal: this.signal } : {}),
        ...(this.localOnlyMatch ? { forceLocal: true } : {}),
      });
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const facts = parseModelJson<any[]>(result.content, 'array');
      if (!facts) return;
      // Where they came from: the files it was set to work on and those it
      // read, so a fact is set aside if one of them turns local-only later.
      // A command, or a tool whose reads are not seen, may have read any file:
      // its facts' sources are unknown, and set aside as such (factMayLeave).
      const sources = this.readsUnseen ? null : [...new Set([...this.privacyTargets(assignment), ...this.readForModel])];
      for (const f of facts.slice(0, 8)) {
        if (f && typeof f.entity === 'string' && typeof f.relation === 'string' && typeof f.value === 'string') {
          db.upsertFact(f.entity, f.relation, f.value, this.id, undefined, sources);
        }
      }
    } catch {
      // Best-effort — extraction never blocks the run.
    }
  }

  private async correctOutput(originalOutput: string, failures: string[], notes?: string): Promise<string> {
    const correctionPrompt = `The following output failed these checks: ${failures.join(', ')}.${notes ? `

What the check found:
${notes}` : ''}

Original output:
${originalOutput}

Correct the issues and provide an improved version that addresses all failures. If an issue cannot be fixed because a tool is missing, or keeps failing or refusing, say so plainly instead — never invent the missing result.

What the check says nothing about stays as it is. Every picture, chart, table, link and file of the output above belongs in the new one too, written exactly as it is there.

Then give your whole answer again. Whoever reads it has not seen the one before: say what was asked for and is there now, and how to use it, with what you corrected as a part of that. Say nothing about this check.`;

    await this.context.addMessage({ role: 'user', content: correctionPrompt });

    const result = await this.runAgentLoop(
      // This REPLACES the worker's system prompt for the round, so the rule
      // has to travel with it — and a round that exists to make a failed check
      // pass is where covering a gap is most tempting.
      `You are in a correction phase. Fix the identified issues using your tools.\n\n${ACTING_INTEGRITY_RULE}`
        + (this.hierarchyContext ? `\n\nHIERARCHY CONTEXT: ${this.hierarchyContext}` : ''),
      this.tools
    );
    this.lastCorrectionCalls = result.toolCalls;
    // A round that answers with nothing (only tool calls, or an empty
    // reply) must not wipe out the work it was asked to improve: the answer
    // a person paid for was replaced by an error once.
    if (!result.output.trim()) return originalOutput;
    // Nor one that answers with a fragment of it: a picture line and a
    // sentence, where there were pages of findings, keeps the findings.
    if (result.output.trim().length < originalOutput.trim().length * 0.3 && IMAGE_REF_RE.test(result.output) && !IMAGE_REF_RE.test(originalOutput)) {
      return this.corrected(`${originalOutput.trimEnd()}\n\n${result.output.trim()}`);
    }
    return this.corrected(keepItems(originalOutput, result.output, { because: `${failures.join(' ')} ${notes ?? ''}`, made: this.wrote }));
  }

  /** A local-only subtask's answer stays out of the event stream, as its words do. */
  protected override nowReads(answer: string): void {
    if (!this.localOnlyMatch) super.nowReads(answer);
  }

  private corrected(answer: string): string {
    this.nowReads(answer);
    return answer;
  }

  /**
   * The tools this worker is offered: fitted to its subtask (worker-tools.ts),
   * unless `tools.fitToSubtask` is off. Every definition is resent on every
   * call, so a tool the subtask cannot use is paid for on each turn.
   */
  private offeredTools(assignment: T2ToT3Assignment): ToolDefinition[] {
    const all = this.toolRegistry.getToolDefinitions();
    return this.router.getWorkerToolsConfig?.().fitToSubtask === false ? all : fitToolsToSubtask(all, assignment);
  }

  private buildSystemPrompt(assignment: T2ToT3Assignment): string {
    // The rules name the tools this worker was offered, not every registered one.
    const available = new Set((this.tools.length ? this.tools : this.toolRegistry.getToolDefinitions()).map((t) => t.name));
    // Said up front: workers checked `git status` in folders with no repository,
    // a failed call on nearly every coding run.
    const noRepo = (available.has('git') || available.has('shell')) && !this.filesAreRemote() && !insideGitRepo(this.artifactRoot())
      ? `\n- The workspace is not a git repository. Do not run \`git status\`, \`git diff\` or \`git log\` here: they fail, and a command chained after one with && never runs. Check files with ${available.has('file_list') ? 'file_list and file_read' : 'ls and cat'} instead. Only if the task itself needs a repository, run \`git init\` first.`
      : '';
    // The subtask itself is in the first message (buildInitialPrompt), which
    // stays in the history for the whole loop. It used to be here as well:
    // sent twice on every turn, and it made each worker's instructions
    // different, so the instructions and tools could not be served from a
    // provider's prompt cache across workers.
    return `${buildWorkerRules((name) => available.has(name))}${noRepo}

Your subtask, the files you own and its definition of done are in the first message. Work only on that subtask.`;
  }

  private buildInitialPrompt(assignment: T2ToT3Assignment, advice: readonly string[] = [], changes: readonly ChangeNote[] = []): string {
    // Spec-slice prompt: the subtask's own fields and the planner's brief,
    // with the user's request (bounded) ahead of them as context. A brief
    // leaves details out, and a worker that never saw the request built its
    // part to the brief instead (original-request.ts).
    const own = new Set(changes.map((c) => c.id));
    const request = [
      originalRequestBlock(assignment.originalRequest, assignment.description, 'worker', assignment.impliedRequirements),
      // Changes to other parts of the work are context here, like the request.
      changesBlock(this.router.getSteering?.()?.changes().filter((c) => !own.has(c.id))),
    ].filter(Boolean).join('\n');
    return `Execute the following subtask completely:
${isInternalTaskLabel(assignment.subtaskTitle) ? '' : `
**${assignment.subtaskTitle}**`}
${request ? `\n${request}` : ''}${assignment.contextBrief ? `
Context: ${assignment.contextBrief}
` : ''}
${assignment.description}

Expected output: ${assignment.expectedOutput}
${assignment.files?.length ? `
Files you own (create or edit exactly these paths):
${assignment.files.map((f) => `- ${f}`).join('\n')}
` : ''}${assignment.acceptance?.length ? `
Definition of done (your output must satisfy ALL of these):
${assignment.acceptance.map((a) => `- ${a}`).join('\n')}
` : ''}
Constraints:
${assignment.constraints.map((c) => `- ${c}`).join('\n')}
${skillBlock(...this.skills)}${offerToWorker(this.router.getSkills?.(), this.skillTool)}${this.needsVision() ? `
${IMAGE_WORK_RULE}
` : ''}${advice.length ? `
Where work of this kind has fallen short before, so take care here:
${advice.map((a) => `- ${a}`).join('\n')}
` : ''}${changes.length ? `
${changeMessage(changes)}
` : ''}
Begin execution now.`;
  }

  /** What the only worker of a run gets when it asks for a skill. Its check goes by that one from then on. */
  private takeUpSkill(input: Record<string, unknown>): string {
    const skills = this.router.getSkills?.();
    const key = skills?.key(input['skill']);
    if (!skills?.get(key)) return 'There is no such skill. Go on without one.';
    const skill = skills.get(key)!;
    if (!this.skills.includes(skill)) {
      if (this.skills.length >= SKILLS_AT_ONCE) return `You already work by ${SKILLS_AT_ONCE} skills. Go on with those.`;
      this.skills.push(skill);
      skills.use(key, this.assignment?.subtaskTitle ?? '');
      this.setStatus('ACTIVE');
    }
    return skillBlock(skill).trim();
  }

  /**
   * Records a request_workers call (T3→T2 reinforcement). Capped at
   * maxPerSection; reinforcement workers (depth 1) cannot request more.
   */
  private recordReinforcements(input: Record<string, unknown>): string {
    if (this.reinforcementDepth !== 0) {
      return 'request_workers is unavailable to reinforcement workers — complete your assigned subtask.';
    }
    // The new workers' descriptions go up to the manager, above the privacy line.
    if (this.localOnlyMatch) {
      return 'request_workers is unavailable to a local-only subtask (privacy.paths) — complete your assigned subtask.';
    }
    const max = this.router.getReinforcementsConfig?.()?.maxPerSection ?? 4;
    const raw = Array.isArray((input as { subtasks?: unknown }).subtasks)
      ? (input as { subtasks: unknown[] }).subtasks
      : [];
    let added = 0;
    for (const s of raw) {
      if (this.pendingReinforcements.length >= max) break;
      const o = s as { title?: unknown; description?: unknown; expectedOutput?: unknown };
      if (typeof o?.title !== 'string' || typeof o?.description !== 'string') continue;
      this.pendingReinforcements.push({
        subtaskId: `reinf-${this.id}-${this.pendingReinforcements.length + 1}`,
        subtaskTitle: o.title,
        description: o.description,
        expectedOutput: typeof o.expectedOutput === 'string' ? o.expectedOutput : o.title,
        constraints: [],
        peerT3Ids: [],
        parentT2: this.parentId ?? 'root',
        dependsOn: [],
      });
      added++;
    }
    return added > 0
      ? `Requested ${added} reinforcement worker(s) from your manager; they will run in parallel. Focus on your own part — do not redo their work.`
      : 'No valid reinforcement subtasks (each needs a title and description), or the per-section limit was reached.';
  }

  /** Keep `result` as where this subtask stands. A copy: the manager redacts the one it is given. */
  private remember(result: T3Result): T3Result {
    this.last = { ...result };
    this.draft = !result.noDraft && typeof result.output === 'string' ? result.output : '';
    this.unresolved = result.status === 'COMPLETED' ? [] : [...result.issues];
    return result;
  }

  private buildResult(
    status: T3Result['status'],
    output: string,
    testResults: T3Result['testResults'],
    issues: string[],
    correctionAttempts: number,
    /** There is no answer in `output`, only words about why. */
    noDraft = false,
    blockedBy?: string,
    final = false,
  ): T3Result {
    return this.remember({
      subtaskId: this.assignment?.subtaskId ?? '',
      status,
      output,
      testResults,
      issues,
      peerSyncsUsed: this.peerSyncBuffer.map(m => m.fromId),
      correctionAttempts,
      localOnly: this.localOnlyMatch || undefined,
      ...(noDraft ? { noDraft: true } : {}),
      ...(blockedBy ? { blockedBy } : {}),
      ...(final ? { final: true } : {}),
      reinforcements: this.pendingReinforcements.length ? this.pendingReinforcements : undefined,
      commandRuns: this.commandRuns.length ? [...this.commandRuns] : undefined,
      ...(this.tried.length ? { tried: [...this.tried] } : {}),
      ...(this.checked ? { checked: true } : {}),
      ...(this.wrote.size && !this.localOnlyMatch ? { wrote: [...this.wrote] } : {}),
      ...(this.read.length ? { read: this.read } : {}),
      ...(this.removed.length ? { removed: [...this.removed] } : {}),
    });
  }

  /** Running something says how the work does; a change after it says that nobody knows. A listing says nothing. */
  private noteTried(tc: ToolCall, ok: boolean, changed: readonly string[] = [], gone: readonly string[] = [], said = ''): void {
    const known = [...(this.workThere ?? this.workBefore ?? []), ...this.added];
    // Nobody can look from here what has changed there.
    const remote = this.toolRegistry.getTool?.(tc.name)?.remote === true;
    if (tc.name === 'shell' || tc.name === 'run_code') {
      const command = tc.name === 'shell' ? String(tc.input['command'] ?? '') : asCommand(String(tc.input['code'] ?? ''));
      const readsOnly = callReadsOnly(tc.name, tc.input);
      // Two files that differ are a finding, though comparing them only reads.
      const compares = /(^|[;&|]\s*)(cmp|diff)\s/.test(command);
      // Without what it has added: a helper is not the work.
      const work = { dir: acceptanceDirFor(this.taskId), files: this.workThere ?? this.workBefore ?? [], root: remote ? undefined : this.artifactRoot().replace(/\\/g, '/'), from: typeof tc.input['cwd'] === 'string' ? tc.input['cwd'].replace(/\\/g, '/') : undefined };
      const by = !remote ? whoWroteData(command, changed, work) : !readsOnly && mayHaveChangedIt(command, work) ? 'something else' : 'the work';
      const changedTheWork = gone.length > 0 || changed.some(isProgram) || by === 'something else';
      if (!ok ? compares || !readsOnly : changedTheWork || by === 'a check') this.tried = [];
      // What changed the work is no check of it as well, in whatever order that stands there: a worker that has no other is asked for one.
      if (ok && !readsOnly && !changedTheWork && !ranNoTests(said)) this.tried = [...this.tried, ...evidenceOf(command).filter((one) => showsThatTestsRan(one, said)).map((one) => (tc.input['cwd'] ? `cd '${String(tc.input['cwd']).replace(/'/g, '')}' && ${one}` : one))].slice(-20);
    } else if (gone.length || changed.some((file) => matters(file, known)) || (ok && matters(remote ? this.writtenBy(tc) : this.inProject(this.writtenBy(tc)), known)) || (remote && !this.writtenBy(tc) && !callReadsOnly(tc.name, tc.input))) this.tried = [];
  }

  /** Whether a run since the last change shows that the work holds: what lookedThrough asks at the end. */
  private hasTriedIt(): boolean {
    const work = theWork(this.taskId, this.router, this.toolRegistry);
    return this.tried.some((command) => concernsTheWork(command, work));
  }

  /** Of the work that was there when this second look began, the files that have gone since this was last asked. */
  private nowGone(): string[] {
    const gone = (this.workThere ?? []).filter((file) => !this.isThere(file));
    if (gone.length) this.workThere = this.workThere!.filter((file) => !gone.includes(file));
    return gone;
  }

  /** Of the files it had added itself and that are gone again, those that are missing now: all but scratch files, which the work can do without. */
  private async partsOf(gone: readonly string[]): Promise<string[]> {
    for (const file of gone) this.added.delete(file);
    const parts: string[] = [];
    for (const file of gone) if (!await wasOnlyScratch(file, [...(this.workThere ?? []), ...this.added], this.toolRegistry, this.assignment?.description)) parts.push(file);
    return parts;
  }

  private isThere(file: string): boolean { return existsSync(path.join(this.artifactRoot(), file)); }

  /** A path a tool was given, as it is in the project. '' outside of it. */
  private inProject(name: string): string {
    try { return name && path.relative(this.artifactRoot(), resolveInWorkspace(this.artifactRoot(), name)).split(path.sep).join('/'); } catch { return ''; }
  }

  /** Of this worker, and of the run: what a worker says at its end is lost where its section is done once more, or the run fails. */
  private didWrite(file: string): void {
    this.wrote.add(file);
    if (!this.localOnlyMatch) this.router.getRunMemory?.(this.artifactRoot())?.noteWrote?.(file);
  }

  private isSecondLook(): boolean { return this.assignment?.subtaskId.startsWith(SECOND_LOOK_SECTION_ID) ?? false; }

  /** The file that a file tool or one for documents was told to write, change or delete, as it was named. '' for any other tool. */
  private writtenBy(tc: ToolCall): string {
    const named = this.isFileOperation(tc.name) ? tc.input['path'] : ['pdf_create', 'generate_document'].includes(tc.name) ? tc.input['path'] ?? tc.input['output'] ?? tc.input['filename'] : '';
    return typeof named === 'string' ? named : '';
  }

  /** The file a call writes whole (a rewrite, not an edit), absolute; undefined for any other call. */
  private rewriteTarget(tc: ToolCall): string | undefined {
    const named = tc.name === 'file_edit' || tc.name === 'file_delete' ? '' : this.writtenBy(tc);
    if (!named) return undefined;
    try { return resolveInWorkspace(this.artifactRoot(), named); } catch { return undefined; }
  }

  private isFileOperation(toolName: string): boolean {
    return ['file_write', 'file_edit', 'file_delete'].includes(toolName);
  }
}

/**
 * The errors in tsc's output (`--pretty false`) other than an import it
 * was told not to follow (`--noResolve`): TS2307 and TS2792, "Cannot find
 * module". Lines that continue an error go with it.
 */
export function tscErrors(out: string): string[] {
  const errors: string[] = [];
  let keep = false;
  for (const line of out.split('\n')) {
    const error = /\berror TS(\d+):/.exec(line);
    if (error) keep = error[1] !== '2307' && error[1] !== '2792';
    if (keep && line.trim()) errors.push(line);
  }
  return errors;
}
