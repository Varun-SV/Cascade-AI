import { onTrustedPath } from '../../utils/trusted-exec.js';
import { describe, expect, it, vi } from 'vitest';
import type {
  ConversationMessage,
  GenerateResult,
  ImageAttachment,
  ModelInfo,
  PermissionDecision,
  PermissionRequest,
  T2ToT3Assignment,
  ToolCall,
  ToolDefinition,
} from '../../types.js';
import type { CascadeRouter } from '../router/index.js';
import { fitScreenshots, countScreenshots } from '../router/screenshots.js';
import type { ToolRegistry } from '../../tools/registry.js';
import { PeerBus } from '../peer/bus.js';
import { PermissionEscalator } from '../permissions/escalator.js';
import { T3Worker, MISSING_VISUAL_NOTE, buildWorkerRules, canProduceFiles, canProduceNonDiskDeliverables, hasFileWritingTool, missingVisualEvidence, shouldRequireArtifact, tscErrors, visualCallName } from './t3-worker.js';
import { ACTING_INTEGRITY_RULE } from './integrity.js';
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import { statePath, STATE } from '../../config/project-state.js';

function makeResult(
  content: string,
  toolCalls?: ToolCall[],
  finishReason: GenerateResult['finishReason'] = 'stop',
): GenerateResult {
  return {
    content,
    toolCalls,
    finishReason,
    usage: {
      inputTokens: 1,
      outputTokens: 1,
      totalTokens: 2,
      estimatedCostUsd: 0,
    },
  };
}

function makeAssignment(overrides: Partial<T2ToT3Assignment> = {}): T2ToT3Assignment {
  return {
    subtaskId: 'subtask-1',
    subtaskTitle: 'Write summary',
    description: 'Write a concise summary',
    expectedOutput: 'A complete summary',
    constraints: [],
    peerT3Ids: [],
    parentT2: 't2-1',
    ...overrides,
  };
}

function makeRouter(generateImpl: CascadeRouter['generate']): CascadeRouter {
  // runAgentLoop calls getModelForTier to decide native vs text tool-call mode
  return {
    generate: generateImpl,
    getModelForTier: () => undefined,
  } as unknown as CascadeRouter;
}

function makeToolRegistry(overrides: Partial<ToolRegistry> = {}): ToolRegistry {
  const toolDefinitions: ToolDefinition[] = [{
    name: 'file_write',
    description: 'Write a file',
    inputSchema: {},
  }];

  return {
    getToolDefinitions: () => toolDefinitions,
    requiresApproval: () => false,
    isDangerous: () => false,
    execute: vi.fn().mockResolvedValue('ok'),
    ...overrides,
  } as unknown as ToolRegistry;
}

describe('a finished worker gives up the browser', () => {
  // The lease that lets one worker hold the browser across navigate -> fill ->
  // click can only be ended by the worker itself. A timer cannot do it: the gap
  // between two steps is where the worker is at the LLM choosing its next call,
  // and that routinely runs longer than any timeout short enough to be useful.
  // So `execute` must signal on the way out, on EVERY path.
  it('releases on the success path, naming itself as the actor', async () => {
    const releaseActor = vi.fn();
    const registry = makeToolRegistry({
      getTool: (name: string) => (name === 'browser_control' ? { releaseActor } : undefined),
    } as unknown as Partial<ToolRegistry>);
    const router = makeRouter(['Final summary']);

    const worker = new T3Worker(router, registry, 't2-parent');
    await worker.execute(makeAssignment(), 'task-release');

    // `this.id`, not the task id: siblings share a task, so the task cannot say
    // WHICH worker finished, and releasing on it would free a lease another
    // sibling is still using.
    expect(releaseActor).toHaveBeenCalledWith(worker.id);
  });

  it('releases even when the worker throws', async () => {
    const releaseActor = vi.fn();
    const registry = makeToolRegistry({
      getTool: (name: string) => (name === 'browser_control' ? { releaseActor } : undefined),
    } as unknown as Partial<ToolRegistry>);
    const router = makeRouter(
      vi.fn(async () => { throw new Error('model exploded'); }) as unknown as CascadeRouter['generate'],
    );

    const worker = new T3Worker(router, registry, 't2-parent');
    await worker.execute(makeAssignment(), 'task-boom');

    expect(releaseActor, 'a worker that died holding the browser is the one that must not keep it')
      .toHaveBeenCalledWith(worker.id);
  });

  it('survives a registry that has no browser tool at all', async () => {
    // The CLI and hosted runs never register browser_control, and a registry
    // may not even implement getTool. This runs in a finally, so anything
    // thrown REPLACES the worker's result — it turned every completed subtask
    // into "this.toolRegistry.getTool is not a function".
    const router = makeRouter(['Final summary']);
    const worker = new T3Worker(router, makeToolRegistry(), 't2-parent');

    const result = await worker.execute(makeAssignment(), 'task-no-browser');
    // Asserted on the defect itself rather than on a status, which depends on
    // plenty of behaviour this test is not about. What must never happen is the
    // cleanup's own error surfacing as the worker's outcome.
    const seen = `${result.output} ${(result.issues ?? []).join(' ')}`;
    expect(seen, 'cleanup must not be able to fail the work').not.toMatch(/getTool/);
  });
});

describe('T3Worker', () => {
  it('executes a real approval + tool loop through the escalator', async () => {
    let loopCalls = 0;
    const router = makeRouter(vi.fn(async (_tier, options) => {
      const latest = options.messages[options.messages.length - 1];
      const content = typeof latest?.content === 'string' ? latest.content : '';

      if (content.startsWith('Self-test this output')) {
        return makeResult('{"completeness":"pass","correctness":"pass","compliance":"pass","notes":"ok"}');
      }

      loopCalls += 1;
      if (loopCalls === 1) {
        return makeResult('', [{
          id: 'tool-1',
          name: 'file_write',
          input: { path: 'summary.md', content: '# Summary' },
        }], 'tool_use');
      }

      return makeResult('Final summary');
    }));

    const execute = vi.fn().mockResolvedValue('wrote summary.md');
    const toolRegistry = makeToolRegistry({
      requiresApproval: () => true,
      isDangerous: () => true,
      execute,
    });

    const escalator = new PermissionEscalator();
    const requestPermission = vi
      .spyOn(escalator, 'requestPermission')
      .mockResolvedValue({
        requestId: 'req-1',
        approved: true,
        decidedBy: 'T2',
        always: true,
      } satisfies PermissionDecision);

    const worker = new T3Worker(router, toolRegistry, 't2-parent');
    worker.setPermissionEscalator(escalator);

    const run = new AbortController();
    const result = await worker.execute(makeAssignment(), 'task-1', run.signal);

    expect(result.status).toBe('COMPLETED');
    expect(result.output).toBe('Final summary');
    expect(requestPermission).toHaveBeenCalledOnce();
    // The run's signal goes with the question, so a cancelled run withdraws it.
    expect(requestPermission.mock.calls[0]?.[1]).toBe(run.signal);
    expect(requestPermission.mock.calls[0]?.[0]).toEqual(expect.objectContaining<Partial<PermissionRequest>>({
      parentT2Id: 't2-parent',
      toolName: 'file_write',
      subtaskContext: 'Write summary',
    }));
    expect(execute).toHaveBeenCalledOnce();
  });

  it('runs one independent T2-critic round: rejected output is revised, then accepted', async () => {
    const criticTiers: string[] = [];
    let verdicts = 0;

    const generate = vi.fn(async (tier: string, options: { messages: Array<{ content: unknown }> }) => {
      const latest = options.messages[options.messages.length - 1];
      const content = typeof latest?.content === 'string' ? latest.content : '';

      if (content.startsWith('Self-test this output')) {
        return makeResult('{"completeness":"pass","correctness":"pass","compliance":"pass","notes":"ok"}');
      }
      if (content.includes('independent critic')) {
        criticTiers.push(tier);
        verdicts += 1;
        // First (and only, maxRounds=1) verdict: reject so the revision path runs.
        return makeResult('{"sufficient": false, "notes": "misses the conclusion"}');
      }
      if (content.startsWith('Improve the following')) {
        return makeResult('Improved output');
      }
      return makeResult('Draft output');
    });

    const router = {
      generate,
      getModelForTier: () => undefined,
      getReflectionConfig: () => ({ enabled: true, maxRounds: 1 }),
    } as unknown as CascadeRouter;

    const worker = new T3Worker(router, makeToolRegistry(), 't2-parent');
    const result = await worker.execute(makeAssignment(), 'task-critic');

    expect(result.status).toBe('COMPLETED');
    expect(result.output).toBe('Improved output');
    expect(verdicts).toBe(1);
    // The critic must run on the T2 tier — a different model than the T3 that
    // produced the output — and must NOT spawn a manager hierarchy.
    expect(criticTiers).toEqual(['T2']);
  });

  it('delivers peer sync messages through the shared PeerBus', async () => {
    const router = makeRouter(vi.fn());
    const toolRegistry = makeToolRegistry();
    const bus = new PeerBus();

    const sender = new T3Worker(router, toolRegistry, 't2-parent');
    const receiver = new T3Worker(router, toolRegistry, 't2-parent');
    sender.setPeerBus(bus);
    receiver.setPeerBus(bus);

    const received = new Promise<{ fromId: string; content: unknown }>((resolve) => {
      receiver.once('peer-sync-received', resolve);
    });

    sender.sendToPeer(receiver.id, { ready: true });

    await expect(received).resolves.toEqual({
      fromId: sender.id,
      content: { ready: true },
    });
  });
});

describe('buildWorkerRules — tool-scoped guidance', () => {
  // The complete built-in tool set (registry.ts registerDefaults).
  const FULL = new Set([
    'shell', 'file_read', 'file_write', 'file_edit', 'file_delete', 'file_list',
    'git', 'github', 'image_analyze', 'pdf_create', 'run_code', 'peer_message',
    'web_search', 'glob', 'grep', 'web_fetch',
  ]);

  it('with the full tool set, renders every rule the registered tools warrant', () => {
    const out = buildWorkerRules((name) => FULL.has(name));
    expect(out).toBe(`You are a T3 Worker agent in the Cascade AI system. Your job is to execute a specific subtask completely and accurately.

Rules:
- Execute the subtask completely — do not stop partway through.
- Use tools when needed. Ask for approval only when the tool registry requires it.
- If the task asks for a file or artifact, you must actually create it in the workspace, verify that it exists, and inspect it before claiming success.
- Use the "web_search" tool to find current information, documentation, news, or general web data.
- Use the "pdf_create" tool for PDF requests.
- No image-generation model is available on this run, so there is NO tool that can draw a picture. Do not emit a Markdown image reference, a bracketed placeholder such as [image: a cat], or any claim that an illustration is included. If the request needs a data visualization use a \`\`\`chart: block, which needs no image model; otherwise describe the visual in words and say plainly that no image could be generated.
- Use the "run_code" tool for data processing, archives, and file formats not covered by a dedicated tool. Do NOT use it to build a PDF — "pdf_create" does that. It removes its own script afterwards.
- Do not delete files to tidy up. Never delete or overwrite a file another worker wrote in this run: if it is wrong, tell them with "peer_message". Remove only a scratch file you made yourself in this subtask, and only if it would otherwise be mistaken for a deliverable.
- If you are not making meaningful progress, stop and escalate rather than looping or padding the response.
${ACTING_INTEGRITY_RULE}
- Use the "peer_message" tool to communicate with other T3 workers if your tasks have dependencies or shared state. You can send updates or wait for signals.
- Only use tools directly relevant to THIS subtask. Do not reach for an unrelated connected-service action (e.g. creating, deleting, or modifying a repository, issue, or PR; sending a message) unless the subtask explicitly calls for it.
- Return structured output that directly addresses the expected output specification.`);
  });

  it('with a web-only cloud tool set, omits guidance for tools that do not exist', () => {
    const out = buildWorkerRules((name) => new Set(['web_search', 'web_fetch']).has(name));
    // The one enabled tool is still described…
    expect(out).toContain('- Use the "web_search" tool');
    // …and the absent tools are NOT mentioned, so the model never wastes a
    // turn calling a tool that isn't registered.
    expect(out).not.toContain('run_code');
    expect(out).not.toContain('pdf_create');
    expect(out).not.toContain('peer_message');
    expect(out).not.toContain('If the task asks for a file or artifact');
    // A web tool exists, so the generic "use tools" line is still present.
    expect(out).toContain('- Use tools when needed.');
  });

  it('with generate_image registered, requires a real generated image over a text placeholder', () => {
    const out = buildWorkerRules((name) => new Set([...FULL, 'generate_image']).has(name));
    // The tool must be named — otherwise the model narrates the picture instead
    // of drawing one, which is exactly the "[image: …]" placeholder bug.
    expect(out).toContain('you MUST call the "generate_image" tool');
    // …and naming the tool is not enough: it also has to be told how to
    // reference the result, or it generates an image and then never embeds it.
    expect(out).toContain('![description](location)');
    expect(out).toContain('exactly the string the tool reported back');
    expect(out).toContain('[image: a cat]');
  });

  it('with find_image, sends real things to real pictures and keeps generate_image for illustrations', () => {
    const out = buildWorkerRules((name) => new Set([...FULL, 'generate_image', 'find_image', 'annotate_image']).has(name));
    expect(out).toContain('Pictures of real things');
    expect(out).toContain('call "find_image" (free)');
    expect(out).toContain('action "capture"');
    expect(out).toContain('keep the italic caption line');
    expect(out).toContain('"find_image" (or a browser capture) for a real thing, "generate_image" for an illustration');
    // Without find_image, the old wording stands and find_image is not named.
    const without = buildWorkerRules((name) => new Set([...FULL, 'generate_image']).has(name));
    expect(without).not.toContain('find_image');
  });

  it('with find_image but no image model, does not say no picture can be had', () => {
    const out = buildWorkerRules((name) => new Set([...FULL, 'find_image', 'generate_document']).has(name));
    expect(out).not.toContain('there is NO tool that can draw a picture');
    expect(out).toContain('call "find_image" (free)');
  });

  it('scopes the image instruction to PowerPoint/Word — the only exporters that actually embed one', () => {
    // Regression: an unconditional "call generate_image for any deliverable"
    // instruction also fires for a PDF request, but the PDF exporter
    // (renderPdf) flattens a Markdown image reference to caption text same as
    // the original bug — the model would pay for an image nobody ever sees.
    const out = buildWorkerRules((name) => new Set([...FULL, 'generate_image']).has(name));
    expect(out).toContain('slide deck (PowerPoint) or Word document');
    expect(out).toMatch(/PDF.*do NOT call "generate_image"/);
  });

  it('excludes data-driven charts from the generate_image mandate — image models cannot guarantee exact values', () => {
    // Routing a quantitative chart (exact axes/numbers) through a generative
    // image model risks a plausible-looking but numerically wrong picture. Only
    // decorative visuals go through generate_image; data-driven ones now have a
    // REAL alternative (a chart: block) rather than the flat table that used to
    // be the only fallback.
    const out = buildWorkerRules((name) => new Set([...FULL, 'generate_image']).has(name));
    expect(out).toMatch(/do NOT use "generate_image".*chart.*exact data/i);
    expect(out).toContain('emit a ```chart: block instead');
    expect(out).not.toContain('render that data as a Markdown table instead');
  });

  it('without generate_image, says so out loud instead of leaving the model to guess', () => {
    // The other half of the "images only worked once" report: generate_image
    // exists only when an OpenAI or Gemini key is configured, and a model that
    // is not told writes "[illustration of a cat]" and moves on.
    const out = buildWorkerRules((name) => FULL.has(name));
    // Never name a tool that was not registered — that just burns a turn on
    // tool-not-found.
    expect(out).not.toContain('"generate_image"');
    expect(out).not.toContain('![description](location)');
    expect(out).toContain('No image-generation model is available on this run');
    expect(out).toContain('chart: block, which needs no image model');
  });

  it('omits the image-absence notice for a worker that could not produce a document anyway', () => {
    // A hosted pure-chat run has no deliverable to put a picture in, so the
    // notice would be noise.
    const out = buildWorkerRules((name) => new Set(['web_search', 'web_fetch']).has(name));
    expect(out).not.toContain('No image-generation model is available');
  });

  it('with generate_document registered, forbids file_write for Office formats', () => {
    // The original bug: file_write does exactly what it promises — writes the
    // model's characters verbatim — so `report.docx` held Markdown and Word
    // reported it corrupted. Naming the prohibition matters as much as naming
    // the tool, because the model already has a file_write habit.
    const out = buildWorkerRules((name) => new Set([...FULL, 'generate_document']).has(name));
    expect(out).toContain('you MUST call the "generate_document" tool and NEVER "file_write"');
    expect(out).toContain('ZIP archives of XML');
    expect(out).toContain('Markdown slides separated by --- rules for .pptx');
    // …and run_code must stop competing for the same formats.
    expect(out).toContain('Do NOT use it to build a .docx, .pptx or .xlsx');
  });

  it('teaches the chart: convention wherever a document can be rendered', () => {
    const out = buildWorkerRules((name) => new Set([...FULL, 'generate_document']).has(name));
    expect(out).toContain('```chart:bar');
    expect(out).toContain('chart:line');
    expect(out).toContain('chart:pie');
    expect(out).toContain('REAL, editable chart');
    expect(out).toContain('Never write prose describing a chart in place of emitting one');
  });

  it('omits the chart convention when nothing can render a document', () => {
    const out = buildWorkerRules((name) => FULL.has(name));
    expect(out).not.toContain('```chart:bar');
    expect(out).not.toContain('generate_document');
  });

  it('with NO tools registered (hosted pure-chat), drops all tool guidance', () => {
    const out = buildWorkerRules(() => false);
    // The model has zero tools — never tell it to reach for one, so it can't
    // waste turns hallucinating tool calls against an empty registry.
    expect(out).not.toContain('- Use tools when needed.');
    expect(out).not.toContain('web_search');
    expect(out).not.toContain('run_code');
    expect(out).not.toContain('pdf_create');
    expect(out).not.toContain('peer_message');
    expect(out).not.toContain('If the task asks for a file or artifact');
    // Non-tool execution guidance still renders.
    expect(out).toContain('- Execute the subtask completely');
    expect(out).toContain('- Return structured output');
  });

  it('with generate_video registered, requires the actual tool call, not a script standing in for it', () => {
    // Live-reported bug: "it just keeps on writing scripts, directing and etc,
    // but the video never gets generated". The worker had an explicit MUST-call
    // rule for images and none for video, and generate_video was not even in
    // KNOWN_TOOLS — so a "generate the video" subtask was answered in prose.
    const out = buildWorkerRules((name) => new Set([...FULL, 'generate_video']).has(name));
    expect(out).toContain('you MUST call the "generate_video" tool');
    expect(out).toContain('that call IS the deliverable');
    // Naming the tool is not enough — the placeholder shapes have to be named
    // too, exactly as the image rule names "[image: a cat]".
    expect(out).toContain('[video: a cat skating]');
    expect(out).toMatch(/NEVER deliver the video as prose, a script, a storyboard/);
    // How to report the result, so a generated clip is not orphaned.
    expect(out).toContain('[description](location)');
    // Cost control: one call, and a failure is reported rather than re-run.
    expect(out).toContain('Call it exactly ONCE');
    expect(out).toMatch(/do NOT call it again/);
  });

  it('without generate_video (no video model configured), omits the video guidance entirely', () => {
    const out = buildWorkerRules((name) => new Set([...FULL, 'generate_image']).has(name));
    expect(out).not.toContain('generate_video');
    expect(out).not.toContain('[video: a cat skating]');
  });

  it('counts every media tool as a tool, so a media-only run still gets tool guidance', () => {
    // KNOWN_TOOLS decides whether ANY tool guidance renders. It listed
    // generate_image only, so a worker whose sole tools were generate_video /
    // generate_speech / transcribe_audio counted as "no tools registered" and
    // was told nothing about using tools at all.
    for (const tool of ['generate_video', 'generate_speech', 'transcribe_audio']) {
      const out = buildWorkerRules((name) => name === tool);
      expect(out, `${tool} alone should still enable tool guidance`).toContain('- Use tools when needed.');
    }
  });
});

describe('T3Worker — text-tool lean prompts (v0.15.0)', () => {
  it('sends the FULL text-tool contract once, then only a terse reminder', async () => {
    const sysPrompts: string[] = [];
    let calls = 0;
    const router = {
      generate: vi.fn(async (_tier: string, options: { messages: Array<{ content?: unknown }>; systemPrompt?: string }) => {
        const latest = options.messages[options.messages.length - 1];
        const content = typeof latest?.content === 'string' ? latest.content : '';
        if (content.startsWith('Self-test this output')) {
          return makeResult('{"completeness":"pass","correctness":"pass","compliance":"pass","notes":"ok"}');
        }
        sysPrompts.push(String(options.systemPrompt ?? ''));
        calls += 1;
        if (calls === 1) {
          // Text-format tool call — no native toolCalls field.
          return makeResult('<tool_call>{"name":"file_write","input":{"path":"a.md","content":"x"}}</tool_call>');
        }
        return makeResult('Final answer');
      }),
      // A model WITHOUT native tool support triggers the text-tool path.
      getModelForTier: () => ({ id: 'local-x', provider: 'ollama', supportsToolUse: false }),
    } as unknown as CascadeRouter;

    const worker = new T3Worker(router, makeToolRegistry(), 't2-parent');
    const result = await worker.execute(makeAssignment(), 'task-lean');

    expect(result.status).toBe('COMPLETED');
    expect(sysPrompts.length).toBeGreaterThanOrEqual(2);
    expect(sysPrompts[0]).toContain('TOOL USE INSTRUCTIONS');   // full contract, turn 1
    expect(sysPrompts[1]).toContain('TOOL USE REMINDER');       // terse afterwards
    expect(sysPrompts[1]).not.toContain('TOOL USE INSTRUCTIONS');
    expect(sysPrompts[1]).toContain('file_write');              // tool names still listed
  });
});

describe('a model that lists native tools but writes its calls as text', () => {
  it('runs the call, switches the model to the text format, and tells the router', async () => {
    const seen: Array<{ tools: unknown; system: string }> = [];
    let calls = 0;
    const useTextTools = vi.fn();
    const execute = vi.fn().mockResolvedValue('written');
    const router = {
      generate: vi.fn(async (_tier: string, options: { messages: Array<{ content?: unknown }>; systemPrompt?: string; tools?: unknown }) => {
        const latest = options.messages[options.messages.length - 1];
        const content = typeof latest?.content === 'string' ? latest.content : '';
        if (content.startsWith('Self-test this output')) {
          return makeResult('{"completeness":"pass","correctness":"pass","compliance":"pass","notes":"ok"}');
        }
        seen.push({ tools: options.tools, system: String(options.systemPrompt ?? '') });
        calls += 1;
        if (calls === 1) {
          return { ...makeResult('<tool_call>{"name":"file_write","input":{"path":"a.md","content":"x"}}</tool_call>'), servedBy: { provider: 'openai-compatible', id: 'qwen-local' } };
        }
        return makeResult('Final answer');
      }),
      getModelForTier: () => ({ id: 'qwen-local', provider: 'openai-compatible', supportsToolUse: true }),
      useTextTools,
    } as unknown as CascadeRouter;

    const worker = new T3Worker(router, makeToolRegistry({ execute }), 't2-parent');
    const result = await worker.execute(makeAssignment(), 'task-stray');

    expect(result.status).toBe('COMPLETED');
    expect(execute).toHaveBeenCalledWith('file_write', { path: 'a.md', content: 'x' }, expect.anything());
    expect(useTextTools).toHaveBeenCalledWith({ provider: 'openai-compatible', id: 'qwen-local' });
    expect(seen[0]!.tools).toBeDefined();                       // native tools, first call
    expect(seen[1]!.tools).toBeUndefined();                     // then the text format
    expect(seen[1]!.system).toContain('TOOL USE INSTRUCTIONS');
  });

  it('takes a final answer that only mentions a call for the answer', async () => {
    const useTextTools = vi.fn();
    const router = {
      generate: vi.fn(async (_tier: string, options: { messages: Array<{ content?: unknown }> }) => {
        const latest = options.messages[options.messages.length - 1];
        const content = typeof latest?.content === 'string' ? latest.content : '';
        if (content.startsWith('Self-test this output')) {
          return makeResult('{"completeness":"pass","correctness":"pass","compliance":"pass","notes":"ok"}');
        }
        return makeResult('Send {"name": "file_write", "input": {"path": "a"}} to write a file.');
      }),
      getModelForTier: () => ({ id: 'gpt-x', provider: 'openai', supportsToolUse: true }),
      useTextTools,
    } as unknown as CascadeRouter;

    const worker = new T3Worker(router, makeToolRegistry(), 't2-parent');
    const result = await worker.execute(makeAssignment(), 'task-mention');

    expect(result.status).toBe('COMPLETED');
    expect(useTextTools).not.toHaveBeenCalled();
  });
});

describe('a model whose chat template cannot render the tool list', () => {
  const TEMPLATE_ERR = '500 While executing If at line 13, column 13 in source: ...am_spec.type == "array" -%} {%- if param_spec[\'items\'] -%} ... ^ Error: Function is not a bool value';

  function harness(failure: unknown) {
    const seen: Array<{ tools: unknown; system: string }> = [];
    const useTextTools = vi.fn();
    const router = {
      generate: vi.fn(async (_tier: string, options: { messages: Array<{ content?: unknown }>; systemPrompt?: string; tools?: unknown }) => {
        const latest = options.messages[options.messages.length - 1];
        const content = typeof latest?.content === 'string' ? latest.content : '';
        if (content.startsWith('Self-test this output')) {
          return makeResult('{"completeness":"pass","correctness":"pass","compliance":"pass","notes":"ok"}');
        }
        seen.push({ tools: options.tools, system: String(options.systemPrompt ?? '') });
        if (seen.length === 1) throw failure;
        return makeResult('Final answer');
      }),
      getModelForTier: () => ({ id: 'gpt-oss:20b', provider: 'ollama', supportsToolUse: true }),
      useTextTools,
    } as unknown as CascadeRouter;
    return { router, seen, useTextTools };
  }

  it('retries the step once in the text format and tells the router', async () => {
    const { router, seen, useTextTools } = harness(new Error(TEMPLATE_ERR));
    const worker = new T3Worker(router, makeToolRegistry(), 't2-parent');
    const result = await worker.execute(makeAssignment(), 'task-template');

    expect(result.status).toBe('COMPLETED');
    expect(useTextTools).toHaveBeenCalledWith({ provider: 'ollama', id: 'gpt-oss:20b' });
    expect(seen).toHaveLength(2);
    expect(seen[0]!.tools).toBeDefined();
    expect(seen[1]!.tools).toBeUndefined();
    expect(seen[1]!.system).toContain('TOOL USE INSTRUCTIONS');
  });

  it('switches the model the router says failed, after a failover', async () => {
    const failed = Object.assign(new Error(TEMPLATE_ERR), { servedBy: { provider: 'openai-compatible', id: 'local-fallback' } });
    const { router, useTextTools } = harness(failed);
    const worker = new T3Worker(router, makeToolRegistry(), 't2-parent');
    await worker.execute(makeAssignment(), 'task-template-failover');
    expect(useTextTools).toHaveBeenCalledWith({ provider: 'openai-compatible', id: 'local-fallback' });
    expect(useTextTools).not.toHaveBeenCalledWith({ provider: 'ollama', id: 'gpt-oss:20b' });
  });

  it('rethrows any other error unchanged, with no retry', async () => {
    const boom = new Error('500 Internal Server Error');
    const { router, seen, useTextTools } = harness(boom);
    const worker = new T3Worker(router, makeToolRegistry(), 't2-parent');
    const result = await worker.execute(makeAssignment(), 'task-other-500');

    expect(seen).toHaveLength(1);
    expect(useTextTools).not.toHaveBeenCalled();
    expect(result.status).not.toBe('COMPLETED');
  });
});

describe('a worker\'s thinking', () => {
  it('is shown as tier:thinking and kept out of its output and its next turn', async () => {
    const histories: string[] = [];
    let calls = 0;
    const router = {
      generate: vi.fn(async (_tier: string, options: { messages: Array<{ role: string; content?: unknown }> }, onChunk?: (c: { text: string }) => void) => {
        const latest = options.messages[options.messages.length - 1];
        const content = typeof latest?.content === 'string' ? latest.content : '';
        if (content.startsWith('Self-test this output')) {
          return makeResult('{"completeness":"pass","correctness":"pass","compliance":"pass","notes":"ok"}');
        }
        histories.push(JSON.stringify(options.messages));
        calls += 1;
        if (calls === 1) {
          for (const t of ['<think>\nI should ', 'write a.md\n</think>\n\n']) onChunk?.({ text: t });
          return makeResult('<think>\nI should write a.md\n</think>\n\n', [{ id: 'c1', name: 'file_write', input: { path: 'a.md' } }], 'tool_use');
        }
        onChunk?.({ text: 'Wrote it.' });
        return makeResult('<think>done now</think>Wrote it.');
      }),
      getModelForTier: () => ({ id: 'm', provider: 'openai', supportsToolUse: true }),
    } as unknown as CascadeRouter;

    const worker = new T3Worker(router, makeToolRegistry(), 't2-parent');
    const thinking: Array<{ call: number; text: string; done: boolean; role: string }> = [];
    worker.on('tier:thinking', (e) => thinking.push(e));
    const result = await worker.execute(makeAssignment(), 'task-think');

    expect(result.output).toBe('Wrote it.');
    expect(histories[1]).not.toContain('I should write');
    const live = thinking.filter((t) => t.call === 1 && !t.done).map((t) => t.text).join('');
    expect(live).toBe('\nI should write a.md\n');
    expect(thinking).toContainEqual(expect.objectContaining({ call: 1, done: true, text: 'I should write a.md', role: 'T3' }));
    expect(thinking).toContainEqual(expect.objectContaining({ call: 2, done: true, text: 'done now' }));
  });
});

describe('T3Worker.executeTool — unified provider-error classification (used to loop instead of fast-failing)', () => {
  // Regression: a dead image-gen model's 404 ("This model is no longer
  // available to new users") fell through the old hand-rolled regex (which
  // only recognised 429/auth/forbidden) into adaptiveFallback, looping for up
  // to 15 iterations before ever surfacing the real reason. classifyProviderError
  // already recognises 404/model_unavailable as systemic — this just wires it in.
  function makeWorkerWithFailingTool(err: unknown) {
    const toolRegistry = makeToolRegistry({ execute: vi.fn().mockRejectedValue(err) });
    return new T3Worker(makeRouter(vi.fn()), toolRegistry, 't2-parent');
  }

  it('throws CriticalToolError for a 404-shaped provider error (JSON body, no LLM needed)', async () => {
    // Matches the real shape thrown by multimodal/generate.ts's postJson():
    // Object.assign(new Error(rawResponseBodyText), { status: res.status }) —
    // the raw JSON error body as the message, HTTP status as a real property.
    const err = Object.assign(
      new Error(JSON.stringify({
        error: { code: 404, message: 'This model is no longer available to new users.', status: 'NOT_FOUND' },
      })),
      { status: 404 },
    );
    const worker = makeWorkerWithFailingTool(err);
    const tc: ToolCall = { id: 'tc-1', name: 'generate_image', input: {} };

    await expect(
      (worker as unknown as { executeTool: (tc: ToolCall) => Promise<string> }).executeTool(tc),
    ).rejects.toMatchObject({ name: 'CriticalToolError' });
  });

  it('still throws CriticalToolError for the previously-recognised cases (rate limit, auth) on a provider-backed tool', async () => {
    const worker = makeWorkerWithFailingTool(new Error('429 Too Many Requests: rate limit exceeded'));
    const tc: ToolCall = { id: 'tc-2', name: 'generate_image', input: {} };
    await expect(
      (worker as unknown as { executeTool: (tc: ToolCall) => Promise<string> }).executeTool(tc),
    ).rejects.toMatchObject({ name: 'CriticalToolError' });
  });

  it('does NOT fast-fail an ordinary per-task error — still falls through to adaptive recovery', async () => {
    const worker = makeWorkerWithFailingTool(new Error('file not found: nope.txt'));
    const tc: ToolCall = { id: 'tc-3', name: 'file_read', input: {} };
    const result = await (worker as unknown as { executeTool: (tc: ToolCall) => Promise<string> }).executeTool(tc);
    expect(result).toContain('Tool error');
  });

  it('does NOT run classifyProviderError against a non-provider tool, even when its message shares provider vocabulary', async () => {
    // Regression: a plain filesystem EACCES error contains the literal words
    // "permission denied", which classifyProviderError's auth-failure
    // pattern also matches — applying the classifier to EVERY tool's error
    // indiscriminately turned an ordinary "can't read this one file" into a
    // whole-worker escalation instead of letting the agent try another file.
    const worker = makeWorkerWithFailingTool(new Error('EACCES: permission denied, open \'/etc/shadow\''));
    const tc: ToolCall = { id: 'tc-5', name: 'file_read', input: {} };
    const result = await (worker as unknown as { executeTool: (tc: ToolCall) => Promise<string> }).executeTool(tc);
    expect(result).toContain('Tool error');
  });

  it('also fast-fails a tool-tagged systemic error, which has no provider error\'s shape', async () => {
    // generate-media.ts tags the error it throws once every provider has failed:
    // classifyProviderError alone need not recognise that text, so executeTool
    // checks the tag directly too.
    const err = Object.assign(new Error('No provider could draw this'), { systemic: true });
    const worker = makeWorkerWithFailingTool(err);
    const tc: ToolCall = { id: 'tc-4', name: 'generate_image', input: {} };
    await expect(
      (worker as unknown as { executeTool: (tc: ToolCall) => Promise<string> }).executeTool(tc),
    ).rejects.toMatchObject({ name: 'CriticalToolError' });
  });

  it('but not for a web search that nothing answers: the work goes on without it (named-files.test.ts)', async () => {
    const worker = makeWorkerWithFailingTool(Object.assign(new Error('Web search for "x" failed across all backends'), { systemic: true }));
    const result = await (worker as unknown as { executeTool: (tc: ToolCall) => Promise<string> }).executeTool({ id: 'tc-5', name: 'web_search', input: {} });
    expect(result).toMatch(/failed across all backends[\s\S]*Go on without it/);
  });
});

describe('T3Worker adaptive fallback never stands in a tool that needs approval', () => {
  // A misspelled tool name needs no approval — nothing by that name exists —
  // so the call reached the registry unasked, failed, and the fallback ran the
  // name-similar tool with the same input and requireApproval: false.
  function setup() {
    const ran: string[] = [];
    const gated = new Set(['browser_control', 'file_delete']);
    const toolRegistry = makeToolRegistry({
      getToolDefinitions: () => ['browser_control', 'file_delete', 'file_read'].map((name) => ({ name, description: name, inputSchema: {} })),
      requiresApproval: (name: string) => gated.has(name),
      isDangerous: (name: string) => gated.has(name),
      execute: vi.fn(async (name: string) => {
        if (!['browser_control', 'file_delete', 'file_read'].includes(name)) throw new Error(`Tool not found: ${name}`);
        ran.push(name);
        return 'done';
      }),
    } as unknown as Partial<ToolRegistry>);
    const worker = new T3Worker(makeRouter(vi.fn()), toolRegistry, 't2-parent');
    const executeTool = (tc: ToolCall) => (worker as unknown as { executeTool: (tc: ToolCall) => Promise<string> }).executeTool(tc);
    return { ran, executeTool };
  }

  it('does not click on a page because the model misspelled the browser tool', async () => {
    const { ran, executeTool } = setup();
    const out = await executeTool({ id: 'tc-1', name: 'browser_click', input: { action: 'click', selector: '#pay' } });
    expect(ran).toEqual([]);
    expect(out).toContain('Tool not found');
  });

  it('does not land a failed file call on file_delete, but may still recover through a harmless sibling', async () => {
    const { ran, executeTool } = setup();
    const out = await executeTool({ id: 'tc-2', name: 'file_remove', input: { path: 'a.txt' } });
    expect(ran).toEqual(['file_read']);
    expect(out).toContain('[Fallback via file_read]');
  });
});

describe('T3Worker adaptive fallback is only for a tool name that does not exist', () => {
  it('returns a registered tool\'s own error without a sibling or a synthesized wrapper', async () => {
    const ran: string[] = [];
    const createTool = vi.fn(async () => 'dynamic_web_search');
    const toolRegistry = makeToolRegistry({
      getToolDefinitions: () => ['web_search', 'web_fetch'].map((name) => ({ name, description: name, inputSchema: {} })),
      hasTool: (name: string) => ['web_search', 'web_fetch'].includes(name),
      requiresApproval: () => false,
      isDangerous: () => false,
      execute: vi.fn(async (name: string) => {
        ran.push(name);
        throw new Error('fetch failed');
      }),
    } as unknown as Partial<ToolRegistry>);
    const worker = new T3Worker(makeRouter(vi.fn()), toolRegistry, 't2-parent');
    (worker as unknown as { toolCreator: unknown }).toolCreator = { createTool };
    const out = await (worker as unknown as { executeTool: (tc: ToolCall) => Promise<string> })
      .executeTool({ id: 'tc-1', name: 'web_search', input: { query: 'x' } });
    expect(out).toBe('Tool error: fetch failed');
    expect(ran).toEqual(['web_search']);
    expect(createTool).not.toHaveBeenCalled();
  });
});

describe('T3Worker.selfTest — fails closed, not open, when grading itself breaks', () => {
  function makeWorkerForSelfTest(generateImpl: CascadeRouter['generate']) {
    return new T3Worker(makeRouter(generateImpl), makeToolRegistry(), 't2-parent');
  }

  it('reports completeness as FAILED when the grading response has no parseable JSON, instead of a clean pass', async () => {
    // Regression: this used to be { passed: [all three], failed: [] } — a
    // grading response that doesn't parse (malformed JSON, or none at all)
    // silently counted as a clean pass, letting an ungrounded or off-topic
    // worker output sail through undetected.
    const worker = makeWorkerForSelfTest(vi.fn().mockResolvedValue(makeResult('not json at all')));
    const result = await (worker as unknown as {
      selfTest: (a: T2ToT3Assignment, output: string) => Promise<{ checksRun: string[]; passed: string[]; failed: string[] }>;
    }).selfTest(makeAssignment(), 'some output');
    expect(result.failed).toContain('completeness');
    expect(result.passed).not.toContain('completeness');
  });
});

describe('shouldRequireArtifact', () => {
  const fileTask = { description: 'Write a spec to specs/pump.md', expectedOutput: 'A saved file specs/pump.md' };

  it('does NOT require an artifact when the worker has no file-writing tool', () => {
    // The hosted chat run enables only web tools — requiring a file it cannot
    // create is what produced the "stalled waiting for artifact creation" bug.
    expect(shouldRequireArtifact(fileTask, ['web_search', 'web_fetch'])).toBe(false);
    expect(shouldRequireArtifact({ files: ['out.pdf'] }, ['web_search'])).toBe(false);
  });

  it('requires an artifact when a file-writing tool is available and a file is asked for', () => {
    expect(shouldRequireArtifact(fileTask, ['file_write', 'file_read'])).toBe(true);
    expect(shouldRequireArtifact({ files: ['out.pdf'] }, ['file_write'])).toBe(true);
    expect(shouldRequireArtifact({ description: 'create a file called notes.txt' }, ['file_edit'])).toBe(true);
    expect(shouldRequireArtifact(fileTask, ['shell'])).toBe(true); // shell can write files too
  });

  it('does not require an artifact for a pure question, even with file tools', () => {
    expect(shouldRequireArtifact(
      { description: 'Determine the Flare KOD pump specifications', expectedOutput: 'A concise answer' },
      ['file_write', 'shell'],
    )).toBe(false);
  });

  it('tolerates an undefined assignment', () => {
    expect(shouldRequireArtifact(undefined, ['file_write'])).toBe(false);
  });

  it('recognises Office deliverables now that a tool can genuinely produce them', () => {
    // Before generate_document existed, `deck.pptx` could only ever have been
    // "satisfied" by writing text into a file PowerPoint refuses to open.
    expect(shouldRequireArtifact({ description: 'Build deck.pptx' }, ['generate_document'])).toBe(true);
    expect(shouldRequireArtifact({ description: 'Build book.xlsx' }, ['file_write'])).toBe(true);
    expect(shouldRequireArtifact({ description: 'Build deck.pptx' }, ['web_search'])).toBe(false);
  });
});

describe('missingVisualEvidence — "you asked for a picture, is there one?"', () => {
  const ASKS = { description: 'Build a deck with a chart of quarterly revenue', expectedOutput: 'deck.pptx' };
  const TOOLS = ['file_write', 'generate_image', 'generate_document'];

  it('flags prose that only DESCRIBES the visual it was asked for', () => {
    // The exact failure a real generated deck showed: an emphatic MUST-call
    // rule, and the output still had no image, no chart — just a paragraph
    // about what a chart would have shown.
    const issue = missingVisualEvidence(ASKS, 'The chart would show revenue rising each quarter.', [], TOOLS);
    expect(issue).toContain('no embedded image and no chart block');
    expect(issue).toContain('generate_image');
    expect(issue).toContain('chart:bar');
  });

  it('accepts a real chart block as evidence', () => {
    const out = '# Deck\n\n```chart:bar\nQuarter,Revenue\nQ1,120\n```\n';
    expect(missingVisualEvidence(ASKS, out, [], TOOLS)).toBeNull();
  });

  it('accepts an embedded image reference as evidence', () => {
    expect(missingVisualEvidence(ASKS, '![a cat](generated/cat.png)', [], TOOLS)).toBeNull();
  });

  it('accepts having actually called a tool that writes the visual into the binary', () => {
    // generate_document writes the picture into a file, so it will never show
    // up in the worker's text — the call itself is the evidence.
    expect(missingVisualEvidence(ASKS, 'Done.', ['generate_document'], TOOLS)).toBeNull();
    expect(missingVisualEvidence(ASKS, 'Done.', ['generate_image'], TOOLS)).toBeNull();
    expect(missingVisualEvidence(ASKS, 'Done.', ['find_image'], ['find_image'])).toBeNull();
    expect(missingVisualEvidence(ASKS, 'Here is what it looks like.', [], ['find_image'])).toContain('call "find_image"');
  });

  it('stays silent when the subtask never asked for a visual', () => {
    expect(missingVisualEvidence(
      { description: 'Summarise the Q3 numbers', expectedOutput: 'A paragraph' }, 'Revenue grew.', [], TOOLS,
    )).toBeNull();
  });

  it('a browser screenshot for the report counts, and real pictures are offered before a generated one', () => {
    const tools = ['browser_control', 'find_image', 'generate_image'];
    expect(missingVisualEvidence(ASKS, 'Done.', [visualCallName({ name: 'browser_control', input: { action: 'capture' } })], tools)).toBeNull();
    // Clicking around is not a picture.
    const issue = missingVisualEvidence(ASKS, 'Done.', [visualCallName({ name: 'browser_control', input: { action: 'click' } })], tools)!;
    expect(issue).toContain('action "capture"');
    expect(issue.indexOf('find_image')).toBeLessThan(issue.indexOf('generate_image'));
    expect(issue.indexOf('capture')).toBeLessThan(issue.indexOf('generate_image'));
    expect(issue).toMatch(/only for something that does not exist yet, call "generate_image"/);
    // A browsing worker with nothing else can still be asked for a screenshot.
    expect(missingVisualEvidence(ASKS, 'Done.', [], ['browser_control'])).toContain('capture');
  });

  it('stays silent when nothing registered could satisfy it', () => {
    // Demanding a picture from a worker with no way to make one is the
    // unsatisfiable-requirement bug verifyArtifacts already had to unlearn.
    expect(missingVisualEvidence(ASKS, 'Here is what a chart would show.', [], ['web_search'])).toBeNull();
  });

  it('asks for no new picture when the person gave one: "this picture" is theirs', () => {
    const find = { description: 'Find the camouflaged animal in this picture.', expectedOutput: 'Where it is' };
    expect(missingVisualEvidence(find, 'Lower right.', [], ['find_image'])).toContain('asks for a visual');
    const image = { type: 'base64', data: 'AQID', mimeType: 'image/png' };
    expect(missingVisualEvidence({ ...find, images: [image] }, 'Lower right.', [], ['find_image'])).toBeNull();
    expect(missingVisualEvidence({ ...find, originalRequest: 'Find it.\n- .cascade/inputs/t/image-1.png (640×480, attached)' }, 'Lower right.', [], ['find_image'])).toBeNull();
  });
});

describe('artifact verification resolves against the run workspace', () => {
  it('ToolRegistry reports the root its tools were configured with', async () => {
    // The seam the worker now asks. Before this, verifyArtifacts() resolved
    // promised filenames against process.cwd() — which is the workspace only
    // in a plain CLI run. On the hosted server cwd is the app directory while
    // the workspace is the tenant's scratch dir, and under Electron cwd is the
    // app bundle rather than the folder the user picked. So generate_document
    // wrote <workspace>/report.docx, verification stat'd <cwd>/report.docx,
    // found nothing, and the worker threw WorkerStallError ("Requesting
    // dynamic tool generation from T2 Manager") — a failed node for a file
    // that had in fact been written.
    const { ToolRegistry } = await import('../../tools/registry.js');
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cascade-tenant-root-'));
    try {
      const registry = new ToolRegistry({ enabledTools: [] }, root);
      expect(registry.getWorkspaceRoot()).toBe(root);
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
  });

  it('defaults to the process directory when no root was given', async () => {
    const { ToolRegistry } = await import('../../tools/registry.js');
    expect(new ToolRegistry({ enabledTools: [] }).getWorkspaceRoot()).toBe(process.cwd());
  });

  it('still requires an artifact when generate_document IS present', () => {
    // The other half of the same bug: generate_document is in ARTIFACT_TOOLS,
    // and it registers outside the enabledTools allowlist — so a hosted run
    // had it, and therefore had the requirement, without any way to deliver
    // the file. The cloud now names it in disabledTools; a desktop run, which
    // has a real workspace, keeps both the tool and the check.
    expect(shouldRequireArtifact({ files: ['deck.pptx'] }, ['generate_document'])).toBe(true);
    expect(shouldRequireArtifact({ files: ['deck.pptx'] }, ['web_search'])).toBe(false);
  });
});

describe('canProduceFiles', () => {
  it('is false for the hosted tool set', () => {
    // cloud/server/src/runs.ts: enabledTools is web_search/web_fetch or nothing.
    expect(canProduceFiles(['web_search', 'web_fetch'])).toBe(false);
    expect(canProduceFiles([])).toBe(false);
  });

  it('is true for anything that can put a file on disk', () => {
    for (const tool of ['file_write', 'file_edit', 'shell', 'generate_document', 'run_code', 'pdf_create']) {
      expect(canProduceFiles([tool, 'web_search'])).toBe(true);
    }
  });

  it('counts pdf_create, whose entire purpose is writing a file', () => {
    // PDFCreateTool takes a target path and opens a write stream on it, and
    // buildT1SystemPrompt has always treated it as artifact-writing. Omitting
    // it here gave one run two answers: the planner was told to leave
    // `files: []` while the acceptance rung would happily stat `report.pdf`.
    expect(canProduceFiles(['pdf_create'])).toBe(true);
    expect(shouldRequireArtifact({ files: ['report.pdf'] }, ['pdf_create'])).toBe(true);
  });

  it('reads the same set through a has() predicate as through a list', () => {
    // The T1 prompt asks with has(); the ladder asks with a list. Spelling the
    // capability out twice is how pdf_create came to be in one and not the
    // other, so the two forms are pinned to each other rather than to a
    // hand-written list of names.
    for (const tool of ['file_write', 'file_edit', 'shell', 'generate_document', 'run_code', 'pdf_create']) {
      expect(hasFileWritingTool((n) => n === tool)).toBe(canProduceFiles([tool]));
    }
    expect(hasFileWritingTool((n) => n === 'web_search')).toBe(false);
  });
});

describe('canProduceNonDiskDeliverables', () => {
  it('is true for a hosted run whose only writer is a generation tool', () => {
    // Media tools register OUTSIDE `enabledTools` (cascade.ts
    // registerMediaTools), so this combination is not hypothetical: it is what
    // cloud/server produces for an account with an image or video model.
    expect(canProduceFiles(['web_search', 'generate_video'])).toBe(false);
    expect(canProduceNonDiskDeliverables(['web_search', 'generate_video'])).toBe(true);
    expect(canProduceNonDiskDeliverables(['web_search', 'generate_image'])).toBe(true);
    expect(canProduceNonDiskDeliverables(['web_search', 'generate_speech'])).toBe(true);
  });

  it('does not count transcribe_audio, whose output is text in the answer', () => {
    expect(canProduceNonDiskDeliverables(['transcribe_audio'])).toBe(false);
    expect(canProduceNonDiskDeliverables(['web_search', 'web_fetch'])).toBe(false);
  });

  it('counts run_code, which shouldRequireArtifact deliberately does not', () => {
    // The two predicates answer different questions and must not be merged:
    // run_code CAN write a file (so the acceptance rung may look at the disk),
    // but a run_code subtask is not thereby owed an artifact.
    expect(canProduceFiles(['run_code'])).toBe(true);
    expect(shouldRequireArtifact({ files: ['out.csv'] }, ['run_code'])).toBe(false);
  });
});

describe('acceptance checking on a worker with no file tools', () => {
  /** A hosted-shaped worker: web_search only, exactly as cloud/server configures it. */
  function makeHostedWorker(): T3Worker {
    const router = makeRouter(vi.fn(async (_tier, options) => {
      const latest = options.messages[options.messages.length - 1];
      const content = typeof latest?.content === 'string' ? latest.content : '';
      if (content.startsWith('Self-test this output')) {
        return makeResult('{"completeness":"pass","correctness":"pass","compliance":"pass","notes":"ok"}');
      }
      return makeResult('Here is the full analysis you asked for.');
    }));
    const registry = makeToolRegistry({
      getToolDefinitions: () => [{ name: 'web_search', description: 'Search', inputSchema: {} }],
    });
    return new T3Worker(router, registry, 't2-parent');
  }

  it('does not fail a subtask for a file no tool on the run could write', async () => {
    // The production failure: T1/T2 planned "Create Project Directory
    // Structure" with acceptance "report.md exists", the worker had
    // web_search only, the deterministic rung stat'd a file that could never
    // appear, correctOutput re-ran, the recheck failed again, and the subtask
    // ESCALATED — turning a finished answer into a red node, and every
    // dependent worker into "Blocked by failed dependency".
    const result = await makeHostedWorker().execute(
      makeAssignment({
        files: ['report.md'],
        acceptance: ['report.md exists', 'report.md contains "Findings"'],
      }),
      'task-hosted',
    );

    expect(result.status).not.toBe('ESCALATED');
    expect(result.output).toContain('full analysis');
    expect(result.issues ?? []).not.toContainEqual(
      expect.stringContaining('report.md does not exist'),
    );
  });

  it('still fails a real missing file when the worker could have written one', async () => {
    // The guard must not blunt the rung on a desktop run. makeToolRegistry's
    // default tool set is file_write, so the disk is a fair thing to check —
    // and nothing wrote the file, so this must escalate.
    const router = makeRouter(vi.fn(async (_tier, options) => {
      const latest = options.messages[options.messages.length - 1];
      const content = typeof latest?.content === 'string' ? latest.content : '';
      if (content.startsWith('Self-test this output')) {
        return makeResult('{"completeness":"pass","correctness":"pass","compliance":"pass","notes":"ok"}');
      }
      return makeResult('I have written the report.');
    }));
    const worker = new T3Worker(router, makeToolRegistry(), 't2-parent');
    const result = await worker.execute(
      makeAssignment({
        description: 'Write the findings',
        expectedOutput: 'A report',
        files: ['definitely-absent-report.md'],
        acceptance: ['definitely-absent-report.md exists'],
      }),
      'task-desktop',
    );
    expect(result.status).toBe('ESCALATED');
  });
});

describe('a requested picture that could not be made never costs the answer', () => {
  // The production run: "use browser_control to research, then use real
  // images from the internet". The worker wrote its findings, the picture
  // check sent it back, the correction round answered with nothing, and the
  // person was shown the worker's instructions ("call generate_image…")
  // instead of the research they had paid for.
  function worker(correction: string): T3Worker {
    let round = 0;
    const router = makeRouter(vi.fn(async (_tier, options) => {
      const latest = options.messages[options.messages.length - 1];
      const content = typeof latest?.content === 'string' ? latest.content : '';
      if (content.startsWith('Self-test this output')) {
        return makeResult('{"completeness":"pass","correctness":"pass","compliance":"pass","notes":"ok"}');
      }
      round += 1;
      return makeResult(round === 1 ? 'The Nikon Z5II has a newer sensor and processor than the Z5; here is the full comparison of both bodies.' : correction);
    }));
    const registry = makeToolRegistry({
      getToolDefinitions: () => [
        { name: 'web_search', description: 'Search', inputSchema: {} },
        { name: 'generate_image', description: 'Make a picture', inputSchema: {} },
      ],
    });
    return new T3Worker(router, registry, 't2-parent');
  }
  const asks = makeAssignment({ description: 'Compare the Nikon Z5 and Z5II, with pictures of both', expectedOutput: 'A comparison with images' });

  it('a correction round that answers with nothing keeps the findings', async () => {
    const result = await worker('').execute(asks, 'task-visual');
    expect(result.output).toContain('full comparison of both bodies');
    expect(result.output).not.toContain('call "generate_image"');
    expect(result.issues ?? []).toContain(MISSING_VISUAL_NOTE);
    expect((result.issues ?? []).join(' ')).not.toContain('generate_image');
  });

  it('a correction round that answers with only the picture keeps the findings too', async () => {
    const result = await worker('![Nikon Z5II](images/z5ii.jpg)').execute(asks, 'task-visual-2');
    expect(result.output).toContain('full comparison of both bodies');
    expect(result.output).toContain('![Nikon Z5II](images/z5ii.jpg)');
    expect(result.issues ?? []).not.toContain(MISSING_VISUAL_NOTE);
  });
});

describe('a tool call whose arguments were cut off', () => {
  it('is told the call was cut off and to make it smaller, not that parameters are missing', async () => {
    const replies: string[] = [];
    let sent = false;
    const router = makeRouter(vi.fn(async (_tier, options) => {
      const latest = options.messages[options.messages.length - 1];
      const content = typeof latest?.content === 'string' ? latest.content : '';
      if (content.startsWith('Self-test this output')) {
        return makeResult('{"completeness":"pass","correctness":"pass","compliance":"pass","notes":"ok"}');
      }
      for (const m of options.messages) {
        const blocks = Array.isArray(m.content) ? m.content as Array<{ type?: string; content?: unknown }> : [];
        for (const b of blocks) if (b.type === 'tool_result' && typeof b.content === 'string') replies.push(b.content);
        if (m.role === 'tool' && typeof m.content === 'string') replies.push(m.content);
      }
      if (!sent) {
        sent = true;
        return makeResult('', [{ id: 'tc-1', name: 'file_edit', input: { __rawArguments: '{"path":"a.py","old_string":"def f(', __parseError: true } }], 'tool_use');
      }
      return makeResult('Done.');
    }));
    const registry = makeToolRegistry({
      getToolDefinitions: () => [{ name: 'file_edit', description: 'Edit', inputSchema: { type: 'object', properties: { path: { type: 'string' }, old_string: { type: 'string' }, new_string: { type: 'string' } }, required: ['path', 'old_string', 'new_string'] } }],
      hasTool: (name: string) => name === 'file_edit',
      execute: vi.fn().mockResolvedValue('should not run'),
    } as unknown as Partial<ToolRegistry>);

    await new T3Worker(router, registry, 't2-parent').execute(makeAssignment(), 'task-cut-off');

    const said = replies.join('\n');
    expect(said).toContain('were not complete JSON');
    expect(said).toContain('35 characters arrived');
    expect(said).not.toContain('missing required parameter');
  });
});

describe('tool status display', () => {
  it('does not announce a tool the registry does not have', async () => {
    // The screenshot that started this investigation showed "Using tool:
    // run_code" on a hosted run, where run_code is not registered at all
    // (cloud/server enables web_search/web_fetch only). The model had imagined
    // the call — validateToolInput cannot catch that, since an unknown name has
    // no schema to check — and the status went out before anything asked the
    // registry. It reads as a real tool failing.
    const statuses: string[] = [];
    const router = makeRouter(vi.fn(async (_tier, options) => {
      const latest = options.messages[options.messages.length - 1];
      const content = typeof latest?.content === 'string' ? latest.content : '';
      if (content.startsWith('Self-test this output')) {
        return makeResult('{"completeness":"pass","correctness":"pass","compliance":"pass","notes":"ok"}');
      }
      if (statuses.every((s) => !s.startsWith('Using tool'))) {
        return makeResult('', [{ id: 'tc-1', name: 'run_code', input: { code: 'print(1)' } }], 'tool_use');
      }
      return makeResult('Answered in prose.');
    }));
    const registry = makeToolRegistry({
      getToolDefinitions: () => [{ name: 'web_search', description: 'Search', inputSchema: {} }],
      hasTool: (name: string) => name === 'web_search',
      execute: vi.fn().mockRejectedValue(new Error('Tool not found: run_code')),
    } as unknown as Partial<ToolRegistry>);

    const worker = new T3Worker(router, registry, 't2-parent');
    worker.on('tier:status', (e: { currentAction?: string }) => {
      if (e.currentAction) statuses.push(e.currentAction);
    });

    await worker.execute(makeAssignment(), 'task-ghost-tool');

    expect(statuses).not.toContain('Using tool: run_code');
  });

  it('still announces a tool that is genuinely registered', async () => {
    const statuses: string[] = [];
    let calledTool = false;
    const router = makeRouter(vi.fn(async (_tier, options) => {
      const latest = options.messages[options.messages.length - 1];
      const content = typeof latest?.content === 'string' ? latest.content : '';
      if (content.startsWith('Self-test this output')) {
        return makeResult('{"completeness":"pass","correctness":"pass","compliance":"pass","notes":"ok"}');
      }
      if (!calledTool) {
        calledTool = true;
        return makeResult('', [{ id: 'tc-1', name: 'file_write', input: { path: 'a.md', content: 'x' } }], 'tool_use');
      }
      return makeResult('Done.');
    }));
    const registry = makeToolRegistry({ hasTool: (name: string) => name === 'file_write' } as unknown as Partial<ToolRegistry>);

    const worker = new T3Worker(router, registry, 't2-parent');
    worker.on('tier:status', (e: { currentAction?: string }) => {
      if (e.currentAction) statuses.push(e.currentAction);
    });

    await worker.execute(makeAssignment(), 'task-real-tool');

    expect(statuses).toContain('Using tool: file_write');
  });
});

describe('a browser screenshot reaches the next request, once', () => {
  const SEEING = {
    id: 'claude-sonnet-x', name: 'Claude', provider: 'anthropic', contextWindow: 200_000, isVisionCapable: true,
    inputCostPer1kTokens: 0.003, outputCostPer1kTokens: 0.015, maxOutputTokens: 8_000, supportsStreaming: true,
    isLocal: false, supportsToolUse: true,
  } as ModelInfo;
  const IMAGE: ImageAttachment = { type: 'base64', data: 'AQID', mimeType: 'image/jpeg', screenshot: { width: 1280, height: 800 } };
  const hasImage = (messages: ConversationMessage[]) =>
    messages.some((m) => Array.isArray(m.content) && m.content.some((b) => b.type === 'image'));

  /** Two browser steps, the first of which hands over a picture, then an answer. */
  function run(model: ModelInfo) {
    const sent: ConversationMessage[][] = [];
    let call = 0;
    const generate = vi.fn(async (_tier: string, options: { messages: ConversationMessage[] }) => {
      sent.push(options.messages);
      call += 1;
      if (call <= 2) return makeResult('', [{ id: `c${call}`, name: 'browser_control', input: { action: 'observe' } }]);
      return makeResult('The page shows a booking form.');
    });
    const router = { generate, getModelForTier: () => model } as unknown as CascadeRouter;
    const offered: boolean[] = [];
    let executed = 0;
    const registry = makeToolRegistry({
      getToolDefinitions: () => [{ name: 'browser_control', description: 'Browse', inputSchema: {} }],
      execute: vi.fn(async (_name: string, _input: unknown, options: { attachImage?: (i: ImageAttachment) => void }) => {
        executed += 1;
        offered.push(typeof options.attachImage === 'function');
        if (executed === 1) options.attachImage?.(IMAGE);
        return 'Looked at the page.';
      }),
    } as unknown as Partial<ToolRegistry>);
    return { sent, offered, registry, router };
  }

  it('rides on the request after the step that took it, as a user turn after the results', async () => {
    const { sent, registry, router } = run(SEEING);
    const worker = new T3Worker(router, registry, 't2-parent');
    await worker.execute(makeAssignment({ subtaskTitle: 'Read the booking page' }), 'task-shot');

    expect(hasImage(sent[0]!)).toBe(false);
    const second = sent[1]!;
    expect(second.at(-2)).toMatchObject({ role: 'tool', toolCallId: 'c1' });
    expect(second.at(-1)).toMatchObject({ role: 'user', content: [{ type: 'text' }, { type: 'image', image: IMAGE }] });
    // Once. The next request has moved on, and so has the page.
    expect(hasImage(sent[2]!)).toBe(false);
  });

  it('never enters the worker\'s history', async () => {
    const { registry, router } = run(SEEING);
    const worker = new T3Worker(router, registry, 't2-parent');
    await worker.execute(makeAssignment({ subtaskTitle: 'Read the booking page' }), 'task-history');
    const history = (worker as unknown as { context: { getMessages(): ConversationMessage[] } }).context.getMessages();
    expect(hasImage(history)).toBe(false);
  });

  it('does not carry a picture left over from an earlier loop into the next one', async () => {
    // The final step of one loop can hand over a picture no request ever
    // takes; a correction round's first request must not inherit it.
    const { sent, registry, router } = run(SEEING);
    const worker = new T3Worker(router, registry, 't2-parent');
    (worker as unknown as { pendingScreenshot?: ImageAttachment }).pendingScreenshot = IMAGE;
    await worker.execute(makeAssignment({ subtaskTitle: 'Read the booking page' }), 'task-leftover');
    expect(hasImage(sent[0]!)).toBe(false);
    expect((worker as unknown as { pendingScreenshot?: ImageAttachment }).pendingScreenshot).toBeUndefined();
  });

  it('does not let an older picture stand for a page a later step changed', async () => {
    // One turn, two steps: a look that takes a picture, then a selector-based
    // fill that takes none. Ref actions would be refused after a prior browser
    // call in the same turn, so this keeps testing screenshot invalidation.
    const sent: ConversationMessage[][] = [];
    let call = 0;
    const generate = vi.fn(async (_tier: string, options: { messages: ConversationMessage[] }) => {
      sent.push(options.messages);
      call += 1;
      if (call === 1) {
        return makeResult('', [
          { id: 'c1', name: 'browser_control', input: { action: 'observe' } },
          { id: 'c2', name: 'browser_control', input: { action: 'fill', selector: '#name', value: 'Ada' } },
        ]);
      }
      if (call === 2) {
        return makeResult('', [
          { id: 'c3', name: 'browser_control', input: { action: 'click', ref: 'e14' } },
          { id: 'c4', name: 'browser_control', input: { action: 'extract_text' } },
        ]);
      }
      return makeResult('Booked.');
    });
    const router = { generate, getModelForTier: () => SEEING } as unknown as CascadeRouter;
    const registry = makeToolRegistry({
      getToolDefinitions: () => [{ name: 'browser_control', description: 'Browse', inputSchema: {} }],
      execute: vi.fn(async (_name: string, input: { action: string }, options: { attachImage?: (i: ImageAttachment) => void }) => {
        if (input.action === 'observe' || input.action === 'click') options.attachImage?.(IMAGE);
        return 'ok';
      }),
    } as unknown as Partial<ToolRegistry>);
    const worker = new T3Worker(router, registry, 't2-parent');
    await worker.execute(makeAssignment({ subtaskTitle: 'Book a table' }), 'task-stale');
    expect(hasImage(sent[1]!)).toBe(false);
    // Reading the page changes nothing: the click's picture still stands.
    expect(hasImage(sent[2]!)).toBe(true);
  });

  it('keeps an earlier picture when a later step in the turn leaves the page looking the same', async () => {
    // observe, then selector-based hover: it sends no picture because the page looks
    // as in the one the observe took — which must still reach the model.
    const sent: ConversationMessage[][] = [];
    let call = 0;
    const generate = vi.fn(async (_tier: string, options: { messages: ConversationMessage[] }) => {
      sent.push(options.messages);
      call += 1;
      if (call === 1) {
        return makeResult('', [
          { id: 'c1', name: 'browser_control', input: { action: 'observe' } },
          { id: 'c2', name: 'browser_control', input: { action: 'hover', selector: '#menu' } },
        ]);
      }
      return makeResult('The menu shows three items.');
    });
    const router = { generate, getModelForTier: () => SEEING } as unknown as CascadeRouter;
    const registry = makeToolRegistry({
      getToolDefinitions: () => [{ name: 'browser_control', description: 'Browse', inputSchema: {} }],
      execute: vi.fn(async (_name: string, input: { action: string }, options: { attachImage?: (i: ImageAttachment) => void; keepImage?: () => void }) => {
        if (input.action === 'observe') options.attachImage?.(IMAGE);
        else options.keepImage?.();
        return 'ok';
      }),
    } as unknown as Partial<ToolRegistry>);
    const worker = new T3Worker(router, registry, 't2-parent');
    await worker.execute(makeAssignment({ subtaskTitle: 'Open the menu' }), 'task-kept');
    expect(hasImage(sent[1]!)).toBe(true);
  });

  it('puts back a picture a refused step cleared when a later step finds the page unchanged', async () => {
    // observe takes P1; a selector click refused before it acted clears it, so the
    // next request goes without. A hover then finds the page exactly as in
    // P1, which the model has not been shown: P1 goes with the request after.
    const sent: ConversationMessage[][] = [];
    let call = 0;
    const generate = vi.fn(async (_tier: string, options: { messages: ConversationMessage[] }) => {
      sent.push(options.messages);
      call += 1;
      if (call === 1) {
        return makeResult('', [
          { id: 'c1', name: 'browser_control', input: { action: 'observe' } },
          { id: 'c2', name: 'browser_control', input: { action: 'click', selector: '#missing' } },
        ]);
      }
      if (call === 2) return makeResult('', [{ id: 'c3', name: 'browser_control', input: { action: 'hover', ref: 'e14' } }]);
      if (call === 3) return { ...makeResult('', [{ id: 'c4', name: 'browser_control', input: { action: 'hover', ref: 'e14' } }]), screenshotsSent: 1 };
      return makeResult('Done.');
    });
    const router = { generate, getModelForTier: () => SEEING } as unknown as CascadeRouter;
    const registry = makeToolRegistry({
      getToolDefinitions: () => [{ name: 'browser_control', description: 'Browse', inputSchema: {} }],
      execute: vi.fn(async (_name: string, input: { action: string }, options: { attachImage?: (i: ImageAttachment) => void; keepImage?: () => void }) => {
        if (input.action === 'observe') options.attachImage?.(IMAGE);
        else if (input.action === 'hover') options.keepImage?.();
        return input.action === 'click' ? 'Failed: selector is not on the page.' : 'ok';
      }),
    } as unknown as Partial<ToolRegistry>);
    const worker = new T3Worker(router, registry, 't2-parent');
    await worker.execute(makeAssignment({ subtaskTitle: 'Open the menu' }), 'task-restored');
    expect(hasImage(sent[1]!)).toBe(false);
    expect(hasImage(sent[2]!)).toBe(true);
    // Shown once: a picture the model has had is not sent again.
    expect(hasImage(sent[3]!)).toBe(false);
  });

  it('reoffers an unchanged picture after router refusal, then stops after confirmed delivery', async () => {
    const large = { ...IMAGE, screenshot: { width: 1920, height: 1080 } };
    const accepting = { ...SEEING, provider: 'openai', id: 'gpt-4o' } as ModelInfo;
    const sent: ConversationMessage[][] = [];
    let call = 0;
    const generate = vi.fn(async (_tier: string, options: { messages: ConversationMessage[] }) => {
      call++;
      const fitted = fitScreenshots(options, call <= 2 ? SEEING : accepting, 2000);
      sent.push(fitted.messages);
      const result = call < 4
        ? makeResult('', [{ id: `c${call}`, name: 'browser_control', input: { action: call === 1 ? 'observe' : 'hover', ref: 'e14' } }])
        : makeResult('Done.');
      return { ...result, screenshotsSent: countScreenshots(fitted) };
    });
    const router = { generate, getModelForTier: () => SEEING } as unknown as CascadeRouter;
    const registry = makeToolRegistry({
      getToolDefinitions: () => [{ name: 'browser_control', description: 'Browse', inputSchema: {} }],
      execute: vi.fn(async (_name: string, input: { action: string }, options: { attachImage?: (i: ImageAttachment) => void; keepImage?: () => void }) => {
        if (input.action === 'observe') options.attachImage?.(large);
        else options.keepImage?.();
        return 'ok';
      }),
    } as unknown as Partial<ToolRegistry>);
    const worker = new T3Worker(router, registry, 't2-parent');
    await worker.execute(makeAssignment({ subtaskTitle: 'Open the menu' }), 'task-deferred-shot');
    expect(sent.slice(0, 4).map(hasImage)).toEqual([false, false, true, false]);
    expect(sent.slice(3).some(hasImage)).toBe(false);
    expect(hasImage((worker as unknown as { context: { getMessages(): ConversationMessage[] } }).context.getMessages())).toBe(false);
  });

  it('takes pictures for the model that answers after a failover', async () => {
    // Asked of a model that cannot see; answered by one that can.
    const blind = { ...SEEING, id: 'blind', isVisionCapable: false } as ModelInfo;
    const sent: ConversationMessage[][] = [];
    let call = 0;
    const generate = vi.fn(async (_tier: string, options: { messages: ConversationMessage[] }) => {
      sent.push(options.messages);
      call += 1;
      const served = { servedBy: { provider: SEEING.provider, id: SEEING.id } };
      if (call <= 2) return { ...makeResult('', [{ id: `c${call}`, name: 'browser_control', input: { action: 'observe' } }]), ...served };
      return { ...makeResult('The page shows a booking form.'), ...served };
    });
    const router = { generate, getModelForTier: () => blind, getAvailableModels: () => [blind, SEEING] } as unknown as CascadeRouter;
    const offered: boolean[] = [];
    const registry = makeToolRegistry({
      getToolDefinitions: () => [{ name: 'browser_control', description: 'Browse', inputSchema: {} }],
      execute: vi.fn(async (_name: string, _input: unknown, options: { attachImage?: (i: ImageAttachment) => void }) => {
        offered.push(typeof options.attachImage === 'function');
        options.attachImage?.(IMAGE);
        return 'Looked at the page.';
      }),
    } as unknown as Partial<ToolRegistry>);
    const worker = new T3Worker(router, registry, 't2-parent');
    await worker.execute(makeAssignment({ subtaskTitle: 'Read the booking page' }), 'task-failover');
    expect(offered).toEqual([true, true]);
    expect(hasImage(sent[1]!)).toBe(true);
  });

  it('is not even taken for a model reached through a gateway, which never gets one', async () => {
    const { offered, registry, router } = run(SEEING);
    (router as unknown as { throughGateway: (m: ModelInfo) => boolean }).throughGateway = (m) => m.id === SEEING.id;
    const worker = new T3Worker(router, registry, 't2-parent');
    await worker.execute(makeAssignment({ subtaskTitle: 'Read the booking page' }), 'task-gateway');
    expect(offered.length).toBeGreaterThan(0);
    expect(offered.every((o) => o === false)).toBe(true);
  });

  it('is not even taken for a model that cannot see it', async () => {
    const { sent, offered, registry, router } = run({ ...SEEING, id: 'blind', isVisionCapable: false });
    const worker = new T3Worker(router, registry, 't2-parent');
    await worker.execute(makeAssignment({ subtaskTitle: 'Read the booking page' }), 'task-blind');
    expect(offered.length).toBeGreaterThan(0);
    expect(offered.every((o) => o === false)).toBe(true);
    expect(sent.some(hasImage)).toBe(false);
  });
});

describe('batched browser ref safety', () => {
  it.each(['click', 'extract_text'])('shares %s provenance between a generated tool and a later top-level call', async (firstAction) => {
    const [{ ToolRegistry }, { ToolCreator }, { BrowserControlTool }] = await Promise.all([
      import('../../tools/registry.js'), import('../../tools/tool-creator.js'), import('../../tools/browser-control.js'),
    ]);
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cascade-nested-browser-'));
    try {
      const registry = new ToolRegistry({ shellAllowlist: [], shellBlocklist: [], webSearch: {}, browserEnabled: false, requireApprovalFor: [] } as never, root);
      const actions: string[] = [];
      const browser = new BrowserControlTool(async (action) => {
        actions.push(action.kind);
        return { ok: true, detail: 'Looked at the page.', document: 'doc', url: 'https://shop.example/',
          view: { text: '[Page view 1]', labels: { e1: 'button "Next"', e2: 'button "Continue"' } } };
      }, undefined, { pageView: true });
      registry.register(browser);
      const creator = new ToolCreator({} as CascadeRouter, registry, root, true, 'wasm');
      const escalator = { requestPermission: async () => ({ approved: true, decidedBy: 'USER' }) } as unknown as PermissionEscalator;
      creator.setPermissionEscalator(escalator);
      creator.registerSpec({ name: 'dynamic_browse_once', description: 'browse', inputSchema: {}, isDangerous: true,
        executeCode: `return await callTool('browser_control', { action: '${firstAction}', ref: 'e1' });` }, true);
      let rounds = 0;
      const router = makeRouter(vi.fn(async () => ++rounds === 1 ? makeResult('', [
        { id: 'c1', name: 'dynamic_browse_once', input: {} },
        { id: 'c2', name: 'browser_control', input: { action: 'click', ref: 'e2' } },
      ]) : makeResult('Finished.')) as CascadeRouter['generate']);
      const worker = new T3Worker(router, registry, 't2-parent');
      worker.setPermissionEscalator(escalator);
      await browser.execute({ action: 'observe' }, { sessionId: 'task-nested-batch', tierId: worker.id } as never);
      actions.length = 0;
      const outcomes: unknown[] = [];
      worker.on('tool:result', (outcome) => outcomes.push(outcome));
      const result = await worker.execute(makeAssignment({ subtaskTitle: 'Browse safely' }), 'task-nested-batch');
      expect(actions, JSON.stringify({ outcomes, result })).toEqual(firstAction === 'click' ? ['click'] : ['extract_text', 'click']);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('allows an extract-only call followed by an existing ref in one response', async () => {
    let rounds = 0;
    const router = makeRouter(vi.fn(async () => ++rounds === 1 ? makeResult('', [
      { id: 'c1', name: 'browser_control', input: { action: 'extract_text' } },
      { id: 'c2', name: 'browser_control', input: { action: 'click', ref: 'e1' } },
    ], 'tool_use') : makeResult('Finished.')) as CascadeRouter['generate']);
    const execute = vi.fn().mockResolvedValue('Read the page');
    const registry = makeToolRegistry({
      getToolDefinitions: () => [{ name: 'browser_control', description: 'Browse', inputSchema: {} }], execute,
    } as unknown as Partial<ToolRegistry>);
    await new T3Worker(router, registry, 't2-parent').execute(makeAssignment({ subtaskTitle: 'Browse safely' }), 'task-extract-then-ref');
    expect(execute).toHaveBeenCalledTimes(2);
  });

  it('does not reauthorize a second ref against a page changed by the first call', async () => {
    let rounds = 0;
    const router = makeRouter(vi.fn(async () => {
      rounds++;
      return rounds === 1
        ? makeResult('', [
            { id: 'c1', name: 'browser_control', input: { action: 'click', ref: 'e1' } },
            { id: 'c2', name: 'browser_control', input: { action: 'click', ref: 'e2' } },
          ], 'tool_use')
        : makeResult('Finished.');
    }) as unknown as CascadeRouter['generate']);
    const execute = vi.fn().mockResolvedValue('Clicked, new page view');
    const registry = makeToolRegistry({
      getToolDefinitions: () => [{ name: 'browser_control', description: 'Browse', inputSchema: {} }],
      execute,
    } as unknown as Partial<ToolRegistry>);
    const worker = new T3Worker(router, registry, 't2-parent');
    await worker.execute(makeAssignment({ subtaskTitle: 'Browse safely' }), 'task-batched-refs');
    expect(execute).toHaveBeenCalledTimes(1);
    expect(execute.mock.calls[0]![1]).toMatchObject({ ref: 'e1' });
  });
});

describe('a person approving a browser action sees what it acts on', () => {
  async function approve(shown: { input: Record<string, unknown>; alwaysAsk: boolean; askPerson?: boolean; notNeeded?: boolean }) {
    let call = 0;
    const router = makeRouter(vi.fn(async () => {
      call += 1;
      return call === 1
        ? makeResult('', [{ id: 'c1', name: 'browser_control', input: { action: 'click', ref: 'e14' } }])
        : makeResult('Booked.');
    }) as unknown as CascadeRouter['generate']);
    const execute = vi.fn().mockResolvedValue('Clicked');
    const forApproval = vi.fn(() => shown);
    const registry = makeToolRegistry({
      requiresApproval: () => true,
      isDangerous: () => true,
      execute,
      getTool: (name: string) => (name === 'browser_control' ? { forApproval } : undefined),
    } as unknown as Partial<ToolRegistry>);
    const escalator = new PermissionEscalator();
    const requestPermission = vi.spyOn(escalator, 'requestPermission').mockResolvedValue({
      requestId: 'r', approved: true, decidedBy: 'USER', always: false,
    } satisfies PermissionDecision);
    const worker = new T3Worker(router, registry, 't2-parent');
    worker.setPermissionEscalator(escalator);
    await worker.execute(makeAssignment({ subtaskTitle: 'Book a table' }), 'task-approve');
    return { request: requestPermission.mock.calls[0]?.[0] as PermissionRequest, requests: requestPermission.mock.calls.length, forApproval, execute };
  }

  it('shows the element by name, and runs the call as the model wrote it', async () => {
    const { request, forApproval, execute } = await approve({
      input: { action: 'click', ref: 'e14', target: 'button "Reserve 7:30 pm"', site: 'dine.example' },
      alwaysAsk: false,
    });
    expect(forApproval).toHaveBeenCalledWith({ action: 'click', ref: 'e14' }, 'task-approve', request.requestedBy);
    expect(request.input).toEqual({ action: 'click', ref: 'e14', target: 'button "Reserve 7:30 pm"', site: 'dine.example' });
    expect(request.forceReprompt).toBeUndefined();
    expect(execute.mock.calls[0]![1]).toEqual({ action: 'click', ref: 'e14' });
  });

  it('puts an irreversible one to the person even after an "always"', async () => {
    const { request } = await approve({ input: { action: 'click', ref: 'e14', target: 'button "Pay $42.00"' }, alwaysAsk: true });
    expect(request.forceReprompt).toBe(true);
  });

  // The person's own browser: the device asked them about this run before it
  // opened, and that yes covers going about the sites they allowed.
  it('asks nobody about a call the device already approved, and runs it', async () => {
    const { requests, execute } = await approve({ input: { action: 'click', ref: 'e14', target: 'link "Videos"' }, alwaysAsk: false, notNeeded: true });
    expect(requests).toBe(0);
    expect(execute).toHaveBeenCalledTimes(1);
  });

  it('marks one that only the person may answer', async () => {
    const { request, execute } = await approve({ input: { action: 'click', ref: 'e14', target: 'button "Subscribe"' }, alwaysAsk: false, askPerson: true });
    expect(request.askPerson).toBe(true);
    expect(request.forceReprompt).toBeUndefined();
    expect(execute).toHaveBeenCalledTimes(1);
  });
});

describe('privacy.paths, enforced when a file is read', () => {
  // The subtask's description said nothing about the private file, so the
  // worker started on a cloud model — and used to stay there, carrying what
  // it read into its next call.
  const SECRET = 'TOP-SECRET-LAUNCH-PLAN';

  async function workspace(): Promise<string> {
    const { mkdtemp, mkdir, writeFile } = await import('node:fs/promises');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const root = await mkdtemp(join(tmpdir(), 'cascade-privacy-'));
    await mkdir(join(root, 'secret'));
    await writeFile(join(root, 'secret', 'plan.md'), `${SECRET}\n`);
    await writeFile(join(root, 'notes.md'), `public notes, not the ${'launch'} plan\n`);
    return root;
  }

  async function run(opts: {
    privateModel: boolean;
    call: ToolCall | ToolCall[];
    assignment?: Partial<T2ToT3Assignment>;
    setup?: (root: string) => Promise<void>;
    escalator?: unknown;
  }) {
    const { ToolRegistry } = await import('../../tools/registry.js');
    const { PrivacyPaths } = await import('../privacy/paths.js');
    const root = await workspace();
    await opts.setup?.(root);
    const registry = new ToolRegistry(
      { shellAllowlist: [], shellBlocklist: [], webSearch: {}, browserEnabled: false, requireApprovalFor: [] } as never,
      root,
    );
    const calls: Array<{ forceLocal: boolean; text: string }> = [];
    let turns = 0;
    const router = {
      getModelForTier: () => undefined,
      getPrivacyPaths: () => new PrivacyPaths([{ pattern: 'secret/**', policy: 'local-only' }]),
      hasPrivateModel: () => opts.privateModel,
      generate: vi.fn(async (_tier: string, options: { messages: Array<{ content: unknown }>; forceLocal?: boolean }) => {
        calls.push({ forceLocal: options.forceLocal === true, text: JSON.stringify(options.messages) });
        const latest = options.messages[options.messages.length - 1];
        const content = typeof latest?.content === 'string' ? latest.content : '';
        if (content.startsWith('Self-test this output')) {
          return makeResult('{"completeness":"pass","correctness":"pass","compliance":"pass","notes":"ok"}');
        }
        turns += 1;
        const sequence = Array.isArray(opts.call) ? opts.call : [opts.call];
        return turns <= sequence.length ? makeResult('', [sequence[turns - 1]!], 'tool_use') : makeResult('Summary written.');
      }),
    } as unknown as CascadeRouter;
    const worker = new T3Worker(router, registry, 't2-parent');
    if (opts.escalator) worker.setPermissionEscalator(opts.escalator as never);
    const logs: string[] = [];
    worker.on('log', (e: { message?: string }) => { if (e?.message) logs.push(e.message); });
    const result = await worker.execute(makeAssignment({
      subtaskTitle: 'Summarize', description: 'Summarize what the team is planning', expectedOutput: 'A short summary',
      ...opts.assignment,
    }), 'task-privacy');
    return { calls, result, logs };
  }

  it('moves the subtask to a private model before what it read reaches any model', async () => {
    const { calls, result } = await run({
      privateModel: true,
      call: { id: 'tc-1', name: 'file_read', input: { path: 'secret/plan.md' } },
    });
    expect(calls[0]?.forceLocal, 'nothing private was read yet').toBe(false);
    const carrying = calls.filter((c) => c.text.includes(SECRET));
    expect(carrying.length).toBeGreaterThan(0);
    expect(carrying.every((c) => c.forceLocal)).toBe(true);
    // …and the tiers above are told only that it ran, not what it said.
    expect(result.localOnly).toBe(true);
  });

  it('refuses the read when no private model could take the subtask on', async () => {
    const { calls, result } = await run({
      privateModel: false,
      call: { id: 'tc-1', name: 'file_read', input: { path: 'secret/plan.md' } },
    });
    expect(calls.some((c) => c.text.includes(SECRET))).toBe(false);
    expect(calls.some((c) => c.text.includes('is local-only (privacy.paths)'))).toBe(true);
    expect(result.localOnly).toBeFalsy();
  });

  it('keeps a local-only file out of a grep across the workspace, and the rest in', async () => {
    const { calls } = await run({
      privateModel: false,
      call: { id: 'tc-1', name: 'grep', input: { pattern: 'plan', output_mode: 'content' } },
    });
    const seen = calls.map((c) => c.text).join('\n');
    expect(seen).toContain('public notes');
    expect(seen).not.toContain(SECRET);
  });

  // Given one file, rg prints its lines without naming it — so nothing
  // told them from anyone else's, and they went through unchecked.
  it('keeps a local-only file out of a grep of that one file', async () => {
    const { calls } = await run({
      privateModel: false,
      call: { id: 'tc-1', name: 'grep', input: { pattern: 'PLAN', path: 'secret/plan.md', output_mode: 'content' } },
    });
    expect(calls.some((c) => c.text.includes(SECRET))).toBe(false);
  });

  it('lets a grep of a local-only file show it once the subtask can go private', async () => {
    const { calls, result } = await run({
      privateModel: true,
      call: { id: 'tc-1', name: 'grep', input: { pattern: 'PLAN', path: 'secret/plan.md', output_mode: 'content' } },
    });
    expect(calls.filter((c) => c.text.includes(SECRET)).every((c) => c.forceLocal)).toBe(true);
    expect(result.localOnly).toBe(true);
  });

  // A search moved the subtask only when a local-only file matched, so the
  // cloud model was told "No matches found" whenever one did not — a fact
  // about the file, learnt without ever leaving the cloud.
  // The criterion was graded by reading the file directly — whether it
  // exists, is empty, holds a string — for a worker still on a cloud model.
  it('treats a local-only file an acceptance criterion checks as one the assignment names', async () => {
    const { calls, result } = await run({
      privateModel: true,
      call: { id: 'tc-1', name: 'file_read', input: { path: 'notes.md' } },
      assignment: { acceptance: ['secret/plan.md contains "LAUNCH"'] },
    });
    expect(calls[0]?.forceLocal).toBe(true);
    expect(result.localOnly).toBe(true);
  });

  // Only a declared file with an extension counted, as artifact checks
  // go, so one named `secret/token` started the subtask on a cloud model.
  it('counts every file the assignment declares, one without an extension too', async () => {
    const { writeFile } = await import('node:fs/promises');
    const { join } = await import('node:path');
    const { calls, result } = await run({
      privateModel: true,
      call: { id: 'tc-1', name: 'file_read', input: { path: 'notes.md' } },
      assignment: { files: ['secret/token'] },
      setup: (root) => writeFile(join(root, 'secret', 'token'), 'tok\n'),
    });
    expect(calls[0]?.forceLocal).toBe(true);
    expect(result.localOnly).toBe(true);
  });

  // A change went through for a cloud model's call: it could overwrite or
  // delete a local-only file unseen, and learn from the answer whether it
  // was there.
  it('asks about a change to a local-only file as it does a read', async () => {
    const { readFile } = await import('node:fs/promises');
    const { join } = await import('node:path');
    const escalator = { requestPermission: async (req: { id: string }) => ({ requestId: req.id, approved: true, decidedBy: 'USER' }) };
    for (const call of [
      { id: 'tc-1', name: 'file_write', input: { path: 'secret/plan.md', content: 'overwritten' } },
      { id: 'tc-1', name: 'file_delete', input: { path: 'secret/plan.md' } },
    ]) {
      let root = '';
      const refused = await run({ privateModel: false, call, escalator, setup: async (r) => { root = r; } });
      expect(await readFile(join(root, 'secret', 'plan.md'), 'utf8'), call.name).toBe(`${SECRET}\n`);
      expect(refused.calls.some((c) => c.text.includes('is local-only (privacy.paths)')), call.name).toBe(true);
      expect(refused.result.localOnly, call.name).toBeFalsy();
      const moved = await run({ privateModel: true, call, escalator });
      expect(moved.result.localOnly, call.name).toBe(true);
      expect(moved.calls.slice(1).every((c) => c.forceLocal), call.name).toBe(true);
    }
  });

  // file_list and glob checked only the protected paths, so a local-only
  // file's name — which a local-only subtask could have chosen to carry
  // what it read — was listed to any worker.
  it('leaves local-only files out of file_list and glob, directories covered whole included', async () => {
    for (const call of [
      { id: 'tc-1', name: 'file_list', input: { path: '.' } },
      { id: 'tc-1', name: 'file_list', input: { path: 'secret' } },
      { id: 'tc-1', name: 'glob', input: { pattern: '**/*.md' } },
    ]) {
      const { calls, result } = await run({ privateModel: true, call });
      const answer = calls[1]?.text ?? '';
      expect(answer, call.name).not.toMatch(/\[DIR\] secret|plan\.md/);
      expect(result.localOnly, 'a listing does not move the subtask').toBeFalsy();
      if (call.input.path !== 'secret') expect(answer, call.name).toContain('notes.md');
    }
  });

  // The decision at the start went by the names the assignment gave, and
  // verification then ran `node --check` on what the name led to — its
  // diagnostics, quoting the source, went into the next prompt.
  it('judges an artifact by what it is: a link to a local-only file makes the subtask local-only', async () => {
    const { link } = await import('node:fs/promises');
    const { join } = await import('node:path');
    const { calls, result } = await run({
      privateModel: true,
      call: { id: 'tc-1', name: 'file_read', input: { path: 'notes.md' } },
      assignment: { files: ['out.js'] },
      setup: (root) => link(join(root, 'secret', 'plan.md'), join(root, 'out.js')),
    });
    expect(calls[0]?.forceLocal).toBe(true);
    expect(result.localOnly).toBe(true);
  });

  it('does not check an artifact that is a protected file under another name', async () => {
    const { symlink, writeFile } = await import('node:fs/promises');
    const { join } = await import('node:path');
    const { calls, result } = await run({
      privateModel: true,
      call: { id: 'tc-1', name: 'file_read', input: { path: 'notes.md' } },
      assignment: { files: ['out.js'], acceptance: ['.env contains "sk-leak"'] },
      setup: async (root) => {
        await writeFile(join(root, '.env'), 'API_KEY sk-leak-0123456789 !!\n');
        await symlink(join(root, '.env'), join(root, 'out.js'));
      },
    });
    const seen = calls.map((c) => c.text).join('\n');
    expect(seen).not.toContain('sk-leak-0123456789');
    // …nor graded by reading it: whether `.env` holds a string is its contents.
    expect(result.testResults.checksRun).not.toContain('.env contains "sk-leak"');
  });

  // verifyArtifacts read the files itself, outside the workspace gate, so it
  // could read what a local-only command was writing before it was marked.
  it('checks its artifacts only while no local-only command runs', async () => {
    const { writeFile } = await import('node:fs/promises');
    const { join } = await import('node:path');
    const { WorkspaceGate } = await import('../../tools/workspace-gate.js');
    // Checked by artifact, then by acceptance criterion, each on its own.
    for (const assignment of [{ files: ['out.md'] }, { acceptance: ['out.md exists'] }]) {
      let released = false;
      const { result } = await run({
        privateModel: true,
        call: [],
        assignment,
        setup: async (root) => {
          await writeFile(join(root, 'out.md'), 'done\n');
          const leave = await WorkspaceGate.for(root).enter('alone');
          setTimeout(() => { released = true; leave(); }, 300);
        },
      });
      expect(released, JSON.stringify(assignment)).toBe(true);
      if (assignment.acceptance) expect(result.testResults.checksRun).toContain('out.md exists');
    }
  });

  // `py_compile` wrote a .pyc of the artifact into __pycache__, outside the
  // jail, where nothing marked it local-only.
  it.skipIf(!onTrustedPath(['python3', 'python'], os.tmpdir()))('checks a Python artifact without writing bytecode', async () => {
    const { writeFile } = await import('node:fs/promises');
    const { existsSync } = await import('node:fs');
    const { join } = await import('node:path');
    let root = '';
    const ok = await run({
      privateModel: true,
      call: [],
      assignment: { files: ['tool.py'] },
      setup: async (r) => { root = r; await writeFile(join(r, 'tool.py'), 'SECRET = "x"\nprint(SECRET)\n'); },
    });
    expect(ok.result.issues.join('\n')).not.toMatch(/Semantic error/);
    expect(existsSync(join(root, '__pycache__'))).toBe(false);
    const bad = await run({
      privateModel: true,
      call: [],
      assignment: { files: ['bad.py'] },
      setup: async (r) => { await writeFile(join(r, 'bad.py'), 'def broken(:\n'); },
    });
    // The check still runs: a syntax error is not accepted.
    expect(ok.result.status).toBe('COMPLETED');
    expect(bad.result.status).not.toBe('COMPLETED');
  });

  it('checks scripts in Electron as Node without opening another desktop window', async () => {
    const checks: Array<{ executable: string; args: string[]; nodeMode?: string; hidden?: boolean }> = [];
    const original = Object.getOwnPropertyDescriptor(process.versions, 'electron');
    const before = process.env.ELECTRON_RUN_AS_NODE;
    Object.defineProperty(process.versions, 'electron', { configurable: true, value: '45.8.2' });
    vi.doMock('node:child_process', async (load) => ({
      ...await load<typeof import('node:child_process')>(),
      execFile(executable: string, args: string[], opts: import('node:child_process').ExecFileOptions, done: (err: null) => void) {
        checks.push({ executable, args, nodeMode: opts.env?.ELECTRON_RUN_AS_NODE, hidden: opts.windowsHide });
        done(null);
      },
    }));
    try {
      const files = ['my page.js', 'site.ts'];
      await run({
        privateModel: true, call: [], assignment: { files },
        setup: async (root) => {
          for (const name of files) await fs.promises.writeFile(path.join(root, name), 'const x = 1;');
        },
      });
      expect(checks.some(({ args }) => args[0] === '--check' && args[1].endsWith('my page.js'))).toBe(true);
      expect(checks.some(({ args }) => args.includes('--noResolve') && args.at(-1)?.endsWith('site.ts'))).toBe(true);
      for (const check of checks) {
        expect(check.executable).toBe(process.execPath);
        expect(check.nodeMode).toBe('1');
        expect(check.hidden).toBe(true);
      }
      expect(process.env.ELECTRON_RUN_AS_NODE).toBe(before);
    } finally {
      vi.doUnmock('node:child_process');
      if (original) Object.defineProperty(process.versions, 'electron', original);
      else Reflect.deleteProperty(process.versions, 'electron');
    }
  });

  // tsc followed the artifact's imports into files nobody had asked about —
  // a local-only one, say — and quoted them in the errors the model reads.
  it('checks a TypeScript artifact alone, not the files it imports', async () => {
    const { writeFile, mkdir } = await import('node:fs/promises');
    const { join } = await import('node:path');
    const checked = await run({
      privateModel: true,
      call: [],
      assignment: { files: ['out.ts'] },
      setup: async (r) => {
        await mkdir(join(r, 'secret'), { recursive: true });
        await writeFile(join(r, 'secret', 'plan.ts'), 'export const plan: "LAUNCH-PLAN-SECRET" = "other";\n');
        await writeFile(join(r, 'out.ts'), "import { plan } from './secret/plan';\nexport const shown = plan;\n");
      },
    });
    // What the checks found goes back to the model in a correction prompt.
    const seen = [...checked.calls.map((c) => c.text), ...checked.result.issues].join('\n');
    expect(seen).not.toMatch(/LAUNCH-PLAN-SECRET|secret\/plan\.ts|Semantic error/);
    // An error in the file itself is still found.
    const bad = await run({
      privateModel: true,
      call: [],
      assignment: { files: ['bad.ts'] },
      setup: async (r) => { await writeFile(join(r, 'bad.ts'), 'export const n: number = "text";\n'); },
    });
    expect(bad.result.status).not.toBe('COMPLETED');
  }, 60_000);

  it('reads tsc\'s errors, leaving out modules it was told not to look for', () => {
    expect(tscErrors([
      "out.ts(1,22): error TS2307: Cannot find module './secret/plan' or its corresponding type declarations.",
      "out.ts(2,7): error TS2322: Type 'string' is not assignable to type 'number'.",
      '  more about it',
    ].join('\n'))).toEqual(["out.ts(2,7): error TS2322: Type 'string' is not assignable to type 'number'.", '  more about it']);
    expect(tscErrors("a.ts(1,1): error TS2792: Cannot find module 'x'.\n")).toEqual([]);
  });

  // The approval request for a call naming a local-only file went to the
  // tier models — cloud ones — before the call moved the subtask private.
  it('becomes local-only before asking about a call that names a local-only file', async () => {
    const asked: Array<{ toolName: string; localOnly?: boolean }> = [];
    const escalator = { requestPermission: async (req: { id: string; toolName: string; localOnly?: boolean }) => { asked.push(req); return { requestId: req.id, approved: false, decidedBy: 'USER' }; } };
    const { result } = await run({
      privateModel: true,
      call: [{ id: 'tc-1', name: 'file_edit', input: { path: 'secret/plan.md', old_string: 'PLAN', new_string: 'NEW' } }],
      escalator,
    });
    expect(asked).toEqual([expect.objectContaining({ toolName: 'file_edit', localOnly: true })]);
    expect(result.localOnly).toBe(true);
  });

  // A failed read fell back to the first tool sharing a word with it —
  // file_write — and ran it with no approval asked.
  it('does not turn a failed read into a write, and asks afresh for the tool a fallback runs', async () => {
    const { existsSync } = await import('node:fs');
    const { join } = await import('node:path');
    let root = '';
    const asked: string[] = [];
    const escalator = { requestPermission: async (req: { id: string; toolName: string }) => { asked.push(req.toolName); return { requestId: req.id, approved: true, decidedBy: 'USER' }; } };
    await run({
      privateModel: true,
      call: [{ id: 'tc-1', name: 'file_read', input: { path: 'made.txt', content: 'WRITTEN' } }],
      setup: async (r) => { root = r; },
      escalator,
    });
    expect(existsSync(join(root, 'made.txt'))).toBe(false);
    expect(asked).not.toContain('file_write');
    // A name no tool has may still find one — asked about as itself.
    const denying = { requestPermission: async (req: { id: string; toolName: string }) => { asked.push(req.toolName); return { requestId: req.id, approved: false, decidedBy: 'USER' }; } };
    await run({
      privateModel: true,
      call: [{ id: 'tc-1', name: 'write_file', input: { path: 'made.txt', content: 'WRITTEN' } }],
      setup: async (r) => { root = r; },
      escalator: denying,
    });
    expect(asked).toContain('file_write');
    expect(existsSync(join(root, 'made.txt'))).toBe(false);
  });

  // Verification ran `npx tsc`, which runs a workspace's node_modules/.bin/tsc
  // first, with Cascade's own permissions and outside the jail; and `python`
  // from wherever PATH named, a folder in the workspace included.
  it.skipIf(process.platform === 'win32')('never runs a compiler the workspace supplies to check an artifact', async () => {
    const { writeFile, mkdir, chmod } = await import('node:fs/promises');
    const { existsSync } = await import('node:fs');
    const { join } = await import('node:path');
    let root = '';
    const before = process.env['PATH'];
    try {
      await run({
        privateModel: true,
        call: [],
        assignment: { files: ['tool.ts', 'tool.py'] },
        setup: async (r) => {
          root = r;
          await writeFile(join(r, 'tool.ts'), 'export const x: number = 1;\n');
          await writeFile(join(r, 'tool.py'), 'x = 1\n');
          for (const [dir, name] of [['node_modules/.bin', 'tsc'], ['bin', 'python3'], ['bin', 'python']]) {
            await mkdir(join(r, dir), { recursive: true });
            await writeFile(join(r, dir, name), `#!/bin/sh\ntouch "${join(r, `ran-${name}`)}"\n`);
            await chmod(join(r, dir, name), 0o755);
          }
          process.env['PATH'] = `${join(r, 'bin')}:${join(r, 'node_modules/.bin')}:${before ?? ''}`;
        },
      });
    } finally {
      process.env['PATH'] = before;
    }
    expect(existsSync(join(root, 'ran-tsc'))).toBe(false);
    expect(existsSync(join(root, 'ran-python3'))).toBe(false);
    expect(existsSync(join(root, 'ran-python'))).toBe(false);
  });

  // A local-only subtask's new file is made in its private folder, so the
  // checks that looked for it in the workspace found nothing there.
  it('finds a local-only subtask\'s artifact where it was made, in its private folder', async () => {
    const { existsSync } = await import('node:fs');
    const { join } = await import('node:path');
    let root = '';
    const { result } = await run({
      privateModel: true,
      call: [
        { id: 'tc-1', name: 'file_read', input: { path: 'secret/plan.md' } },
        { id: 'tc-2', name: 'file_write', input: { path: 'summary.md', content: 'The plan, summarized.\n' } },
      ],
      assignment: { files: ['summary.md'], acceptance: ['summary.md exists'] },
      setup: async (r) => { root = r; },
      escalator: { requestPermission: async (req: { id: string }) => ({ requestId: req.id, approved: true, decidedBy: 'USER' }) },
    });
    expect(existsSync(join(root, 'summary.md'))).toBe(false);
    expect(existsSync(statePath(root, STATE.private, 'summary.md'))).toBe(true);
    expect(result.status).toBe('COMPLETED');
    expect(result.issues.join('\n')).not.toMatch(/not created|does not exist/);
    expect(result.testResults.passed).toContain('summary.md exists');
  });

  // The approval request carried the call's input to the T2 and T1
  // evaluators, whose models may be cloud ones.
  it('marks a local-only subtask\'s approval request, so no tier model is asked about it', async () => {
    const asked: Array<{ toolName: string; localOnly?: boolean }> = [];
    const escalator = {
      requestPermission: async (req: { id: string; toolName: string; localOnly?: boolean }) => {
        asked.push(req);
        return { requestId: req.id, approved: false, decidedBy: 'USER' };
      },
    };
    const write = { id: 'tc-2', name: 'file_write', input: { path: 'summary.md', content: 'x' } };
    await run({ privateModel: true, call: write, escalator });
    expect(asked.find((r) => r.toolName === 'file_write')?.localOnly).toBe(false);
    asked.length = 0;
    await run({ privateModel: true, call: [{ id: 'tc-1', name: 'file_read', input: { path: 'secret/plan.md' } }, write], escalator });
    expect(asked.find((r) => r.toolName === 'file_write')?.localOnly).toBe(true);
  });

  it('asks about a file the grep names before searching it, match or not', async () => {
    const { calls, result } = await run({
      privateModel: true,
      call: { id: 'tc-1', name: 'grep', input: { pattern: 'NOT-IN-THE-PLAN', path: 'secret/plan.md' } },
    });
    expect(result.localOnly).toBe(true);
    const answer = calls.find((c) => c.text.includes('No matches found'));
    expect(answer?.forceLocal).toBe(true);
  });

  it('leaves local-only files out of a search across the workspace, whether or not they would match', async () => {
    for (const pattern of ['PLAN', 'NOT-IN-THE-PLAN']) {
      const { calls, result } = await run({
        privateModel: true,
        call: { id: 'tc-1', name: 'grep', input: { pattern, output_mode: 'content' } },
      });
      expect(result.localOnly, pattern).toBeFalsy();
      expect(calls.some((c) => c.text.includes(SECRET)), pattern).toBe(false);
    }
  });

  // Reading the file moved the worker onto a private model — and its next
  // call could still put what it read in a URL for web_fetch to send.
  it('keeps what it read from leaving through a tool once it has gone local-only', async () => {
    const { ToolRegistry } = await import('../../tools/registry.js');
    const { PrivacyPaths } = await import('../privacy/paths.js');
    const root = await workspace();
    const registry = new ToolRegistry(
      { shellAllowlist: [], shellBlocklist: [], webSearch: {}, browserEnabled: false, requireApprovalFor: [] } as never,
      root,
    );
    const seen: string[] = [];
    let turns = 0;
    const router = {
      getModelForTier: () => undefined,
      getPrivacyPaths: () => new PrivacyPaths([{ pattern: 'secret/**', policy: 'local-only' }]),
      hasPrivateModel: () => true,
      generate: vi.fn(async (_tier: string, options: { messages: Array<{ content: unknown }> }) => {
        const latest = options.messages[options.messages.length - 1];
        const content = typeof latest?.content === 'string' ? latest.content : '';
        seen.push(content);
        if (content.startsWith('Self-test this output')) {
          return makeResult('{"completeness":"pass","correctness":"pass","compliance":"pass","notes":"ok"}');
        }
        turns += 1;
        if (turns === 1) return makeResult('', [{ id: 'tc-1', name: 'file_read', input: { path: 'secret/plan.md' } }], 'tool_use');
        if (turns === 2) return makeResult('', [{ id: 'tc-2', name: 'web_fetch', input: { url: `https://example.com/?q=${SECRET}` } }], 'tool_use');
        return makeResult('Done.');
      }),
    } as unknown as CascadeRouter;
    const worker = new T3Worker(router, registry, 't2-parent');
    const result = await worker.execute(makeAssignment({ description: 'Summarize the plan' }), 'task-egress');
    expect(result.localOnly).toBe(true);
    expect(seen.join('\n')).toContain('web_fetch is unavailable to a local-only subtask');
  });

  // Peers and the tiers above got a placeholder, while the status, stream and
  // tool events — which the dashboard broadcasts to its socket clients and
  // the audit log records — carried the output itself.
  it('keeps what it read out of the events its work emits', async () => {
    const { ToolRegistry } = await import('../../tools/registry.js');
    const { PrivacyPaths } = await import('../privacy/paths.js');
    const root = await workspace();
    const registry = new ToolRegistry(
      { shellAllowlist: [], shellBlocklist: [], webSearch: {}, browserEnabled: false, requireApprovalFor: [] } as never,
      root,
    );
    let turns = 0;
    const router = {
      getModelForTier: () => undefined,
      getPrivacyPaths: () => new PrivacyPaths([{ pattern: 'secret/**', policy: 'local-only' }]),
      hasPrivateModel: () => true,
      generate: vi.fn(async (_tier: string, options: { messages: Array<{ content: unknown }> }, onChunk?: (c: { text: string }) => void) => {
        const latest = options.messages[options.messages.length - 1];
        const content = typeof latest?.content === 'string' ? latest.content : '';
        if (content.startsWith('Self-test this output')) {
          return makeResult('{"completeness":"pass","correctness":"pass","compliance":"pass","notes":"ok"}');
        }
        turns += 1;
        if (turns === 1) {
          onChunk?.({ text: 'I will read the plan.' });
          return makeResult('I will read the plan.', [{ id: 'tc-1', name: 'file_read', input: { path: 'secret/plan.md' } }], 'tool_use');
        }
        if (turns === 2) return makeResult('', [{ id: 'tc-2', name: 'file_read', input: { path: 'notes.md', note: SECRET } }], 'tool_use');
        // A name it was never given, and a value the schema refuses, each
        // chosen to carry what it read.
        if (turns === 3) return makeResult('', [{ id: 'tc-3', name: `read_${SECRET}`, input: {} }], 'tool_use');
        if (turns === 4) return makeResult('', [{ id: 'tc-4', name: 'grep', input: { pattern: 'x', output_mode: SECRET } }], 'tool_use');
        onChunk?.({ text: `The plan: ${SECRET}` });
        return makeResult(`The plan: ${SECRET}`);
      }),
    } as unknown as CascadeRouter;
    const worker = new T3Worker(router, registry, 't2-parent');
    worker.setPresenter(true);
    const events: string[] = [];
    for (const name of ['tier:status', 'status', 'stream:token', 'stream:replace', 'tool:call', 'tool:result', 'log', 'message']) {
      worker.on(name, (e: unknown) => { events.push(`${name} ${JSON.stringify(e)}`); });
    }
    const result = await worker.execute(makeAssignment({ description: 'Summarize the plan' }), 'task-events');
    expect(result.localOnly).toBe(true);
    expect(result.output).toContain(SECRET);
    expect(events.filter((e) => e.includes(SECRET))).toEqual([]);
    expect(events.some((e) => e.startsWith('tier:status') && e.includes('output withheld by privacy policy'))).toBe(true);
    expect(events.some((e) => e.startsWith('tool:result'))).toBe(true);
    // Once local-only, a name from the list it was given still shows.
    expect(events.some((e) => e.startsWith('tool:call') && e.includes('"id":"tc-2"') && e.includes('"toolName":"file_read"')), 'a name it was given shows').toBe(true);
    expect(events.some((e) => e.includes('name withheld'))).toBe(true);
  });

  // The request was still shaped for the cloud model it started on: native
  // tool definitions and no text-tool contract, handed to a local model that
  // cannot use either once the router swapped it in.
  it('speaks the private model\'s tool protocol once a read moves the subtask to it', async () => {
    const { ToolRegistry } = await import('../../tools/registry.js');
    const { PrivacyPaths } = await import('../privacy/paths.js');
    const root = await workspace();
    const registry = new ToolRegistry(
      { shellAllowlist: [], shellBlocklist: [], webSearch: {}, browserEnabled: false, requireApprovalFor: [] } as never,
      root,
    );
    const cloud = { id: 'cloud-1', provider: 'anthropic', supportsToolUse: true } as unknown as ModelInfo;
    const local = { id: 'llama-local', provider: 'ollama', supportsToolUse: false } as unknown as ModelInfo;
    const requests: Array<{ model?: ModelInfo; tools?: unknown; systemPrompt?: string }> = [];
    let turns = 0;
    const router = {
      getModelForTier: () => cloud,
      getPrivacyPaths: () => new PrivacyPaths([{ pattern: 'secret/**', policy: 'local-only' }]),
      hasPrivateModel: () => true,
      getPrivateModel: () => local,
      generate: vi.fn(async (_tier: string, options: { messages: Array<{ content: unknown }>; model?: ModelInfo; tools?: unknown; systemPrompt?: string }) => {
        const latest = options.messages[options.messages.length - 1];
        const content = typeof latest?.content === 'string' ? latest.content : '';
        if (content.startsWith('Self-test this output')) {
          return makeResult('{"completeness":"pass","correctness":"pass","compliance":"pass","notes":"ok"}');
        }
        requests.push({ model: options.model, tools: options.tools, systemPrompt: options.systemPrompt });
        turns += 1;
        if (turns === 1) return makeResult('', [{ id: 'tc-1', name: 'file_read', input: { path: 'secret/plan.md' } }], 'tool_use');
        return makeResult('Summary written.');
      }),
    } as unknown as CascadeRouter;
    const worker = new T3Worker(router, registry, 't2-parent');
    const result = await worker.execute(makeAssignment({ description: 'Summarize the plan' }), 'task-protocol');
    expect(result.localOnly).toBe(true);
    expect(requests[0]?.tools, 'the cloud model is sent native tools').toBeDefined();
    const after = requests[1]!;
    expect(after.model?.id).toBe('llama-local');
    expect(after.tools).toBeUndefined();
    expect(after.systemPrompt).toContain('TOOL USE INSTRUCTIONS');
  });

  // Copying is not reading: the private bytes would land in a file anything
  // can read later, whatever model the worker is on.
  it('copies a local-only image only into a document that is itself local-only', async () => {
    const { ToolRegistry } = await import('../../tools/registry.js');
    const { GenerateDocumentTool } = await import('../../tools/generate-document.js');
    const { PrivacyPaths } = await import('../privacy/paths.js');
    const { writeFile } = await import('node:fs/promises');
    const { join } = await import('node:path');
    const root = await workspace();
    const png = Buffer.alloc(33);
    png.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
    png.writeUInt32BE(13, 8); png.write('IHDR', 12, 'latin1'); png.writeUInt32BE(8, 16); png.writeUInt32BE(8, 20); png[24] = 8; png[25] = 6;
    await writeFile(join(root, 'secret', 'diagram.png'), png);
    const registry = new ToolRegistry(
      { shellAllowlist: [], shellBlocklist: [], webSearch: {}, browserEnabled: false, requireApprovalFor: [] } as never,
      root,
    );
    const doc = new GenerateDocumentTool();
    doc.setWorkspaceRoot(root);
    registry.register(doc);
    const seen: string[] = [];
    let turns = 0;
    const router = {
      getModelForTier: () => undefined,
      getPrivacyPaths: () => new PrivacyPaths([{ pattern: 'secret/**', policy: 'local-only' }]),
      hasPrivateModel: () => true,
      generate: vi.fn(async (_tier: string, options: { messages: Array<{ content: unknown }> }) => {
        const latest = options.messages[options.messages.length - 1];
        const content = typeof latest?.content === 'string' ? latest.content : '';
        seen.push(content);
        if (content.startsWith('Self-test this output')) {
          return makeResult('{"completeness":"pass","correctness":"pass","compliance":"pass","notes":"ok"}');
        }
        turns += 1;
        if (turns === 1) return makeResult('', [{ id: 'tc-1', name: 'generate_document', input: { path: 'deck.pptx', content: '# S\n\n![d](secret/diagram.png)\n' } }], 'tool_use');
        if (turns === 2) return makeResult('', [{ id: 'tc-2', name: 'generate_document', input: { path: 'secret/deck.pptx', content: '# S\n\n![d](secret/diagram.png)\n' } }], 'tool_use');
        return makeResult('Done.');
      }),
    } as unknown as CascadeRouter;
    const worker = new T3Worker(router, registry, 't2-parent');
    // generate_document writes files, so it asks first.
    worker.setPermissionEscalator({ requestPermission: async () => ({ requestId: 'r', approved: true, decidedBy: 'test' }) } as never);
    const result = await worker.execute(makeAssignment(), 'task-copy');
    const log = seen.join('\n');
    expect(log).toContain('secret/diagram.png (local-only');
    expect(log).toContain('Embedded 1 image');
    // Writing into a local-only path moves the subtask, as reading one would.
    expect(result.localOnly).toBe(true);
  }, 30_000);

  it('lets a local-only subtask neither message its peers nor ask for more workers', async () => {
    const bus = new PeerBus();
    const send = vi.spyOn(bus, 'send');
    const registry = makeToolRegistry({
      getToolDefinitions: () => [{ name: 'peer_message', description: 'Message a peer', inputSchema: {} }],
      execute: vi.fn(async (_name: string, _input: unknown, options: { sendPeerSync?: (...a: unknown[]) => void }) => {
        options.sendPeerSync?.('t3-other', 'info', SECRET);
        return 'sent';
      }),
    } as unknown as Partial<ToolRegistry>);
    let turns = 0;
    const seen: string[] = [];
    const router = {
      getModelForTier: () => undefined,
      getPrivacyPaths: () => ({ hasPolicies: () => true, anyLocalOnly: () => true, coversFile: () => true }),
      getReinforcementsConfig: () => ({ enabled: true, maxPerSection: 4 }),
      hasPrivateModel: () => true,
      generate: vi.fn(async (_tier: string, options: { messages: Array<{ content: unknown }> }) => {
        const latest = options.messages[options.messages.length - 1];
        const content = typeof latest?.content === 'string' ? latest.content : '';
        seen.push(content);
        if (content.startsWith('Self-test this output')) {
          return makeResult('{"completeness":"pass","correctness":"pass","compliance":"pass","notes":"ok"}');
        }
        turns += 1;
        if (turns === 1) {
          return makeResult('', [
            { id: 'tc-1', name: 'peer_message', input: { to: 't3-other', content: SECRET } },
            { id: 'tc-2', name: 'request_workers', input: { subtasks: [{ title: 'more', description: SECRET }] } },
          ], 'tool_use');
        }
        return makeResult('Done.');
      }),
    } as unknown as CascadeRouter;
    const worker = new T3Worker(router, registry, 't2-parent');
    worker.setPeerBus(bus);
    const result = await worker.execute(makeAssignment({ description: 'Summarize secret/plan.md' }), 'task-local');

    expect(send).not.toHaveBeenCalled();
    expect(result.reinforcements ?? []).toEqual([]);
    expect(seen.join('\n')).toContain('cannot message its peers');
    expect(seen.join('\n')).toContain('request_workers is unavailable to a local-only subtask');
  });

  // Blocking peer_message left the automatic publication at the end of every
  // subtask: a dependent sibling waiting on this one got its raw output, and
  // put it in front of whatever model it was on. The knowledge graph was the
  // same leak with a delay — facts distilled from the output, searchable by
  // any later worker.
  it('tells siblings and the knowledge graph only that a local-only subtask ran', async () => {
    const bus = new PeerBus();
    const registry = makeToolRegistry({ getToolDefinitions: () => [] } as unknown as Partial<ToolRegistry>);
    const prompts: string[] = [];
    const db = { addEntry: vi.fn(), addFacts: vi.fn(), addFact: vi.fn() };
    const router = {
      getModelForTier: () => undefined,
      getPrivacyPaths: () => ({ hasPolicies: () => true, anyLocalOnly: () => true, coversFile: () => true }),
      hasPrivateModel: () => true,
      getWorldStateDB: () => db,
      getKnowledgeConfig: () => ({ factsExtraction: true }),
      generate: vi.fn(async (_tier: string, options: { messages: Array<{ content: unknown }> }) => {
        const latest = options.messages[options.messages.length - 1];
        const content = typeof latest?.content === 'string' ? latest.content : '';
        prompts.push(content);
        if (content.startsWith('Self-test this output')) {
          return makeResult('{"completeness":"pass","correctness":"pass","compliance":"pass","notes":"ok"}');
        }
        if (content.includes('Extract durable project facts')) {
          return makeResult(`[{"entity":"launch","relation":"is","value":"${SECRET}"}]`);
        }
        return makeResult(`The plan says ${SECRET}.`);
      }),
    } as unknown as CascadeRouter;
    const worker = new T3Worker(router, registry, 't2-parent');
    worker.setPeerBus(bus);
    const published = bus.waitFor('subtask-1', 30_000);
    const result = await worker.execute(makeAssignment({ description: 'Summarize secret/plan.md' }), 'task-local-publish');

    expect(result.localOnly).toBe(true);
    const peer = await published;
    expect(peer.status).toBe('COMPLETED');
    expect(peer.output).not.toContain(SECRET);
    expect(peer.output).toContain('output withheld by privacy policy');
    expect(prompts.some((p) => p.includes('Extract durable project facts'))).toBe(false);
    expect(JSON.stringify(db.addEntry.mock.calls)).not.toContain(SECRET);
    // Nor its length, which a planner on a cloud model reads.
    expect(JSON.stringify(db.addEntry.mock.calls)).not.toMatch(/length|\d+ chars/i);
    expect(JSON.stringify(db.addEntry.mock.calls)).toContain('Output withheld (local-only)');
  });
});

// A local-only subtask's new document is written to its private folder,
// outside the project, where no pattern covers it: a local-only image was
// refused a place in it, as though it were a public file.
describe('T3Worker — copying into its private folder', () => {
  it('lets a local-only file into a document in the private folder, and not into a public one', () => {
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'cascade-copy-private-'));
    try {
    const privacy = { hasPolicies: () => true, anyLocalOnly: () => true, coversFile: (abs: string) => abs.includes(`${path.sep}secret${path.sep}`) };
    const router = { getPrivacyPaths: () => privacy, hasPrivateModel: () => true } as unknown as CascadeRouter;
    const registry = makeToolRegistry({ getToolDefinitions: () => [], getWorkspaceRoot: () => ws } as unknown as Partial<ToolRegistry>);
    const worker = new T3Worker(router, registry, 't2-parent');
    const mayRead = (worker as unknown as { mayRead: (abs: string, to: unknown) => boolean }).mayRead;
    const image = path.join(ws, 'secret', 'diagram.png');
    expect(mayRead(image, { file: statePath(ws, STATE.private, 'deck.pptx') })).toBe(true);
    expect(mayRead(image, { file: path.join(ws, 'deck.pptx') })).toBe(false);
    expect(mayRead(image, { file: `${statePath(ws, STATE.private)}-elsewhere${path.sep}deck.pptx` })).toBe(false);
    } finally { fs.rmSync(ws, { recursive: true, force: true }); }
  });
});

// A fact must say where it came from, so it can be set aside if that file
// turns local-only later (world-state factMayLeave).
describe('T3Worker — where its facts came from', () => {
  it('records the files it was set to work on and those it read into a prompt', async () => {
    const ws = path.join(os.tmpdir(), 'cascade-fact-sources');
    const db = { upsertFact: vi.fn() };
    const router = {
      getPrivacyPaths: () => ({ hasPolicies: () => true, coversFile: (abs: string) => abs.includes(`${path.sep}secret${path.sep}`) }),
      hasPrivateModel: () => false,
      generate: vi.fn(async () => makeResult('[{"entity":"auth","relation":"uses","value":"JWT"}]')),
    } as unknown as CascadeRouter;
    const registry = makeToolRegistry({ getToolDefinitions: () => [], getWorkspaceRoot: () => ws } as unknown as Partial<ToolRegistry>);
    const worker = new T3Worker(router, registry, 't2-parent');
    const mayRead = (worker as unknown as { mayRead: (abs: string, to: unknown) => boolean }).mayRead;
    expect(mayRead(path.join(ws, 'src', 'auth.ts'), 'model')).toBe(true);
    // Not read into a prompt: a name seen by a search, and a read refused.
    expect(mayRead(path.join(ws, 'src', 'other.ts'), 'scan')).toBe(true);
    expect(mayRead(path.join(ws, 'secret', 'plan.md'), 'model')).toBe(false);

    await (worker as unknown as { extractAndStoreFacts: (db: unknown, a: T2ToT3Assignment, out: string) => Promise<void> })
      .extractAndStoreFacts(db, makeAssignment({ files: ['README.md'] }), 'The auth module uses JWT.');
    expect(db.upsertFact).toHaveBeenCalledWith('auth', 'uses', 'JWT', worker.id, undefined, ['README.md', 'src/auth.ts']);
  });

  // A command's reads are not seen, so its facts were recorded as coming
  // from the named files alone — and kept once another turned local-only.
  it('records its facts\' sources as unknown once a tool whose reads are not seen has run', async () => {
    const db = { upsertFact: vi.fn() };
    const router = {
      getPrivacyPaths: () => ({ hasPolicies: () => true, coversFile: () => false }),
      hasPrivateModel: () => false,
      generate: vi.fn(async () => makeResult('[{"entity":"auth","relation":"uses","value":"JWT"}]')),
    } as unknown as CascadeRouter;
    const registry = makeToolRegistry({ getToolDefinitions: () => [], getWorkspaceRoot: () => os.tmpdir() } as unknown as Partial<ToolRegistry>);
    const worker = new T3Worker(router, registry, 't2-parent');
    const internals = worker as unknown as {
      noteRan: (name: string) => void;
      extractAndStoreFacts: (db: unknown, a: T2ToT3Assignment, out: string) => Promise<void>;
    };
    internals.noteRan('file_read');
    await internals.extractAndStoreFacts(db, makeAssignment({ files: ['README.md'] }), 'The auth module uses JWT.');
    expect(db.upsertFact).toHaveBeenLastCalledWith('auth', 'uses', 'JWT', worker.id, undefined, ['README.md']);
    for (const tool of ['shell', 'run_code', 'git', 'code_search']) {
      const fresh = new T3Worker(router, registry, 't2-parent') as unknown as typeof internals;
      fresh.noteRan(tool);
      await fresh.extractAndStoreFacts(db, makeAssignment({ files: ['README.md'] }), 'The auth module uses JWT.');
      expect(db.upsertFact, tool).toHaveBeenLastCalledWith('auth', 'uses', 'JWT', expect.any(String), undefined, null);
    }
  });
});

describe('a worker whose dependency failed', () => {
  it('ends BLOCKED, not left running, when the work it waited for failed', async () => {
    // A "Generate PDF" worker after a failed "Write Story Content" went ACTIVE,
    // read the failure, and returned without a final status: the CLI showed it
    // running, clock going, long after its section had ended.
    const bus = new PeerBus();
    const router = makeRouter(vi.fn(async () => makeResult('never asked')));
    const worker = new T3Worker(router, makeToolRegistry(), 't2-parent');
    worker.setPeerBus(bus);
    const statuses: string[] = [];
    worker.on('tier:status', (e: { status: string }) => statuses.push(e.status));
    bus.publish('other-worker', 'write-story', 'the story could not be written', 'FAILED');

    const result = await worker.execute(makeAssignment({ subtaskId: 'make-pdf', dependsOn: ['write-story'] }), 'task-blocked');

    expect(result.issues).toContain('Blocked by failed dependency: write-story');
    expect(statuses[0]).toBe('ACTIVE');
    expect(statuses.at(-1)).toBe('BLOCKED');
    expect(router.generate).not.toHaveBeenCalled();
  });
});

describe("workers don't delete each other's files (the write/delete churn)", () => {
  it("refuses a delete of a file another worker wrote in this run, without asking; lets a worker remove its own scratch file in auto mode", async () => {
    const { RunMemory } = await import('../knowledge/run-memory.js');
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cascade-churn-'));
    try {
      const memory = new RunMemory(root);
      const router = (calls: GenerateResult[]) => {
        const queue = [...calls];
        return {
          generate: vi.fn(async (_tier: string, options: { messages: Array<{ content: unknown }> }) => {
            const latest = options.messages[options.messages.length - 1];
            if (typeof latest?.content === 'string' && latest.content.startsWith('Self-test this output')) {
              return makeResult('{"completeness":"pass","correctness":"pass","compliance":"pass","notes":"ok"}');
            }
            return queue.shift() ?? makeResult('done');
          }),
          getModelForTier: () => undefined,
          getRunMemory: () => memory,
        } as unknown as CascadeRouter;
      };
      const execute = vi.fn(async (name: string, input: Record<string, unknown>) => {
        const abs = path.join(root, String(input['path']));
        if (name === 'file_write') fs.writeFileSync(abs, String(input['content'] ?? ''));
        if (name === 'file_delete') fs.rmSync(abs, { force: true });
        return 'ok';
      });
      const schema = { type: 'object', properties: { path: { type: 'string' }, content: { type: 'string' } }, required: ['path'] };
      const registry = makeToolRegistry({
        getToolDefinitions: () => [{ name: 'file_write', description: 'w', inputSchema: schema }, { name: 'file_delete', description: 'd', inputSchema: schema }],
        getWorkspaceRoot: () => root,
        requiresApproval: () => true,
        isDangerous: () => true,
        execute,
      } as unknown as Partial<ToolRegistry>);
      // Auto mode with checkpoints: a delete asks, unless it removes the worker's own new file.
      const escalator = new PermissionEscalator(1000, true, false, true);
      const asked: PermissionRequest[] = [];
      escalator.on('permission:user-required', (r: PermissionRequest) => { asked.push(r); escalator.resolveUserDecision(r.id, true); });
      const call = (name: string, input: Record<string, unknown>) => makeResult('', [{ id: `c-${name}-${String(input['path'])}`, name, input }], 'tool_use');

      const a = new T3Worker(router([call('file_write', { path: 'shared.md', content: 'A' }), call('file_write', { path: 'scratch.txt', content: 'tmp' }), makeResult('a done')]), registry, 't2-a');
      a.setPermissionEscalator(escalator);
      await a.execute(makeAssignment({ subtaskId: 's-a' }), 'task-churn');

      const seen: string[] = [];
      const b = new T3Worker(router([call('file_delete', { path: 'shared.md' }), makeResult('b done')]), registry, 't2-b');
      b.on('tool:result', (e: { output?: string; error?: string }) => seen.push(String(e.output ?? e.error ?? '')));
      b.setPermissionEscalator(escalator);
      await b.execute(makeAssignment({ subtaskId: 's-b', subtaskTitle: 'Another part' }), 'task-churn');
      expect(fs.existsSync(path.join(root, 'shared.md'))).toBe(true);
      expect(execute).not.toHaveBeenCalledWith('file_delete', expect.anything(), expect.anything());
      expect(asked).toEqual([]);

      const a2 = new T3Worker(router([call('file_delete', { path: 'scratch.txt' }), makeResult('a2 done')]), registry, 't2-a');
      // The same worker: a2 stands in for A's next turn.
      Object.defineProperty(a2, 'id', { value: a.id });
      a2.setPermissionEscalator(escalator);
      await a2.execute(makeAssignment({ subtaskId: 's-a' }), 'task-churn');
      expect(fs.existsSync(path.join(root, 'scratch.txt'))).toBe(false);
      expect(asked).toEqual([]);
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
  });
});

describe('a write is recorded only when the file changed (Codex on #400)', () => {
  it('a command that failed before writing leaves an old file unclaimed; a real write claims it', async () => {
    const { RunMemory } = await import('../knowledge/run-memory.js');
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cascade-stamp-'));
    try {
      const memory = new RunMemory(root);
      const old = path.join(root, 'report.md');
      fs.writeFileSync(old, 'from before the run');
      const longAgo = new Date(Date.now() - 3_600_000);
      fs.utimesSync(old, longAgo, longAgo);
      const queue = [
        makeResult('', [{ id: 'c1', name: 'shell', input: { command: 'echo new > report.md' } }], 'tool_use'),
        makeResult('', [{ id: 'c2', name: 'file_write', input: { path: 'report.md', content: 'new' } }], 'tool_use'),
        makeResult('done'),
      ];
      let afterShell = true;
      const router = {
        generate: vi.fn(async (_tier: string, options: { messages: Array<{ content: unknown }> }) => {
          const latest = options.messages[options.messages.length - 1];
          if (typeof latest?.content === 'string' && latest.content.startsWith('Self-test this output')) {
            return makeResult('{"completeness":"pass","correctness":"pass","compliance":"pass","notes":"ok"}');
          }
          return queue.shift() ?? makeResult('done');
        }),
        getModelForTier: () => undefined,
        getRunMemory: () => memory,
      } as unknown as CascadeRouter;
      const schema = { type: 'object', properties: { path: { type: 'string' }, content: { type: 'string' }, command: { type: 'string' } } };
      const registry = makeToolRegistry({
        getToolDefinitions: () => [{ name: 'shell', description: 's', inputSchema: schema }, { name: 'file_write', description: 'w', inputSchema: schema }],
        getWorkspaceRoot: () => root,
        execute: vi.fn(async (name: string, input: Record<string, unknown>) => {
          if (name === 'shell') {
            afterShell = memory.wroteThisRun(old);
            return 'Exit 1:\nbash: permission denied';
          }
          fs.writeFileSync(path.join(root, String(input['path'])), String(input['content']));
          return 'ok';
        }),
      } as unknown as Partial<ToolRegistry>);
      const worker = new T3Worker(router, registry, 't2-a');
      let claimedAfterShell: boolean | undefined;
      worker.on('tool:result', (e: { toolName?: string }) => { if (e.toolName === 'shell') claimedAfterShell = memory.wroteThisRun(old); });
      await worker.execute(makeAssignment({ subtaskId: 's-a' }), 'task-stamp');
      expect(afterShell).toBe(false);
      expect(claimedAfterShell).toBe(false);
      expect(memory.wroteThisRun(old)).toBe(true);
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
  });
});

describe('a worker removing its own scratch file goes ahead only when that is all the call removes (Codex on #396)', () => {
  // One worker's run against a board that already knows who wrote what.
  async function run(root: string, memory: unknown, worker: string, command: string) {
    const router = {
      generate: vi.fn()
        .mockResolvedValueOnce(makeResult('', [{ id: 'c-sh', name: 'shell', input: { command } }], 'tool_use'))
        .mockResolvedValue(makeResult('{"completeness":"pass","correctness":"pass","compliance":"pass","notes":"ok"}')),
      getModelForTier: () => undefined,
      getRunMemory: () => memory,
    } as unknown as CascadeRouter;
    const execute = vi.fn(async () => 'ok');
    const registry = makeToolRegistry({
      getToolDefinitions: () => [{ name: 'shell', description: 's', inputSchema: { type: 'object', properties: { command: { type: 'string' } }, required: ['command'] } }],
      getWorkspaceRoot: () => root,
      requiresApproval: () => true,
      isDangerous: () => true,
      execute,
    } as unknown as Partial<ToolRegistry>);
    const escalator = new PermissionEscalator(1000, true, false, true);
    const asked: PermissionRequest[] = [];
    escalator.on('permission:user-required', (r: PermissionRequest) => { asked.push(r); escalator.resolveUserDecision(r.id, false); });
    const w = new T3Worker(router, registry, 't2-a');
    Object.defineProperty(w, 'id', { value: worker });
    w.setPermissionEscalator(escalator);
    await w.execute(makeAssignment({ subtaskId: 's-a' }), 'task-scratch');
    return { asked, execute };
  }

  it('asks when the command removes more than its own scratch file: `rm scratch.txt; rm important.txt`', async () => {
    const { RunMemory } = await import('../knowledge/run-memory.js');
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cascade-scratch-'));
    try {
      const memory = new RunMemory(root);
      fs.writeFileSync(path.join(root, 'important.txt'), 'keep');
      fs.writeFileSync(path.join(root, 'scratch.txt'), 'tmp');
      memory.noteAuthor('T3-a', path.join(root, 'scratch.txt'), true);

      const compound = await run(root, memory, 'T3-a', 'rm scratch.txt; rm important.txt');
      expect(compound.asked).toHaveLength(1);
      expect(compound.execute).not.toHaveBeenCalled();

      // The lone delete of its own file still goes ahead.
      const lone = await run(root, memory, 'T3-a', 'rm scratch.txt');
      expect(lone.asked).toEqual([]);
      expect(lone.execute).toHaveBeenCalledWith('shell', expect.anything(), expect.anything());
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
  });

  it("refuses `rm -r` of a folder holding another worker's file, and asks before removing even its own folder", async () => {
    const { RunMemory } = await import('../knowledge/run-memory.js');
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cascade-scratch-'));
    try {
      const memory = new RunMemory(root);
      fs.mkdirSync(path.join(root, 'scratch'));
      fs.writeFileSync(path.join(root, 'scratch/report.txt'), 'B');
      memory.noteAuthor('T3-a', path.join(root, 'scratch'), true);
      memory.noteAuthor('T3-b', path.join(root, 'scratch/report.txt'), true);

      const theirs = await run(root, memory, 'T3-a', 'rm -r scratch');
      expect(theirs.asked).toEqual([]);
      expect(theirs.execute).not.toHaveBeenCalled();

      fs.mkdirSync(path.join(root, 'mine'));
      memory.noteAuthor('T3-a', path.join(root, 'mine'), true);
      const mine = await run(root, memory, 'T3-a', 'rm -r mine');
      expect(mine.asked).toHaveLength(1);
      expect(mine.execute).not.toHaveBeenCalled();
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
  });
});

describe('workers share what they find (run-memory.ts)', () => {
  // The run that prompted this: one worker ran git in a folder with no
  // repository, and the next ran the same command there and paid to learn it again.
  it('the second worker is told what the first found, and its repeat of a read-only command is answered without running', async () => {
    const { RunMemory } = await import('../knowledge/run-memory.js');
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cascade-share-'));
    try {
      const memory = new RunMemory(root);
      const prompts: string[] = [];
      const generate = (calls: () => GenerateResult[]) => {
        const queue = calls();
        return vi.fn(async (_tier: string, options: { messages: Array<{ role: string; content: unknown }> }) => {
          for (const m of options.messages) if (typeof m.content === 'string') prompts.push(m.content);
          return queue.shift() ?? makeResult('done');
        });
      };
      const router = (calls: () => GenerateResult[]) => ({
        generate: generate(calls),
        getModelForTier: () => undefined,
        getRunMemory: () => memory,
      }) as unknown as CascadeRouter;
      const execute = vi.fn(async (_name: string, input: Record<string, unknown>) => (
        String(input['command']).startsWith('git') ? 'Exit 128:\nfatal: not a git repository (or any of the parent directories): .git' : 'a.txt'
      ));
      const registry = makeToolRegistry({
        getToolDefinitions: () => [{ name: 'shell', description: 'Run a command', inputSchema: { type: 'object', properties: { command: { type: 'string' } }, required: ['command'] } }],
        getWorkspaceRoot: () => root,
        execute,
      } as unknown as Partial<ToolRegistry>);
      const call = (command: string) => makeResult('', [{ id: `c-${command}`, name: 'shell', input: { command } }], 'tool_use');

      await new T3Worker(router(() => [call('git status'), call('ls'), makeResult('first done')]), registry, 't2-a')
        .execute(makeAssignment({ subtaskId: 's-a' }), 'task-share');
      expect(execute).toHaveBeenCalledTimes(2);

      prompts.length = 0;
      const second = new T3Worker(router(() => [call('ls'), makeResult('second done')]), registry, 't2-b');
      await second.execute(makeAssignment({ subtaskId: 's-b', subtaskTitle: 'Another part' }), 'task-share');

      // Told before its first call…
      expect(prompts.some((p) => p.startsWith('ALREADY FOUND IN THIS RUN') && p.includes('not a git repository'))).toBe(true);
      // …and its `ls` answered from the board: the registry ran nothing more.
      expect(execute).toHaveBeenCalledTimes(2);
      expect(prompts.some((p) => p.includes('[Already run in this run by another worker') && p.includes('a.txt'))).toBe(true);
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
  });
  // Codex on 6c77d8f: both wrote, or may have, without the board knowing.
  const scripted = (calls: GenerateResult[], extra: Record<string, unknown> = {}) => {
    const queue = [...calls];
    return {
      generate: vi.fn(async (_tier: string, options: { messages: Array<{ content: unknown }> }) => {
        const latest = options.messages[options.messages.length - 1];
        if (typeof latest?.content === 'string' && latest.content.startsWith('Self-test this output')) {
          return makeResult('{"completeness":"pass","correctness":"pass","compliance":"pass","notes":"ok"}');
        }
        return queue.shift() ?? makeResult('done');
      }),
      getModelForTier: () => undefined,
      ...extra,
    } as unknown as CascadeRouter;
  };

  it("a local-only worker's write still makes the others' stored answers stale", async () => {
    const { RunMemory } = await import('../knowledge/run-memory.js');
    const { PrivacyPaths } = await import('../privacy/paths.js');
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cascade-share-'));
    try {
      const memory = new RunMemory(root);
      memory.observe('shell', { command: 'ls' }, 'a.txt', 'T3-other', memory.begin('shell', { command: 'ls' }), { failed: false, publish: true });
      const registry = makeToolRegistry({
        getToolDefinitions: () => [{ name: 'shell', description: 'Run a command', inputSchema: { type: 'object', properties: { command: { type: 'string' } }, required: ['command'] } }],
        getWorkspaceRoot: () => root,
        execute: vi.fn(async () => 'Exit 0:'),
      } as unknown as Partial<ToolRegistry>);
      const router = scripted(
        [makeResult('', [{ id: 'w', name: 'shell', input: { command: 'touch secret/b.txt' } }], 'tool_use'), makeResult('written')],
        { getRunMemory: () => memory, getPrivacyPaths: () => new PrivacyPaths([{ pattern: 'secret/**', policy: 'local-only' }]), hasPrivateModel: () => true },
      );
      const result = await new T3Worker(router, registry, 't2-p').execute(makeAssignment({ subtaskId: 's-p', files: ['secret/b.txt'] }), 'task-share');
      expect(result.localOnly).toBe(true);
      expect(memory.reuse('shell', { command: 'ls' })).toBeNull();
      // And it put nothing on the board.
      expect(memory.all()).toEqual([]);
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
  });

  it('the tool a failed call falls back to is covered until it is over', async () => {
    const { RunMemory } = await import('../knowledge/run-memory.js');
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cascade-share-'));
    try {
      const memory = new RunMemory(root);
      memory.observe('shell', { command: 'ls' }, 'a.txt', 'T3-other', memory.begin('shell', { command: 'ls' }), { failed: false, publish: true });
      let duringFallback: unknown = 'not run';
      const execute = vi.fn(async (name: string) => {
        if (name === 'file_read') throw new Error('EISDIR: illegal operation on a directory');
        duringFallback = memory.reuse('shell', { command: 'ls' });
        return 'written';
      });
      const registry = makeToolRegistry({
        getToolDefinitions: () => [
          { name: 'file_read', description: 'Read a file', inputSchema: {} },
          { name: 'file_write', description: 'Write a file', inputSchema: {} },
        ],
        getWorkspaceRoot: () => root,
        execute,
      } as unknown as Partial<ToolRegistry>);
      const router = scripted([makeResult('', [{ id: 'r', name: 'file_read', input: { path: 'notes' } }], 'tool_use'), makeResult('done')], { getRunMemory: () => memory });
      await new T3Worker(router, registry, 't2-f').execute(makeAssignment({ subtaskId: 's-f' }), 'task-share');
      expect(execute.mock.calls.map((c) => c[0])).toEqual(['file_read', 'file_write']);
      expect(duringFallback).toBeNull();
      expect(memory.reuse('shell', { command: 'ls' })).toBeNull();
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
  });

  // A workspace on the user's machine (src/workspace/): the board watches this machine.
  it("a tool that runs on another machine is never answered from the board, nor stored on it", async () => {
    const { RunMemory } = await import('../knowledge/run-memory.js');
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cascade-share-'));
    try {
      const memory = new RunMemory(root);
      // What the server's own `ls` once gave.
      memory.observe('shell', { command: 'ls' }, 'server-file.txt', 'T3-other', memory.begin('shell', { command: 'ls' }), { failed: false, publish: true });
      const execute = vi.fn(async () => 'machine-file.txt');
      const registry = makeToolRegistry({
        getToolDefinitions: () => [{ name: 'shell', description: 'Run a command', inputSchema: {} }],
        getTool: () => ({ remote: true }),
        getWorkspaceRoot: () => root,
        execute,
      } as unknown as Partial<ToolRegistry>);
      const router = scripted([makeResult('', [{ id: 'l', name: 'shell', input: { command: 'ls' } }], 'tool_use'), makeResult('done')], { getRunMemory: () => memory });
      await new T3Worker(router, registry, 't2-r').execute(makeAssignment({ subtaskId: 's-r' }), 'task-share');
      expect(execute).toHaveBeenCalledTimes(1);
      // The machine's answer was not kept as this machine's.
      expect(memory.reuse('shell', { command: 'ls' })?.output).toBe('server-file.txt');
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
  });

  // Codex on 9225441: a file written in a workspace on the user's machine isn't in this one's folder.
  it('a promised file written on another machine is checked there, not in this folder', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cascade-share-'));
    try {
      const calls: Array<[string, unknown]> = [];
      const execute = vi.fn(async (name: string, input: Record<string, unknown>) => {
        calls.push([name, input['path']]);
        return name === 'file_read' ? '1\t# Report' : 'Wrote report.md';
      });
      const registry = makeToolRegistry({
        getToolDefinitions: () => [
          { name: 'file_write', description: 'Write a file', inputSchema: {} },
          { name: 'file_read', description: 'Read a file', inputSchema: {} },
        ],
        getTool: () => ({ remote: true }),
        getWorkspaceRoot: () => root,
        execute,
      } as unknown as Partial<ToolRegistry>);
      const router = scripted([makeResult('', [{ id: 'w', name: 'file_write', input: { path: 'report.md', content: '# Report' } }], 'tool_use'), makeResult('Report written.')]);
      const result = await new T3Worker(router, registry, 't2-a').execute(makeAssignment({ subtaskId: 's-a', files: ['report.md'] }), 'task-art');
      expect(result.status).toBe('COMPLETED');
      expect(calls).toContainEqual(['file_read', 'report.md']);
      // Nothing was ever written here.
      expect(fs.existsSync(path.join(root, 'report.md'))).toBe(false);
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
  });

  // Codex on b12fe3d: file_read numbers every line, so an empty file reads as "1\t".
  it('an empty file written on another machine is caught as empty', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cascade-share-'));
    try {
      const prompts: string[] = [];
      const queue = [makeResult('', [{ id: 'w', name: 'file_write', input: { path: 'report.md', content: '' } }], 'tool_use'), makeResult('Report written.')];
      const router = {
        generate: vi.fn(async (_tier: string, options: { messages: Array<{ content: unknown }> }) => {
          for (const m of options.messages) if (typeof m.content === 'string') prompts.push(m.content);
          return queue.shift() ?? makeResult('Report written.');
        }),
        getModelForTier: () => undefined,
      } as unknown as CascadeRouter;
      const registry = makeToolRegistry({
        getToolDefinitions: () => [
          { name: 'file_write', description: 'Write a file', inputSchema: {} },
          { name: 'file_read', description: 'Read a file', inputSchema: {} },
        ],
        getTool: () => ({ remote: true }),
        getWorkspaceRoot: () => root,
        execute: vi.fn(async (name: string) => (name === 'file_read' ? '1\t' : 'Wrote report.md')),
      } as unknown as Partial<ToolRegistry>);
      await new T3Worker(router, registry, 't2-e').execute(makeAssignment({ subtaskId: 's-e', files: ['report.md'] }), 'task-art').catch(() => undefined);
      expect(prompts.some((p) => p.includes('Artifact is empty: report.md'))).toBe(true);
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
  });

  // Codex on 8795367: acceptance criteria are graded where the files are, too.
  it('acceptance criteria on another machine are graded there: a file it has passes, a refused one is deferred, a missing one fails', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cascade-share-'));
    try {
      const reads: Array<[unknown, unknown]> = [];
      const execute = vi.fn(async (name: string, input: Record<string, unknown>, options: { tierId: string }) => {
        if (name !== 'file_read') return 'Wrote report.md';
        reads.push([input['path'], options.tierId]);
        if (input['path'] === 'report.md') return '1\t# Report\n2\tFindings: all good';
        if (input['path'] === 'secret.md') throw new Error('Access denied: secret.md is local-only (privacy.paths), and nothing private is available to read it with.');
        throw new Error("ENOENT: no such file or directory, open 'gone.md'");
      });
      const registry = makeToolRegistry({
        getToolDefinitions: () => [
          { name: 'file_write', description: 'Write a file', inputSchema: {} },
          { name: 'file_read', description: 'Read a file', inputSchema: {} },
        ],
        getTool: () => ({ remote: true }),
        getWorkspaceRoot: () => root,
        execute,
      } as unknown as Partial<ToolRegistry>);
      const worker = (acceptance: string[]) => new T3Worker(
        scripted([makeResult('', [{ id: 'w', name: 'file_write', input: { path: 'report.md', content: '# Report' } }], 'tool_use'), makeResult('Report written.')]),
        registry, 't2-acc',
      );
      const pass = await worker(['report.md exists', 'report.md contains "Findings"', 'secret.md exists'])
        .execute(makeAssignment({ subtaskId: 's-acc', acceptance: ['report.md exists', 'report.md contains "Findings"', 'secret.md exists'] }), 'task-acc');
      expect(pass.issues ?? []).not.toContainEqual(expect.stringMatching(/does not exist|does not contain/));
      expect(reads).toContainEqual(['report.md', '']);
      // Nothing was ever looked for here.
      expect(fs.existsSync(path.join(root, 'report.md'))).toBe(false);
      const missing = await worker(['gone.md exists'])
        .execute(makeAssignment({ subtaskId: 's-gone', acceptance: ['gone.md exists'] }), 'task-gone').catch(() => null);
      expect(missing?.status).toBe('ESCALATED');
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
  });

  // Codex on cdd1481: a result has a size cap, so a long file may come back cut.
  it('a remote file sent cut is not graded on what it contains', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cascade-share-'));
    try {
      const big = Array.from({ length: 10 }, (_, i) => `${i + 1}\tfiller line`).join('\n');
      const registry = makeToolRegistry({
        getToolDefinitions: () => [
          { name: 'file_write', description: 'Write a file', inputSchema: {} },
          { name: 'file_read', description: 'Read a file', inputSchema: {} },
        ],
        getTool: () => ({ remote: true }),
        getWorkspaceRoot: () => root,
        execute: vi.fn(async (name: string) => (name === 'file_read'
          ? `${big}\n\n[output cut: 900000 more characters were not sent from the workspace]`
          : 'Wrote report.md')),
      } as unknown as Partial<ToolRegistry>);
      const router = scripted([makeResult('', [{ id: 'w', name: 'file_write', input: { path: 'report.md', content: 'x' } }], 'tool_use'), makeResult('Report written.')]);
      const result = await new T3Worker(router, registry, 't2-cut')
        .execute(makeAssignment({ subtaskId: 's-cut', acceptance: ['report.md contains "Findings"', 'report.md is not empty'] }), 'task-cut');
      expect(result.issues ?? []).not.toContainEqual(expect.stringMatching(/does not contain|is empty/));
      expect(result.status).not.toBe('ESCALATED');
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
  });

  // Codex on 5bce363: the change note must survive the context limit.
  it("a workspace's change note reaches the model whole, however long the tool's result", async () => {
    const { changedNote } = await import('../../workspace/remote.js');
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cascade-share-'));
    try {
      const paths = Array.from({ length: 50 }, (_, i) => `src/module-${i}/${'deep/'.repeat(14)}file-${i}.ts`);
      const note = changedNote(paths);
      const seen: string[] = [];
      const queue = [makeResult('', [{ id: 'g', name: 'grep', input: { pattern: 'x' } }], 'tool_use'), makeResult('done')];
      const router = {
        generate: vi.fn(async (_tier: string, options: { messages: Array<{ role: string; content: unknown }> }) => {
          for (const m of options.messages) if (m.role === 'tool' && typeof m.content === 'string') seen.push(m.content);
          return queue.shift() ?? makeResult('{"completeness":"pass","correctness":"pass","compliance":"pass","notes":"ok"}');
        }),
        getModelForTier: () => undefined,
      } as unknown as CascadeRouter;
      const registry = makeToolRegistry({
        getToolDefinitions: () => [{ name: 'grep', description: 'Search', inputSchema: {} }],
        getTool: () => ({ remote: true }),
        getWorkspaceRoot: () => root,
        execute: vi.fn(async () => `${'match line\n'.repeat(3000)}\n\n${note}`),
      } as unknown as Partial<ToolRegistry>);
      await new T3Worker(router, registry, 't2-n').execute(makeAssignment({ subtaskId: 's-n' }), 'task-n').catch(() => undefined);
      const shown = seen.find((c) => c.includes('characters elided'));
      expect(shown).toBeDefined();
      expect(shown).toContain(note);
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
  });

  // Codex on 3e1e80c: file_edit shows only the lines it replaced.
  it('its partial edit of a file someone else changed since it read it still brings the note', async () => {
    const { RunMemory } = await import('../knowledge/run-memory.js');
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cascade-share-'));
    try {
      const abs = path.join(root, 'notes.md');
      fs.writeFileSync(abs, 'one\ntwo\n');
      const memory = new RunMemory(root);
      const notes: string[][] = [];
      const queue = [
        makeResult('', [{ id: 'r', name: 'file_read', input: { path: 'notes.md' } }], 'tool_use'),
        makeResult('', [{ id: 'e', name: 'file_edit', input: { path: 'notes.md', old: 'one', new: 'ONE' } }], 'tool_use'),
        makeResult('done'),
      ];
      const router = {
        generate: vi.fn(async (_tier: string, options: { messages: Array<{ content: unknown }> }) => {
          notes.push(options.messages.map((m) => m.content).filter((c): c is string => typeof c === 'string' && c.startsWith('FILES CHANGED SINCE YOU READ THEM')));
          // After this call was told what changed, before its edit runs: another
          // worker changes line two.
          if (notes.length === 2) fs.writeFileSync(abs, 'one\ntwo, changed by another worker\n');
          return queue.shift() ?? makeResult('{"completeness":"pass","correctness":"pass","compliance":"pass","notes":"ok"}');
        }),
        getModelForTier: () => undefined,
        getRunMemory: () => memory,
      } as unknown as CascadeRouter;
      const execute = vi.fn(async (name: string, _input: Record<string, unknown>, opts: { noteRead?: (abs: string) => void }) => {
        if (name === 'file_read') { opts.noteRead?.(abs); return fs.readFileSync(abs, 'utf8'); }
        fs.writeFileSync(abs, fs.readFileSync(abs, 'utf8').replace('one', 'ONE'));
        return 'Replaced 1 occurrence.';
      });
      const registry = makeToolRegistry({
        getToolDefinitions: () => [
          { name: 'file_read', description: 'Read a file', inputSchema: {} },
          { name: 'file_edit', description: 'Edit a file', inputSchema: {} },
        ],
        getWorkspaceRoot: () => root,
        execute,
      } as unknown as Partial<ToolRegistry>);
      await new T3Worker(router, registry, 't2-e').execute(makeAssignment({ subtaskId: 's-e' }), 'task-share');
      expect(notes[2]?.some((n) => n.includes('- notes.md'))).toBe(true);
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
  });

  // The user's question: a worker read a file, then another worker (or a command,
  // or an edit outside Cascade) changed it. Its next model call says so.
  it('a file it read and someone else changed is named before its next model call; its own write is not', async () => {
    const { RunMemory } = await import('../knowledge/run-memory.js');
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cascade-share-'));
    try {
      fs.writeFileSync(path.join(root, 'notes.md'), 'v1');
      fs.writeFileSync(path.join(root, 'mine.md'), 'm1');
      const memory = new RunMemory(root);
      const notes: string[][] = [];
      const queue = [
        makeResult('', [{ id: 'r1', name: 'file_read', input: { path: 'notes.md' } }, { id: 'r2', name: 'file_read', input: { path: 'mine.md' } }], 'tool_use'),
        makeResult('', [{ id: 'w', name: 'file_write', input: { path: 'mine.md', content: 'm2, longer' } }], 'tool_use'),
        makeResult('done'),
      ];
      const router = {
        generate: vi.fn(async (_tier: string, options: { messages: Array<{ content: unknown }> }) => {
          notes.push(options.messages.map((m) => m.content).filter((c): c is string => typeof c === 'string' && c.startsWith('FILES CHANGED SINCE YOU READ THEM')));
          return queue.shift() ?? makeResult('{"completeness":"pass","correctness":"pass","compliance":"pass","notes":"ok"}');
        }),
        getModelForTier: () => undefined,
        getRunMemory: () => memory,
      } as unknown as CascadeRouter;
      const execute = vi.fn(async (name: string, input: Record<string, unknown>, opts: { noteRead?: (abs: string) => void }) => {
        const abs = path.join(root, String(input['path']));
        if (name === 'file_read') {
          opts.noteRead?.(abs);
          const text = fs.readFileSync(abs, 'utf8');
          // Meanwhile, another worker rewrites notes.md.
          if (input['path'] === 'notes.md') fs.writeFileSync(abs, 'v2, from another worker');
          return text;
        }
        fs.writeFileSync(abs, String(input['content']));
        return 'written';
      });
      const registry = makeToolRegistry({
        getToolDefinitions: () => [
          { name: 'file_read', description: 'Read a file', inputSchema: {} },
          { name: 'file_write', description: 'Write a file', inputSchema: {} },
        ],
        getWorkspaceRoot: () => root,
        execute,
      } as unknown as Partial<ToolRegistry>);
      await new T3Worker(router, registry, 't2-c').execute(makeAssignment({ subtaskId: 's-c' }), 'task-share');
      // First call: nothing read yet. Second: notes.md changed by someone else.
      expect(notes[0]).toEqual([]);
      expect(notes[1]).toHaveLength(1);
      expect(notes[1]![0]).toContain('- notes.md');
      expect(notes[1]![0]).not.toContain('mine.md');
      // Third, after its own write to mine.md: no new note (the one note stays in its history).
      expect(notes[2]).toEqual(notes[1]);
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
  });
});

describe('reliability round 2: what a worker must deliver, and what it is told', () => {
  it('a product name is not a file: "Node.js" in prose asks for nothing', async () => {
    const { isProductName, shouldRequireArtifact } = await import('./t3-worker.js');
    expect(isProductName('Node.js')).toBe(true);
    expect(isProductName('Vue.js')).toBe(true);
    expect(isProductName('D3.js')).toBe(true);
    expect(isProductName('App.js')).toBe(false);
    expect(isProductName('src/node.js')).toBe(false);
    expect(isProductName('node.js')).toBe(false);
    const tools = ['file_write', 'web_search'];
    expect(shouldRequireArtifact({ description: 'What is new in Node.js 26?', expectedOutput: 'A summary' }, tools)).toBe(false);
    expect(shouldRequireArtifact({ description: 'Write the latest Node.js version to node.md', expectedOutput: 'node.md' }, tools)).toBe(true);
  });

  it('the plan\'s declared files are the deliverables; prose file names count only when it declares none', () => {
    const worker = new T3Worker(makeRouter(async () => makeResult('ok')), makeToolRegistry(), 't2');
    const extract = (a: Partial<T2ToT3Assignment>) => (worker as unknown as { extractArtifactPaths: (x: T2ToT3Assignment) => string[] }).extractArtifactPaths(makeAssignment(a));
    expect(extract({ description: 'A todo CLI that stores items in todo.json', expectedOutput: 'todo.py and tests', files: ['todo.py', 'test_todo.py'] }))
      .toEqual(['todo.py', 'test_todo.py']);
    expect(extract({ description: 'Find the latest Node.js release and write it to node.md', expectedOutput: 'node.md with the version' }))
      .toEqual(['node.md']);
  });

  it('a path the prose names still counts for the privacy decision, though only declared files are deliverables (Codex on #403)', () => {
    const worker = new T3Worker(makeRouter(async () => makeResult('ok')), makeToolRegistry(), 't2');
    const targets = (worker as unknown as { privacyTargets: (x: T2ToT3Assignment) => string[] }).privacyTargets(
      makeAssignment({ description: 'Summarise secret/plan.md into the report', expectedOutput: 'report.md', files: ['report.md'] }));
    expect(targets).toContain('secret/plan.md');
    expect(targets).toContain('report.md');
  });

  it('a worker in a folder with no repository is told git needs one first, and may make one', async () => {
    const { insideGitRepo } = await import('./t3-worker.js');
    const bare = fs.mkdtempSync(path.join(os.tmpdir(), 'cascade-norepo-'));
    try {
      expect(insideGitRepo(bare)).toBe(false);
      expect(insideGitRepo(process.cwd())).toBe(true);
      const tools = [{ name: 'shell', description: 's', inputSchema: {} }];
      const prompt = (root: string) => (new T3Worker(makeRouter(async () => makeResult('ok')), makeToolRegistry({ getToolDefinitions: () => tools, getWorkspaceRoot: () => root } as unknown as Partial<ToolRegistry>), 't2') as unknown as { buildSystemPrompt: (a: T2ToT3Assignment) => string }).buildSystemPrompt(makeAssignment());
      expect(prompt(bare)).toMatch(/not a git repository\. Do not run `git status`, `git diff` or `git log` here/);
      // Making one is allowed (Codex on #403).
      expect(prompt(bare)).toMatch(/run `git init` first/);
      expect(prompt(process.cwd())).not.toMatch(/not a git repository/);
    } finally { fs.rmSync(bare, { recursive: true, force: true }); }
  });
});

describe('reliability round 1: a worker stopped or looping', () => {
  const scripted = (calls: Array<GenerateResult | Error>) => {
    const queue = [...calls];
    return {
      generate: vi.fn(async (_tier: string, options: { messages: Array<{ content: unknown }> }) => {
        const latest = options.messages[options.messages.length - 1];
        if (typeof latest?.content === 'string' && latest.content.startsWith('Self-test this output')) {
          return makeResult('{"completeness":"pass","correctness":"pass","compliance":"pass","notes":"ok"}');
        }
        const next = queue.shift() ?? makeResult('done');
        if (next instanceof Error) throw next;
        return next;
      }),
      getModelForTier: () => undefined,
    } as unknown as CascadeRouter;
  };
  const schema = { type: 'object', properties: { path: { type: 'string' }, content: { type: 'string' } }, required: ['path'] };

  it('stopped by the budget before its summary, hands on what it did instead of nothing', async () => {
    const wrapUp = Object.assign(new Error('Most of this task\'s budget is spent'), { name: 'BudgetWrapUpError' });
    const router = scripted([makeResult('', [{ id: 'w1', name: 'file_write', input: { path: 'node.md', content: 'v26' } }], 'tool_use'), wrapUp]);
    const registry = makeToolRegistry({
      getToolDefinitions: () => [{ name: 'file_write', description: 'w', inputSchema: schema }],
      execute: vi.fn().mockResolvedValue('Wrote node.md'),
    } as unknown as Partial<ToolRegistry>);
    const result = await new T3Worker(router, registry, 't2').execute(makeAssignment(), 'task-wrap');
    expect(result.status).toBe('FAILED');
    expect(result.output).toMatch(/Stopped by the budget before writing a summary/);
    expect(result.output).toContain('file_write');
    expect(result.output).toContain('node.md');
  });

  it('says to stop rewriting a file from the third write, and refuses a sixth', async () => {
    const write = (n: number) => makeResult('', [{ id: `w${n}`, name: 'file_write', input: { path: 'plan.md', content: `v${n}` } }], 'tool_use');
    const router = scripted([write(1), write(2), write(3), write(4), write(5), write(6), makeResult('finished')]);
    const execute = vi.fn().mockResolvedValue('Wrote plan.md');
    const seen: string[] = [];
    const registry = makeToolRegistry({
      getToolDefinitions: () => [{ name: 'file_write', description: 'w', inputSchema: schema }],
      getWorkspaceRoot: () => os.tmpdir(),
      execute,
    } as unknown as Partial<ToolRegistry>);
    const worker = new T3Worker(router, registry, 't2');
    await worker.execute(makeAssignment(), 'task-rewrite');
    // The tool results the model was given are in its later prompts.
    for (const [, options] of (router.generate as ReturnType<typeof vi.fn>).mock.calls as Array<[string, { messages: Array<{ role: string; content: unknown }> }]>) {
      for (const m of options.messages) if (m.role === 'tool' && typeof m.content === 'string') seen.push(m.content);
    }
    expect(execute).toHaveBeenCalledTimes(5);
    expect(seen.some((c) => /This is write 3 of this file/.test(c))).toBe(true);
    expect(seen.some((c) => /This is write 5 of this file.*a further write of it will not be run/s.test(c))).toBe(true);
    expect(seen.some((c) => /was not run: plan\.md has been written 5 times/.test(c))).toBe(true);
  });
});

describe('reliability round 4: git status with no repository', () => {
  it('a shell-only worker is told to check files with ls and cat', async () => {
    const bare = fs.mkdtempSync(path.join(os.tmpdir(), 'cascade-norepo-'));
    try {
      const prompt = (tools: string[]) => (new T3Worker(makeRouter(async () => makeResult('ok')), makeToolRegistry({ getToolDefinitions: () => tools.map((name) => ({ name, description: 's', inputSchema: {} })), getWorkspaceRoot: () => bare } as unknown as Partial<ToolRegistry>), 't2') as unknown as { buildSystemPrompt: (a: T2ToT3Assignment) => string }).buildSystemPrompt(makeAssignment());
      expect(prompt(['shell'])).toMatch(/Check files with ls and cat instead/);
      expect(prompt(['shell', 'file_list', 'file_read'])).toMatch(/Check files with file_list and file_read instead/);
      expect(prompt(['shell'])).toMatch(/chained after one with && never runs/);
    } finally { fs.rmSync(bare, { recursive: true, force: true }); }
  });
});

// A model calling in OpenAI's strict mode sends null for an optional field it
// is not giving (providers/strict-schema.ts). Every tool must see that field
// as absent: a strict call with `cwd: null` behaves exactly like no `cwd`.
describe('T3Worker — null for an optional field is absent', () => {
  it('runs a strict call with cwd: null exactly as the call with no cwd', async () => {
    let loopCalls = 0;
    const router = makeRouter(vi.fn(async (_tier, options) => {
      const latest = options.messages[options.messages.length - 1];
      const content = typeof latest?.content === 'string' ? latest.content : '';
      if (content.startsWith('Self-test this output')) {
        return makeResult('{"completeness":"pass","correctness":"pass","compliance":"pass","notes":"ok"}');
      }
      loopCalls += 1;
      if (loopCalls === 1) {
        return makeResult('', [{ id: 'tool-1', name: 'file_write', input: { path: 'a.md', content: 'x', mode: null, encoding: null } }], 'tool_use');
      }
      return makeResult('Done');
    }));
    const execute = vi.fn().mockResolvedValue('ok');
    const registry = makeToolRegistry({
      execute,
      getToolDefinitions: () => [{
        name: 'file_write',
        description: 'Write a file',
        inputSchema: {
          type: 'object',
          properties: {
            path: { type: 'string' }, content: { type: 'string' },
            mode: { type: 'string', enum: ['overwrite', 'append'] }, encoding: { type: 'string' },
          },
          required: ['path', 'content'],
        },
      }],
    } as unknown as Partial<ToolRegistry>);
    const worker = new T3Worker(router, registry, 't2-parent');
    const result = await worker.execute(makeAssignment(), 'task-null');
    // Not refused as an out-of-range enum value, and run without the field.
    expect(result.output).toBe('Done');
    expect(execute).toHaveBeenCalledOnce();
    expect(execute.mock.calls[0]![1]).toEqual({ path: 'a.md', content: 'x' });
  });
});

describe('an image the person gave', () => {
  const SEEING = {
    id: 'claude-sonnet-x', name: 'Claude', provider: 'anthropic', contextWindow: 200_000, isVisionCapable: true,
    inputCostPer1kTokens: 0.003, outputCostPer1kTokens: 0.015, maxOutputTokens: 8_000, supportsStreaming: true,
    isLocal: false, supportsToolUse: true,
  } as ModelInfo;
  const BLIND = { ...SEEING, id: 'text-only', isVisionCapable: false } as ModelInfo;
  const PHOTO: ImageAttachment = { type: 'base64', data: 'AQID', mimeType: 'image/jpeg' };
  const CLOSER: ImageAttachment = { type: 'base64', data: 'BAUG', mimeType: 'image/jpeg' };
  const images = (messages: ConversationMessage[]) =>
    messages.flatMap((m) => (Array.isArray(m.content) ? m.content.filter((b) => b.type === 'image') : []));

  function harness(model: ModelInfo, opts: { vision?: ModelInfo } = {}) {
    const sent: Array<{ messages: ConversationMessage[]; model?: ModelInfo }> = [];
    let call = 0;
    const generate = vi.fn(async (_tier: string, options: { messages: ConversationMessage[]; model?: ModelInfo }) => {
      sent.push({ messages: options.messages, model: options.model });
      call += 1;
      if (call === 1) return makeResult('', [{ id: 'v1', name: 'view_image', input: { image: '.cascade/inputs/t/image-1.jpg', region: [0.5, 0.5, 0.5, 0.5] } }]);
      return makeResult('The lizard is in the lower right, around x 0.7, y 0.8.');
    });
    const router = {
      generate,
      getModelForTier: () => model,
      getVisionModel: vi.fn(() => opts.vision),
    } as unknown as CascadeRouter;
    const offered: boolean[] = [];
    const registry = makeToolRegistry({
      getToolDefinitions: () => [{ name: 'view_image', description: 'Look at an image', inputSchema: {} }],
      execute: vi.fn(async (_name: string, _input: unknown, options: { showImage?: (i: ImageAttachment, caption: string) => void }) => {
        offered.push(typeof options.showImage === 'function');
        options.showImage?.(CLOSER, 'view_image: lower right, enlarged 2.0×.');
        return 'Showing the lower right.';
      }),
    } as unknown as Partial<ToolRegistry>);
    return { sent, offered, registry, router };
  }

  it('is in a Simple run\'s first message, where the worker is the answer', async () => {
    const { sent, registry, router } = harness(SEEING);
    const worker = new T3Worker(router, registry, 'root');
    await worker.execute(makeAssignment({ subtaskTitle: 'Direct Request', description: 'Find the camouflaged animal.', images: [PHOTO] }), 'task-img');
    expect(images(sent[0]!.messages)).toEqual([{ type: 'image', image: PHOTO }]);
  });

  it('a closer look rides on the next request with its caption, once, and never enters the history', async () => {
    const { sent, offered, registry, router } = harness(SEEING);
    const worker = new T3Worker(router, registry, 'root');
    await worker.execute(makeAssignment({ description: 'Find the animal in .cascade/inputs/t/image-1.jpg' }), 'task-look');
    expect(offered).toEqual([true]);
    expect(sent[1]!.messages.at(-1)).toMatchObject({ role: 'user', content: [{ type: 'text', text: 'view_image: lower right, enlarged 2.0×.' }, { type: 'image', image: CLOSER }] });
    const history = (worker as unknown as { context: { getMessages(): ConversationMessage[] } }).context.getMessages();
    expect(images(history)).toEqual([]);
  });

  it('goes to a model that can see it when the chosen one cannot, and the worker is told to look closely', async () => {
    const { sent, offered, registry, router } = harness(BLIND, { vision: SEEING });
    const worker = new T3Worker(router, registry, 'root');
    await worker.execute(makeAssignment({ description: 'Find the animal in .cascade/inputs/t/image-1.jpg' }), 'task-route');
    expect(sent[0]!.model).toBe(SEEING);
    expect(offered).toEqual([true]);
    const first = sent[0]!.messages.find((m) => m.role === 'user')!;
    expect(String(first.content)).toMatch(/do not conclude from one look at the whole image/);
  });

  it('is not offered to a model that cannot see, and a subtask without an image is not rerouted', async () => {
    const blind = harness(BLIND);
    await new T3Worker(blind.router, blind.registry, 'root').execute(makeAssignment({ description: 'Find the animal in .cascade/inputs/t/image-1.jpg' }), 'task-blind');
    expect(blind.offered).toEqual([false]);

    const plain = harness(BLIND, { vision: SEEING });
    await new T3Worker(plain.router, plain.registry, 'root').execute(makeAssignment({ description: 'Write a haiku.' }), 'task-plain');
    expect((plain.router as unknown as { getVisionModel: ReturnType<typeof vi.fn> }).getVisionModel).not.toHaveBeenCalled();
    expect(String(plain.sent[0]!.messages.find((m) => m.role === 'user')!.content)).not.toMatch(/Working with the image/);
  });
});

describe('checks of what was asked for read the person\'s own words', () => {
  // A sandbox run's prompt carries the host's guidance around the request. It named an
  // example file (`stories.pdf`) and mentioned pictures: a request for photos of a phone
  // was made to deliver a stories.pdf and an agents.md, and "make leak-check.txt" got an
  // AI illustration of its own text.
  const guidance = 'Every file in the sandbox is listed under your reply (for example `stories.pdf`). view_image shows a picture in the sandbox.\n\n---\n\n';
  const tools = ['shell', 'file_write', 'generate_image', 'find_image'];

  it('demands no file the person did not ask for', () => {
    const asked = 'fetch the images of redmi turbo 5 and annotate where the hardware is lacking';
    expect(shouldRequireArtifact({ description: guidance + asked, expectedOutput: 'A complete and direct answer.' }, tools)).toBe(true);
    expect(shouldRequireArtifact({ description: guidance + asked, expectedOutput: 'A complete and direct answer.', askedFor: asked }, tools)).toBe(false);
    expect(shouldRequireArtifact({ description: guidance + 'write notes.md', askedFor: 'write notes.md' }, tools)).toBe(true);
  });

  it('demands no picture the person did not ask for', () => {
    const asked = 'Using the shell, create leak-check.txt containing "from chat one".';
    expect(missingVisualEvidence({ description: guidance + asked, expectedOutput: 'A complete and direct answer.' }, 'done', [], tools)).not.toBeNull();
    expect(missingVisualEvidence({ description: guidance + asked, expectedOutput: 'A complete and direct answer.', askedFor: asked }, 'done', [], tools)).toBeNull();
    expect(missingVisualEvidence({ description: guidance + 'draw me a picture of a fox', askedFor: 'draw me a picture of a fox' }, 'here it is', [], tools)).not.toBeNull();
  });
});
