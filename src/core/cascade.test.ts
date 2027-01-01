import { describe, expect, it, vi } from 'vitest';
import { Cascade, approvalRequestFor, buildContextualPrompt, secretValuesIn } from './cascade.js';
import type { CascadeConfig, ConversationMessage } from '../types.js';
import { ACTING_INTEGRITY_RULE } from './tiers/integrity.js';
import { SkillChoice } from './skills/choice.js';

const baseConfig: CascadeConfig = {
  version: '1.0',
  defaultIdentityId: 'default',
  providers: [],
  models: {},
  tools: {
    shellAllowlist: [],
    shellBlocklist: [],
    requireApprovalFor: [],
    browserEnabled: false,
  },
  hooks: {},
  dashboard: {
    port: 4891,
    auth: false,
    teamMode: 'single',
  },
  telemetry: {
    enabled: false,
  },
  memory: {
    maxSessionMessages: 1000,
    autoSummarizeAt: 150000,
    retentionDays: 90,
  },
  theme: 'cascade',
  workspace: {
    cascadeMdPath: 'CASCADE.md',
    configPath: '.cascade/config.json',
    keystorePath: '.cascade/keystore.enc',
    auditLogPath: '.cascade/audit.log',
  },
};

describe('Cascade.setBrowserController — the gate on acting for real', () => {
  const controller = async () => ({ ok: true, detail: 'ok' });

  const cascadeWith = (tools: Partial<CascadeConfig['tools']>) =>
    new Cascade({ ...baseConfig, tools: { ...baseConfig.tools, ...tools } }, '/tmp');

  it('does NOT register the tool when agentBrowserControl is off', () => {
    // The default. Handing the desktop's controller over must not by itself
    // give a run the ability to click things in the user's signed-in session —
    // main.ts wires the controller unconditionally and relies on this.
    const c = cascadeWith({});
    c.setBrowserController(controller);
    expect(c.getToolRegistry().hasTool('browser_control')).toBe(false);
  });

  it('registers it once the user turns it on', () => {
    const c = cascadeWith({ agentBrowserControl: true });
    c.setBrowserController(controller);
    expect(c.getToolRegistry().hasTool('browser_control')).toBe(true);
  });

  it('a run that can browse can also find real pictures, even with web search off', () => {
    // A hosted run with the web toggle off has an empty enabledTools, so
    // find_image never registered, and a browsing run asked for pictures was
    // offered only generate_image: paid, and made up.
    const c = cascadeWith({ agentBrowserControl: true, enabledTools: [] });
    c.setBrowserController(controller);
    expect(c.getToolRegistry().hasTool('find_image')).toBe(true);
    expect(c.getToolRegistry().hasTool('annotate_image')).toBe(true);
    const off = cascadeWith({ agentBrowserControl: true, enabledTools: [], disabledTools: ['find_image'] });
    off.setBrowserController(controller);
    expect(off.getToolRegistry().hasTool('find_image')).toBe(false);
  });

  it('still honours disabledTools when the setting is on', () => {
    // disabledTools reaches tools registered outside the enabledTools
    // allowlist, and this is one of them.
    const c = cascadeWith({ agentBrowserControl: true, disabledTools: ['browser_control'] });
    c.setBrowserController(controller);
    expect(c.getToolRegistry().hasTool('browser_control')).toBe(false);
  });

  it('refuses the controller outright for an unattended run', () => {
    // A scheduled run auto-approves every tool because nobody is there to ask,
    // which is disqualifying for one whose safety rests on a person watching.
    // Stated and enforced rather than resting on runScheduledTask happening not
    // to wire the controller — a guarantee that shape survives only until
    // someone adds the call.
    const c = cascadeWith({ agentBrowserControl: true });
    c.setUnattended(true);
    c.setBrowserController(controller);
    expect(c.getToolRegistry().hasTool('browser_control')).toBe(false);
  });

  it('a run that was never given the controller cannot obtain the tool from config alone', () => {
    // Scheduled/cron runs auto-approve every tool (runScheduledTask passes
    // `approvalCallback: () => ({ approved: true })`, because nobody may be
    // watching), and they build their own Cascade. The safety property is that
    // browser_control is never ATTACHED to such a run — setBrowserController is
    // simply not called — so turning the setting on cannot hand a headless run
    // control of the signed-in browser. Asserted rather than left implicit,
    // because the config alone looks identical from inside the run.
    const c = cascadeWith({ agentBrowserControl: true });
    expect(c.getToolRegistry().hasTool('browser_control')).toBe(false);
  });

  it('leaves read_current_page unaffected — reading is not acting', () => {
    // The two capabilities are gated separately on purpose: reading a page the
    // user already opened reaches nothing new, acting on it does.
    const c = cascadeWith({});
    c.setCurrentPageProvider(async () => null);
    c.setBrowserController(controller);
    expect(c.getToolRegistry().hasTool('read_current_page')).toBe(true);
    expect(c.getToolRegistry().hasTool('browser_control')).toBe(false);
  });
});

describe('the hosted browser gate is not the desktop one', () => {
  // This is the bug that made the whole hosted feature inert: the cloud called
  // setBrowserController, which gates on agentBrowserControl — a desktop flag
  // meaning "drive the session I am signed into", default false and never set
  // on a server. The tool was never registered and every test passed, because
  // they used a fake Cascade that recorded the call instead of a real one that
  // applies the gate. So these drive the REAL registry.
  const controller = async () => ({ ok: true, detail: 'ok' });
  const withTools = (tools: Record<string, unknown>) =>
    new Cascade({ ...baseConfig, tools: { ...baseConfig.tools, ...tools } }, '/tmp');

  it('registers when a remote provider is configured, with the desktop flag off', () => {
    const c = withTools({ remoteBrowser: { provider: 'cdp', url: 'ws://b.test:9222' } });
    c.setRemoteBrowserController(controller);
    expect(c.getToolRegistry().hasTool('browser_control'), 'the hosted opt-in is the provider').toBe(true);
  });

  it('registers nothing when no provider is configured', () => {
    // No provider, no capability — there is nothing to switch off.
    const c = withTools({});
    c.setRemoteBrowserController(controller);
    expect(c.getToolRegistry().hasTool('browser_control')).toBe(false);
  });

  it('does not let the desktop flag alone enable the hosted tool', () => {
    // The flags mean different things and neither stands in for the other.
    const c = withTools({ agentBrowserControl: true });
    c.setRemoteBrowserController(controller);
    expect(c.getToolRegistry().hasTool('browser_control')).toBe(false);
  });

  it('does not let a remote provider alone enable the DESKTOP tool', () => {
    // The reverse conflation would be worse: configuring a throwaway browser
    // would silently hand over the session the user is signed into.
    const c = withTools({ remoteBrowser: { provider: 'cdp', url: 'ws://b.test:9222' } });
    c.setBrowserController(controller);
    expect(c.getToolRegistry().hasTool('browser_control')).toBe(false);
  });

  it('still refuses an unattended run, whichever surface asks', () => {
    const c = withTools({ remoteBrowser: { provider: 'cdp', url: 'ws://b.test:9222' } });
    c.setUnattended(true);
    c.setRemoteBrowserController(controller);
    expect(c.getToolRegistry().hasTool('browser_control')).toBe(false);
  });

  it('still honours disabledTools, whichever surface asks', () => {
    const c = withTools({
      remoteBrowser: { provider: 'cdp', url: 'ws://b.test:9222' },
      disabledTools: ['browser_control'],
    });
    c.setRemoteBrowserController(controller);
    expect(c.getToolRegistry().hasTool('browser_control')).toBe(false);
  });

  describe('page views', () => {
    const remote = { remoteBrowser: { provider: 'cdp', url: 'ws://b.test:9222' } };
    const offersRefs = (c: Cascade) => {
      const schema = c.getToolRegistry().getTool('browser_control')!.inputSchema as { properties: Record<string, unknown> };
      return 'ref' in schema.properties;
    };

    it('are on by default where the host can describe pages', () => {
      const c = withTools(remote);
      c.setRemoteBrowserController(controller, undefined, { pageView: true });
      expect(offersRefs(c)).toBe(true);
    });

    it('stay off where the host cannot, whatever the setting says', () => {
      const c = withTools({ ...remote, browserVision: 'image' });
      c.setRemoteBrowserController(controller);
      expect(offersRefs(c)).toBe(false);
    });

    it('come with screenshots only where the setting asks and the host can take them', async () => {
      const asked = async (c: Cascade) => {
        const tool = c.getToolRegistry().getTool('browser_control') as unknown as {
          execute(i: Record<string, unknown>, o: unknown): Promise<string>;
        };
        await tool.execute({ action: 'observe' }, { sessionId: 's', tierId: 't', attachImage: () => {} });
        return seen.at(-1)?.screenshot === true;
      };
      const seen: Array<{ screenshot?: boolean }> = [];
      const recording = async (action: { screenshot?: boolean }) => { seen.push(action); return { ok: true, detail: 'ok' }; };
      const both = { pageView: true, screenshots: true };

      const listOnly = withTools(remote);
      listOnly.setRemoteBrowserController(recording, undefined, both);
      expect(await asked(listOnly), 'list is the default: no screenshots').toBe(false);

      const image = withTools({ ...remote, browserVision: 'image' });
      image.setRemoteBrowserController(recording, undefined, both);
      expect(await asked(image)).toBe(true);

      const cannot = withTools({ ...remote, browserVision: 'image' });
      cannot.setRemoteBrowserController(recording, undefined, { pageView: true });
      expect(await asked(cannot)).toBe(false);
    });

    it('draw the refs on the screenshot only in marked mode, on a host that can draw them', async () => {
      const seen: Array<{ marked?: boolean }> = [];
      const recording = async (action: { marked?: boolean }) => { seen.push(action); return { ok: true, detail: 'ok' }; };
      const hosts = [
        ['image', { pageView: true, screenshots: true, marked: true }],
        ['marked', { pageView: true, screenshots: true, marked: true }],
        ['marked', { pageView: true, screenshots: true }],
      ] as const;
      for (const [browserVision, features] of hosts) {
        const c = withTools({ ...remote, browserVision });
        c.setRemoteBrowserController(recording, undefined, features);
        const tool = c.getToolRegistry().getTool('browser_control') as unknown as {
          execute(i: Record<string, unknown>, o: unknown): Promise<string>;
        };
        await tool.execute({ action: 'observe' }, { sessionId: 's', tierId: 't', attachImage: () => {} });
      }
      expect(seen.map((a) => a.marked === true)).toEqual([false, true, false]);
    });

    it('say in /why how many screenshots the run sent, once, not once a step', () => {
      const c = withTools(remote);
      const router = (c as unknown as { router: { getRunScreenshots: () => { sent: number; leftOut: number } } }).router;
      router.getRunScreenshots = () => ({ sent: 0, leftOut: 0 });
      expect(c.getDecisionLog().filter((d) => d.kind === 'browser')).toEqual([]);
      router.getRunScreenshots = () => ({ sent: 7, leftOut: 1 });
      const browser = c.getDecisionLog().filter((d) => d.kind === 'browser');
      expect(browser).toHaveLength(1);
      expect(browser[0]!.detail).toBe('7 browser screenshots sent to the model; 1 left out for a model that could not take it');
    });

    it('are turned off by browserVision: off', () => {
      const c = withTools({ ...remote, browserVision: 'off' });
      c.setRemoteBrowserController(controller, undefined, { pageView: true });
      expect(offersRefs(c)).toBe(false);
    });
  });
});

describe('a run announces its id before it can fail', () => {
  it('emits run:started even when the run itself throws', async () => {
    // The whole point. A caller that learns the task id only from a successful
    // CascadeRunResult cannot name the run that FAILED — and a failed run is
    // exactly the one whose browser lease and Stop affordance need clearing.
    // No pre-recording here: the id has to come out of a real run() call that
    // does not reach a result.
    const cascade = new Cascade(baseConfig, '/tmp');
    const started: string[] = [];
    cascade.on('run:started', (e: unknown) => {
      const id = (e as { taskId?: string }).taskId;
      if (id) started.push(id);
    });

    // baseConfig has no providers, so this cannot complete.
    await cascade.run({ prompt: 'anything' }).catch(() => undefined);

    expect(started, 'the run named itself before failing').toHaveLength(1);
    expect(started[0]).toMatch(/[0-9a-f-]{36}/);
  });
});

describe('unattended revokes browser control whatever the call order', () => {
  const controller = async () => ({ ok: true, detail: 'ok' });
  const cascadeWith = (tools: Record<string, unknown>) =>
    new Cascade({ ...baseConfig, tools: { ...baseConfig.tools, ...tools } }, '/tmp');

  it('disables an ALREADY-registered tool when the run turns out to be unattended', async () => {
    // The invariant used to be order-dependent, which made it not an invariant:
    // setUnattended(true) then setBrowserController(...) was safe, but the
    // reverse left browser_control registered and fully usable. The scheduler
    // happens to call them in the safe order — the emergent property this was
    // meant to replace.
    const c = cascadeWith({ agentBrowserControl: true });
    c.setBrowserController(controller);
    const tool = c.getToolRegistry().getTool('browser_control');
    expect(tool, 'sanity: wired before the run was declared unattended').toBeDefined();

    c.setUnattended(true);

    // Enforced at EXECUTION time, so a reference taken before the revocation
    // is just as dead as the registry entry.
    const out = await tool!.execute({ action: 'click', selector: '#a' }, {} as never);
    expect(out).toMatch(/not available|nobody is/i);
  });

  it('does not act even when the caller kept its own reference', async () => {
    const c = cascadeWith({ agentBrowserControl: true });
    let reached = false;
    c.setBrowserController(async () => { reached = true; return { ok: true, detail: 'ok' }; });
    const tool = c.getToolRegistry().getTool('browser_control');

    c.setUnattended(true);
    await tool!.execute({ action: 'navigate', url: 'https://example.test/' }, {} as never);

    expect(reached, 'a revoked tool must not reach the browser at all').toBe(false);
  });

  it('stays refused — revocation is one way', async () => {
    // A safety gate that a later call can re-open is one a refactor re-opens
    // by accident.
    const c = cascadeWith({ agentBrowserControl: true });
    c.setBrowserController(controller);
    const tool = c.getToolRegistry().getTool('browser_control');
    c.setUnattended(true);
    c.setUnattended(false);

    const out = await tool!.execute({ action: 'click', selector: '#a' }, {} as never);
    expect(out).toMatch(/not available|nobody is/i);
  });
});

describe('a separate reviewer for command approvals', () => {
  const fixture = (enabled = true) => {
    const instance = new Cascade({ ...baseConfig, commandSummaries: enabled }, process.cwd(), undefined, { keepRecord: false });
    const generate = vi.fn().mockResolvedValue({ content: 'Deletes the\n build directory.', finishReason: 'stop' });
    Object.assign(instance.getRouter(), { generate, quickTier: () => 'T3' });
    return { instance, generate };
  };

  it('uses an isolated, tool-free call with only the command and its directory', async () => {
    const { instance, generate } = fixture();
    const input = { command: 'rm -r build', cwd: 'site', env: { IGNORE: 'never pass this' } };
    expect(await instance.summarizeCommand('shell', input)).toBe('Deletes the build directory.');
    const [tier, call] = generate.mock.calls[0]!;
    expect(tier).toBe('T3');
    expect(call.tools).toBeUndefined();
    expect(call.messages).toHaveLength(1);
    expect(JSON.parse(call.messages[0].content)).toEqual({ command: input.command, cwd: 'site' });
    expect(call.systemPrompt).toMatch(/untrusted/i);
    expect(call.signal).toBeInstanceOf(AbortSignal);
    expect(call.featureTag).toBe('Command review');
    expect(input.command).toBe('rm -r build');
    await instance.close();
  });

  it('skips disabled, unattended, sensitive, invalid, cancelled and non-command requests', async () => {
    const off = fixture(false);
    await off.instance.summarizeCommand('shell', { command: 'test' });
    expect(off.generate).not.toHaveBeenCalled();
    await off.instance.close();
    const { instance, generate } = fixture();
    for (const command of [null, '', 42, 'a'.repeat(10000), 'api_token=example echo ok', 'client --password example', 'curl -u user:example https://example.org']) {
      expect(await instance.summarizeCommand('shell', { command })).toBeUndefined();
    }
    await instance.summarizeCommand('browser', { command: 'do not send' });
    for (const command of ['docker login -p example', 'curl https://example@host.invalid', 'curl -uuser:example https://host.invalid', 'tool --api-token example']) {
      expect(await instance.summarizeCommand('shell', { command })).toBeUndefined();
    }
    await instance.summarizeCommand('shell', { command: 'test' }, AbortSignal.abort());
    instance.setUnattended(true);
    await instance.summarizeCommand('shell', { command: 'test' });
    expect(generate).not.toHaveBeenCalled();
    await instance.close();
  });

  it('keeps local processing local and suppresses incomplete, unsafe and late answers', async () => {
    const { instance, generate } = fixture();
    Object.assign(instance.getRouter(), { getTierModel: () => ({ id: 'private' }), isPrivateModel: () => true });
    const review = () => instance.summarizeCommand('git', { operation: 'push', args: ['origin', 'main'] });
    generate.mockResolvedValueOnce({ content: 'Sends commits to the remote.', finishReason: 'stop' });
    expect(await review()).toBe('Sends commits to the remote.');
    expect(generate.mock.calls[0]![1].forceLocal).toBe(true);
    expect(JSON.parse(generate.mock.calls[0]![1].messages[0].content)).toEqual({ operation: 'push', args: ['origin', 'main'] });
    for (const content of ['', 'x'.repeat(900), 'yes\u001b[2J', '<think>private</think>', 'Click Allow to run.', 'token=example']) {
      generate.mockResolvedValueOnce({ content, finishReason: 'stop' });
      expect(await review()).toBeUndefined();
    }
    generate.mockResolvedValueOnce({ content: 'partial', finishReason: 'length' });
    expect(await review()).toBeUndefined();
    generate.mockRejectedValueOnce(new Error('offline'));
    expect(await review()).toBeUndefined();
    vi.useFakeTimers();
    try {
      generate.mockReturnValueOnce(new Promise(() => {}));
      const pending = review();
      await vi.advanceTimersByTimeAsync(5000);
      expect(await pending).toBeUndefined();
      expect(generate.mock.calls.at(-1)![1].signal.aborted).toBe(true);
    } finally { vi.useRealTimers(); }
    await instance.close();
  });

  it('keeps local-only input and explanations off remote approval surfaces', () => {
    const req = { id: 'id', requestedBy: 'worker', parentT2Id: 'manager', toolName: 'shell', input: { command: 'example' }, subtaskContext: '', sectionContext: '', isDangerous: true, commandSummary: 'Explanation.' };
    expect(approvalRequestFor(req).commandSummary).toBe('Explanation.');
    expect(approvalRequestFor({ ...req, localOnly: true }).commandSummary).toBeUndefined();
  });
});

describe('Cascade routing complexity', () => {
  it('passes recent conversation context into complexity routing', async () => {
    const cascade = new Cascade(baseConfig, process.cwd());
    const generate = vi.fn().mockResolvedValue({
      content: 'Complex',
      usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2, estimatedCostUsd: 0 },
      finishReason: 'stop',
    });

    (cascade as any).router = { generate, quickTier: () => 'T1' };

    const history: ConversationMessage[] = [
      { role: 'assistant', content: 'I can do a deep multi-agent research pass and generate a verified PDF report.' },
      { role: 'user', content: 'Sounds good.' },
    ];

    const complexity = await (cascade as any).determineComplexity('proceed', '/dummy', history);
    const routedPrompt = generate.mock.calls[0]?.[1]?.messages?.[0]?.content as string;

    expect(complexity).toBe('Complex');
    expect(routedPrompt).toContain('Recent conversation:');
    expect(routedPrompt).toContain('I can do a deep multi-agent research pass');
    expect(routedPrompt).toContain('Latest user message:\nproceed');
  });

  it('takes the verdict from the first word and records the reason in the decision log', async () => {
    const cascade = new Cascade(baseConfig, process.cwd());
    const generate = vi.fn().mockResolvedValue({
      // Reason mentions "complex" — must not override the Moderate verdict.
      content: 'Moderate — a few steps, not complex enough for multiple managers',
      usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2, estimatedCostUsd: 0 },
      finishReason: 'stop',
    });
    (cascade as any).router = { generate, quickTier: () => 'T1' };

    const complexity = await (cascade as any).determineComplexity('refactor the parser and add tests', '/dummy');

    expect(complexity).toBe('Moderate');
    const log = cascade.getDecisionLog();
    expect(log).toHaveLength(1);
    expect(log[0]!.kind).toBe('complexity');
    expect(log[0]!.detail).toContain('Moderate — classifier:');
    expect(log[0]!.detail).toContain('a few steps');
  });

  it('records the heuristic short-circuit for casual greetings without a classifier call', async () => {
    const cascade = new Cascade(baseConfig, process.cwd());
    const generate = vi.fn();
    (cascade as any).router = { generate, quickTier: () => 'T1' };

    const complexity = await (cascade as any).determineComplexity('hello!', '/dummy');

    expect(complexity).toBe('Simple');
    expect(generate).not.toHaveBeenCalled();
    expect(cascade.getDecisionLog()[0]!.detail).toContain('heuristic: casual greeting');
  });

  it('routes self-identity questions to Simple via heuristic, no classifier call', async () => {
    const cascade = new Cascade(baseConfig, process.cwd());
    const generate = vi.fn();
    (cascade as any).router = { generate, quickTier: () => 'T1' };

    for (const q of ['who are you', 'who are you?', 'what can you do', 'who made you']) {
      const complexity = await (cascade as any).determineComplexity(q, '/dummy');
      expect(complexity, q).toBe('Simple');
    }
    expect(generate).not.toHaveBeenCalled();
  });

  it('uses a caller complexity hint and skips the classifier LLM call', async () => {
    const cascade = new Cascade(baseConfig, process.cwd());
    const generate = vi.fn();
    (cascade as any).router = { generate, quickTier: () => 'T1' };

    const complexity = await (cascade as any).determineComplexity(
      'refactor the parser and add tests', '/dummy', [], 'Moderate',
    );

    expect(complexity).toBe('Moderate');
    expect(generate).not.toHaveBeenCalled();
    expect(cascade.getDecisionLog()[0]!.detail).toContain('Moderate — on-device hint');
  });

  it('floors a too-low hint to Complex when the prompt clearly needs the full hierarchy', async () => {
    const cascade = new Cascade(baseConfig, process.cwd());
    const generate = vi.fn();
    (cascade as any).router = { generate, quickTier: () => 'T1' };

    // Multiple system-level deliverables — the same floor the classifier path uses.
    const complexity = await (cascade as any).determineComplexity(
      'Build a full-stack web application with an authentication system and a REST api',
      '/dummy', [], 'Simple',
    );

    expect(complexity).toBe('Complex');
    expect(generate).not.toHaveBeenCalled();
    expect(cascade.getDecisionLog()[0]!.detail).toContain('heuristic floor over on-device hint');
  });

  it('keeps a "Simple" hint on a single-deliverable build: one agent\'s work stays with one worker', async () => {
    const cascade = new Cascade(baseConfig, process.cwd());
    const generate = vi.fn();
    (cascade as any).router = { generate, quickTier: () => 'T1' };

    const complexity = await (cascade as any).determineComplexity(
      'Build a todo list application for me', '/dummy', [], 'Simple',
    );

    expect(complexity).toBe('Simple');
    expect(generate).not.toHaveBeenCalled();
  });

  it('parses a verdict embedded in preamble/markdown instead of defaulting to Complex', async () => {
    const cascade = new Cascade(baseConfig, process.cwd());
    // A chatty local model prepends text before the verdict — must still be Simple.
    const generate = vi.fn().mockResolvedValue({
      content: 'Sure! This is a **Simple** request — just a direct answer.',
      usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2, estimatedCostUsd: 0 },
      finishReason: 'stop',
    });
    (cascade as any).router = { generate, quickTier: () => 'T1' };

    // An artifact verb ("implement") avoids the read-only/conversational
    // short-circuits, so the classifier (and its parser) actually runs.
    const complexity = await (cascade as any).determineComplexity(
      'implement the new caching layer for the parser module with thorough coverage', '/dummy');
    expect(complexity).toBe('Simple');
    expect(generate).toHaveBeenCalled();
  });

  it('sends a long research ask to Complex when the classifier reply is unparseable', async () => {
    const cascade = new Cascade(baseConfig, process.cwd());
    const generate = vi.fn().mockResolvedValue({
      content: 'I think we should consider several factors here before deciding.',
      usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2, estimatedCostUsd: 0 },
      finishReason: 'stop',
    });
    (cascade as any).router = { generate, quickTier: () => 'T1' };
    const prompt = 'Research and compare the ten leading vector databases across licensing, hosting options, query latency, filtering support, ecosystem maturity and pricing, using vendor docs, independent benchmarks and community reports as sources, then write a report with a recommendation for a small team building a search feature.';
    expect(await (cascade as any).determineComplexity(prompt, '/dummy')).toBe('Complex');
  });

  it('defaults an unparseable classifier reply for a mid-size task to Moderate (no strong signals → not Complex)', async () => {
    const cascade = new Cascade(baseConfig, process.cwd());
    const generate = vi.fn().mockResolvedValue({
      content: 'I think we should consider several factors here before deciding.',
      usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2, estimatedCostUsd: 0 },
      finishReason: 'stop',
    });
    (cascade as any).router = { generate, quickTier: () => 'T1' };

    // A single-target refactor with no scale-noun / multi-step signals: the
    // classifier reply is unparseable, so it defaults by length to Moderate —
    // the cost guardrail still holds for ambiguous prompts.
    const complexity = await (cascade as any).determineComplexity(
      'refactor the parser module so the error handling reads more clearly for future maintainers down the line',
      '/dummy');
    expect(complexity).toBe('Moderate');
    expect(generate).toHaveBeenCalled();
  });

  it('escalates a clearly-complex prompt to Complex when the classifier reply is unparseable (bug #5)', async () => {
    const cascade = new Cascade(baseConfig, process.cwd());
    const generate = vi.fn().mockResolvedValue({
      content: 'I think we should consider several factors here before deciding.',
      usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2, estimatedCostUsd: 0 },
      finishReason: 'stop',
    });
    (cascade as any).router = { generate, quickTier: () => 'T1' };

    // Two distinct system-level components: a small classifier's garbled reply must not
    // strand genuinely complex build work at T2 — it reaches the full hierarchy.
    const complexity = await (cascade as any).determineComplexity(
      'build a new backend service and an admin dashboard for the deploy pipeline with full validation', '/dummy');
    expect(complexity).toBe('Complex');
    expect(generate).toHaveBeenCalled();
  });

  it('floors a clearly-complex prompt to Complex even when the classifier under-rates it as Moderate (bug #5)', async () => {
    const cascade = new Cascade(baseConfig, process.cwd());
    const generate = vi.fn().mockResolvedValue({
      // A small local model confidently under-rates a big build as Moderate.
      content: 'Moderate — a manager can coordinate this',
      usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2, estimatedCostUsd: 0 },
      finishReason: 'stop',
    });
    (cascade as any).router = { generate, quickTier: () => 'T1' };

    const complexity = await (cascade as any).determineComplexity(
      'build a full authentication system with a backend api, a database schema, and end-to-end tests',
      '/dummy');
    expect(complexity).toBe('Complex');
    expect(generate).toHaveBeenCalled();
    const log = cascade.getDecisionLog();
    expect(log[0]!.detail).toContain('heuristic floor');
  });

  it('keeps a classifier "Simple" on a small single-deliverable build (no floor to more tiers)', async () => {
    const cascade = new Cascade(baseConfig, process.cwd());
    const generate = vi.fn().mockResolvedValue({
      content: 'Simple — quick single-file build',
      usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2, estimatedCostUsd: 0 },
      finishReason: 'stop',
    });
    (cascade as any).router = { generate, quickTier: () => 'T1' };

    // "create ... app" used to floor to Complex, then to Moderate. One agent can build it,
    // and the side-by-side runs showed the extra manager only cost time and money.
    const complexity = await (cascade as any).determineComplexity(
      'create a small todo app for my browser homepage with a clean look', '/dummy');
    expect(complexity).toBe('Simple');
    expect(cascade.getDecisionLog()[0]!.detail).not.toContain('heuristic floor');
  });

  it.each([
    'Implement rate limiting in the authentication service so bursts get a 429 and a retry header',
    'Build a todo app; the application should persist its items to localStorage between reloads',
    'Create a backend service that exposes the inventory over a small REST api with tests',
  ])('counts one component once (synonyms, "<kind> service"): %s', async (prompt) => {
    const cascade = new Cascade(baseConfig, process.cwd());
    const generate = vi.fn().mockResolvedValue({
      content: 'Simple',
      usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2, estimatedCostUsd: 0 },
      finishReason: 'stop',
    });
    (cascade as any).router = { generate, quickTier: () => 'T1' };
    expect(await (cascade as any).determineComplexity(prompt, '/dummy')).toBe('Simple');
  });

  it.each([
    // Polyglot-style: one module, its tests, several files and a test suite mentioned.
    'Implement the bank account module in bank_account.py so the whole test suite passes. Run pytest across the project and fix every failure in the multiple files you touch.',
    // SWE-bench-style: one bug fix in an existing codebase, verified by its tests.
    'In this codebase, fix the bug where Rational(\'0.5\', \'100\') returns 1/100100 instead of 1/200. Add a regression test and run the existing test suite end-to-end.',
  ])('keeps a one-agent coding task Simple when the classifier says so: %s', async (prompt) => {
    const cascade = new Cascade(baseConfig, process.cwd());
    const generate = vi.fn().mockResolvedValue({
      content: 'Simple',
      usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2, estimatedCostUsd: 0 },
      finishReason: 'stop',
    });
    (cascade as any).router = { generate, quickTier: () => 'T1' };

    // "test suite", "project", "codebase", "multiple files" and "end-to-end" no longer count
    // as system scale: they floored these to Complex, where the bare model solved each alone.
    const complexity = await (cascade as any).determineComplexity(prompt, '/dummy');
    expect(complexity).toBe('Simple');
    expect(cascade.getDecisionLog()[0]!.detail).not.toContain('heuristic floor');
  });

  it('leaves a Moderate verdict on a single-deliverable build alone (no Complex floor)', async () => {
    const cascade = new Cascade(baseConfig, process.cwd());
    const generate = vi.fn().mockResolvedValue({
      content: 'Moderate — one manager can handle this',
      usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2, estimatedCostUsd: 0 },
      finishReason: 'stop',
    });
    (cascade as any).router = { generate, quickTier: () => 'T1' };

    const complexity = await (cascade as any).determineComplexity(
      'create a small todo app for my browser homepage with a clean look', '/dummy');
    expect(complexity).toBe('Moderate');
    expect(cascade.getDecisionLog()[0]!.detail).not.toContain('heuristic floor');
  });
});

describe('buildContextualPrompt (multi-turn context into execution)', () => {
  it('returns the prompt unchanged when there is no history', () => {
    expect(buildContextualPrompt('hello')).toBe('hello');
    expect(buildContextualPrompt('hello', [])).toBe('hello');
  });

  it('prefixes recent turns and labels the latest message so a follow-up resolves in context', () => {
    const history: ConversationMessage[] = [
      { role: 'assistant', content: '1. Try the search again, or\n2. Summarize articles you paste.' },
      { role: 'user', content: 'go with the first one' },
      { role: 'assistant', content: 'Okay — retrying the web search now.' },
    ];
    const out = buildContextualPrompt('1', history);
    // The bare "1" is no longer standalone — the prior turns travel with it.
    expect(out).toContain('Recent conversation');
    expect(out).toContain('Assistant: 1. Try the search again');
    expect(out).toContain('User: go with the first one');
    expect(out).toContain('Latest user message:\n1');
    expect(out).not.toBe('1');
  });

  it('keeps only the last 6 turns', () => {
    const history: ConversationMessage[] = Array.from({ length: 10 }, (_, i) => ({
      role: (i % 2 === 0 ? 'user' : 'assistant') as ConversationMessage['role'],
      content: `msg-${i}`,
    }));
    const out = buildContextualPrompt('next', history);
    expect(out).not.toContain('msg-3'); // 7th-from-last, dropped
    expect(out).toContain('msg-4'); // first kept
    expect(out).toContain('msg-9'); // last kept
  });

  it('flattens non-string (block) message content without throwing', () => {
    const history: ConversationMessage[] = [
      { role: 'user', content: [{ type: 'text', text: 'describe this' }, { type: 'image', image: { type: 'base64', data: 'x', mimeType: 'image/png' } }] },
    ];
    const out = buildContextualPrompt('and now?', history);
    expect(out).toContain('describe this');
    expect(out).toContain('[non-text]');
  });
});

describe('Boardroom plan approval gate', () => {
  const plan = {
    complexity: 'Complex' as const,
    reasoning: 'test',
    sections: [
      { sectionId: 's1', sectionTitle: 'Build', description: '', expectedOutput: '', constraints: [], t3Subtasks: [{}, {}] },
      { sectionId: 's2', sectionTitle: 'Verify', description: '', expectedOutput: '', constraints: [], t3Subtasks: [{}] },
    ],
  };

  it('default-approves when nobody is listening (SDK/headless unchanged)', async () => {
    const cascade = new Cascade(baseConfig, process.cwd());
    const decision = await (cascade as any).requestPlanApproval(plan, 'task-1');
    expect(decision).toEqual({ approved: true });
  });

  it('emits the org-chart summary and resolves with the listener decision', async () => {
    const cascade = new Cascade(baseConfig, process.cwd());
    (cascade as any).router = { getTierModel: () => null };

    let payload: any;
    cascade.on('plan:approval-required', (p) => {
      payload = p;
      cascade.resolvePlanApproval(false);
    });

    const decision = await (cascade as any).requestPlanApproval(plan, 'task-2');
    expect(decision.approved).toBe(false);
    expect(payload.t2Count).toBe(2);
    expect(payload.t3Count).toBe(3);
    expect(payload.estCostUsd).toBe(0); // no models resolved → no estimate
  });

  it('estimates plan cost from the resolved T2/T3 model pricing', () => {
    const cascade = new Cascade(baseConfig, process.cwd());
    const model = { inputCostPer1kTokens: 1, outputCostPer1kTokens: 1, isLocal: false };
    (cascade as any).router = { getTierModel: () => model };
    const est = (cascade as any).estimatePlanCost(plan);
    expect(est).toBeGreaterThan(0);
  });
});

describe('Fast answer (direct single-model path)', () => {
  const midModel = { id: 'gpt-4o-mini', provider: 'openai', inputCostPer1kTokens: 0, outputCostPer1kTokens: 0 };

  function mockRouter(generate: ReturnType<typeof vi.fn>) {
    const selector = {
      getCandidatesForTier: () => [midModel],
      selectForTier: () => midModel,
    };
    return {
      getSelector: () => selector,
      generate,
      getStats: () => ({ totalTokens: 8, totalCostUsd: 0.0001, costByTier: {}, tokensByTier: { T2: 8 }, costByFeature: {} }),
      getRunStats: () => ({ totalTokens: 8, totalCostUsd: 0.0001, costByTier: {}, tokensByTier: { T2: 8 }, costByFeature: {} }),
      limitHit: () => undefined,
      getSkills: () => undefined,
      getTierCostPercentages: () => ({}),
      setRunSignal: () => {},
    };
  }

  it('answers with one generate call — no tiers, no tools — and streams the reply', async () => {
    const cascade = new Cascade(baseConfig, process.cwd());
    const generate = vi.fn(async (_tier: string, opts: any, onChunk?: (c: { text: string }) => void) => {
      onChunk?.({ text: 'Fast ' });
      onChunk?.({ text: 'reply.' });
      // The fast path must pin the mid model and pass NO tools.
      expect(opts.model?.id).toBe('gpt-4o-mini');
      expect(opts.tools).toBeUndefined();
      return { content: 'Fast reply.', usage: { inputTokens: 5, outputTokens: 3, totalTokens: 8, estimatedCostUsd: 0.0001 }, finishReason: 'stop' };
    });
    (cascade as any).router = mockRouter(generate);

    const tokens: string[] = [];
    cascade.on('stream:token', (e: { text: string; primary?: boolean }) => { if (e.primary) tokens.push(e.text); });

    const result = await (cascade as any).runFastAnswer({ prompt: 'hi there' }, Date.now(), 'task-fast');

    expect(generate).toHaveBeenCalledTimes(1);
    expect(result.output).toBe('Fast reply.');
    expect(result.t2Results).toEqual([]);
    expect(tokens.join('')).toBe('Fast reply.');
    expect((cascade as any).decisionLog?.some((d: { detail: string }) => /Fast answer/.test(d.detail))).toBe(true);
  });

  it('streams the answer only, and nothing of how its skill was decided', async () => {
    const cascade = new Cascade(baseConfig, process.cwd());
    const generate = vi.fn(async (tier: string, _opts: any, onChunk?: (c: { text: string }) => void) => {
      const pieces = tier === 'T3' ? ['{"skills":', '["k1"]}'] : ['Plants eat ', 'light.'];
      for (const text of pieces) onChunk?.({ text });
      return { content: pieces.join(''), usage: { inputTokens: 5, outputTokens: 3, totalTokens: 8, estimatedCostUsd: 0.0001 }, finishReason: 'stop' };
    });
    const skills = new SkillChoice([{ id: 'b', name: 'Biology teacher', description: 'Teaches biology', instructions: 'HOW TO' }], 'What is photosynthesis?');
    (cascade as any).router = { ...mockRouter(generate), getSkills: () => skills, quickTier: () => 'T3', getTierModel: () => midModel, isPrivateModel: () => false };
    let given = '';
    let page = '';
    cascade.on('stream:token', (e: { text: string }) => { page += e.text; });
    const { output } = await (cascade as any).runFastAnswer({ prompt: 'What is photosynthesis?', streamCallback: (c: { text: string }) => { given += c.text; } }, Date.now(), 'task-fast');
    expect([given, page, output]).toEqual(Array(3).fill('Plants eat light.'));
    expect(generate).toHaveBeenCalledTimes(2);
    expect(generate.mock.calls[1]![1].systemPrompt).toContain('HOW TO');
  });

  describe('with more than its model can read at once', () => {
    const LONG = 'A line of a big file, with some words in it.\n'.repeat(6_000); // ~ 66,000 tokens
    const sizeOf = (opts: any) => opts.messages.reduce((n: number, m: any) => n + Math.ceil(String(m.content).length / 4), 0);
    /** What each call was, for one whose model reads 20,000 tokens. */
    const answer = async (over: Record<string, unknown>, { own = false, extended = true, window = 20_000, fails = false } = {}) => {
      const small = { ...midModel, contextWindow: window };
      const cascade = new Cascade({ ...baseConfig, ...(extended ? { extendedContext: { enabled: true, maxMultiplier: 5 } } : {}) }, process.cwd());
      const calls: Array<{ tier: string; opts: any }> = [];
      const generate = vi.fn(async (tier: string, opts: any) => {
        calls.push({ tier, opts });
        const shortens = /^(Shorten|This is a part|Merge)/.test(String(opts.messages[0].content));
        if (fails && shortens) throw new Error('busy');
        // As long as it may be: that is what has to fit.
        return { content: shortens ? 'In short. '.repeat(opts.maxTokens * 0.4) : 'In short: words.', usage: { inputTokens: 5, outputTokens: 3, totalTokens: 8, estimatedCostUsd: 0.0001 }, finishReason: 'stop' };
      });
      (cascade as any).router = {
        ...mockRouter(generate), isPrivateModel: () => own, getReferenceContextWindow: () => window,
        getRunStats: () => ({ totalTokens: 8 * calls.length, totalCostUsd: 0, inputTokensByTier: { T3: 5 * (calls.length - 1), T2: 5 }, outputTokensByTier: { T3: 3 * (calls.length - 1), T2: 3 } }),
        getSelector: () => ({ getCandidatesForTier: () => [small], selectForTier: () => small }),
      };
      const { usage } = await (cascade as any).runFastAnswer({ prompt: LONG, ...over }, Date.now(), 'task-fast');
      return { shortening: calls.slice(0, -1), last: calls.at(-1)!, small, usage };
    };

    it('shortens it first, in pieces that can be read, so that it fits', async () => {
      const { shortening, last, small, usage } = await answer({});
      expect(shortening.length).toBeGreaterThan(3);
      for (const { tier, opts } of shortening) {
        expect(tier).toBe('T3');
        expect(opts.model).toBeUndefined();
        expect(sizeOf(opts)).toBeLessThan(small.contextWindow);
      }
      expect(sizeOf(last.opts)).toBeLessThan(small.contextWindow - 2_048);
      expect(last.opts.model).toBe(small);
      // What the shortening took is counted with the answer.
      expect(usage).toMatchObject({ inputTokens: 5 * (shortening.length + 1), outputTokens: 3 * (shortening.length + 1), totalTokens: 8 * (shortening.length + 1) });
    });

    it('keeps what is asked word for word, at whichever end it stands', async () => {
      const asked = 'Which function here forgets to close the file?';
      for (const prompt of [`${asked}\n\n${LONG}`, `${LONG}\n\n${asked}`]) {
        const { shortening, last } = await answer({ prompt });
        expect(last.opts.messages.at(-1).content).toContain(asked);
        expect(shortening[0]!.opts.messages[0].content).toContain('Shorten the part to what matters for it');
      }
    });

    it('fits also where one long answer came before a short question, whatever the model can read', async () => {
      const pair = [{ role: 'user', content: 'Explain it all.' }, { role: 'assistant', content: 'What it does, at length. '.repeat(1_600) }]; // 10,000 tokens
      for (const window of [8_192, 12_000]) {
        for (const conversationHistory of [pair, [...pair, ...pair]]) {
          const { shortening, last, small } = await answer({ prompt: 'And the second point?', conversationHistory }, { window });
          expect(shortening.length).toBeGreaterThan(0);
          for (const { opts } of shortening) expect(sizeOf(opts)).toBeLessThan(small.contextWindow);
          expect(sizeOf(last.opts) + Math.ceil(last.opts.systemPrompt.length / 4) + last.opts.maxTokens).toBeLessThanOrEqual(small.contextWindow);
          expect(last.opts.messages.at(-1).content).toBe('And the second point?');
        }
      }
      // Both too long at once.
      const both = await answer({ conversationHistory: pair }, { window: 8_192 });
      expect(sizeOf(both.last.opts) + both.last.opts.maxTokens).toBeLessThan(8_192);
    });

    it('fits also where nobody could shorten it, and says less then', async () => {
      const long = 'What it does, at length. '.repeat(1_600);
      const { last } = await answer({ prompt: 'And then?', conversationHistory: [{ role: 'user', content: 'Hm?' }, { role: 'assistant', content: `${long}The last word.` }] }, { window: 8_192, fails: true });
      expect(sizeOf(last.opts) + last.opts.maxTokens).toBeLessThan(8_192);
      expect(last.opts.messages[0].content).toMatch(/The last word\.$/);
    });

    it('leaves the newest messages as they are where there is room', async () => {
      const old = { role: 'user', content: 'Long ago, a lot was said. '.repeat(2_400) }; // 15,600 tokens
      const recent = [{ role: 'user', content: 'What about B?' }, { role: 'assistant', content: 'B is fine.' }];
      const { last } = await answer({ prompt: 'And C?', conversationHistory: [old, ...recent] });
      expect(last.opts.messages.slice(-3)).toEqual([...recent, { role: 'user', content: 'And C?' }]);
      expect(last.opts.messages[0]).toMatchObject({ role: 'system' });
    });

    it('counts the conversation before it, too', async () => {
      const turn = 'What was said before. '.repeat(1_500); // ~ 8,000 tokens, half of what there is room for
      const before = { conversationHistory: [{ role: 'user', content: turn }, { role: 'assistant', content: 'Yes.' }] };
      // The question goes first: the conversation gives way, down to a third of the room.
      const { last, small } = await answer({ prompt: LONG.slice(0, 36_000), ...before });
      expect(sizeOf(last.opts)).toBeLessThan(small.contextWindow - 2_048);
      expect(last.opts.messages.at(-1).content).toBe(LONG.slice(0, 36_000));
      expect(last.opts.messages.map((m: any) => m.content)).toContain('Yes.');
      const longer = await answer({ prompt: LONG.slice(0, 52_000), ...before });
      expect(sizeOf(longer.last.opts)).toBeLessThan(small.contextWindow - 2_048);
      expect(longer.last.opts.messages.at(-1).content).not.toBe(LONG.slice(0, 52_000));
    });

    it('shows it to no other model where the user has one of their own for this', async () => {
      for (const over of [{ fastAnswerModel: 'mine' }, {}]) {
        const { shortening, small } = await answer(over, { own: true });
        expect(shortening.length).toBeGreaterThan(3);
        for (const { opts } of shortening) expect([opts.model, opts.forceLocal]).toEqual([small, true]);
      }
    });

    it('leaves it as it is where that is not switched on, or it fits', async () => {
      expect((await answer({}, { extended: false })).shortening).toHaveLength(0);
      const { shortening, last } = await answer({ prompt: LONG.slice(0, 20_000) });
      expect(shortening).toHaveLength(0);
      expect(last.opts.messages.at(-1).content).toBe(LONG.slice(0, 20_000));
    });
  });

  it('marks what a provider gives out as a summary of its thinking, and nothing else', async () => {
    const cascade = new Cascade(baseConfig, process.cwd());
    const generate = vi.fn(async (_tier: string, _opts: any, onChunk?: (c: { text: string; isThinkingSummary?: true; begins?: 'marked' }) => void) => {
      onChunk?.({ text: '<think>', begins: 'marked' });
      onChunk?.({ text: 'Looks at the leaves.', isThinkingSummary: true });
      onChunk?.({ text: '</think>' });
      onChunk?.({ text: 'Plants eat light.' });
      return { content: 'Plants eat light.', usage: { inputTokens: 5, outputTokens: 3, totalTokens: 8, estimatedCostUsd: 0.0001 }, finishReason: 'stop' };
    });
    (cascade as any).router = mockRouter(generate);
    const summaries: Array<string | undefined> = [];
    const begins: Array<string | undefined> = [];
    cascade.on('stream:token', (e: { summaryDelta?: string; begins?: string }) => { summaries.push(e.summaryDelta); begins.push(e.begins); });
    await (cascade as any).runFastAnswer({ prompt: 'What is photosynthesis?' }, Date.now(), 'task-fast');
    expect(summaries).toEqual([undefined, 'Looks at the leaves.', undefined, undefined]);
    expect(begins).toEqual(['marked', undefined, undefined, undefined]);
  });

  it('forbids passing off an action it cannot take as one it took', async () => {
    // "You have no tools … do not claim to" was already here, and a model
    // still "simulated" the browse it could not do and presented the result.
    const cascade = new Cascade(baseConfig, process.cwd());
    let systemPrompt = '';
    const generate = vi.fn(async (_t: string, opts: any) => { systemPrompt = opts.systemPrompt; return { content: 'ok', usage: {}, finishReason: 'stop' }; });
    (cascade as any).router = mockRouter(generate);

    await (cascade as any).runFastAnswer({ prompt: 'open the site and ask its chatbot' }, Date.now(), 'task-fast-honest');

    expect(systemPrompt).toContain(ACTING_INTEGRITY_RULE);
  });

  it('passes recent conversation history into the single call', async () => {
    const cascade = new Cascade(baseConfig, process.cwd());
    let seenMessages: any[] = [];
    const generate = vi.fn(async (_t: string, opts: any) => { seenMessages = opts.messages; return { content: 'ok', usage: {}, finishReason: 'stop' }; });
    (cascade as any).router = mockRouter(generate);

    await (cascade as any).runFastAnswer(
      { prompt: 'and the second one', conversationHistory: [{ role: 'assistant', content: '1) A  2) B' }] },
      Date.now(), 'task-fast-2',
    );

    expect(seenMessages[0]).toEqual({ role: 'assistant', content: '1) A  2) B' });
    expect(seenMessages[seenMessages.length - 1]).toEqual({ role: 'user', content: 'and the second one' });
  });

  describe('when no model resolves, it names the setting to fix', () => {
    /** A router where nothing resolves, with the given probe failures to report. */
    function deadRouter(failures: Array<{ provider: string; reason: string }> = []) {
      return {
        getSelector: () => ({ getCandidatesForTier: () => [], selectForTier: () => null }),
        providerProbeFailures: () => failures,
        setRunSignal: () => {},
      };
    }

    it('blames the pinned model, not an unrelated provider that also failed', async () => {
      // A stale or mistyped fastAnswerModel fails even when every provider is
      // healthy. Leading with some other provider's probe failure would send
      // the user to fix a setting that is fine.
      const cascade = new Cascade(baseConfig, process.cwd());
      (cascade as any).router = deadRouter([{ provider: 'gemini', reason: 'HTTP 403' }]);

      await expect((cascade as any).runFastAnswer(
        { prompt: 'hi', fastAnswerModel: 'gpt-4o-typo' }, Date.now(), 'task-pin',
      )).rejects.toThrow(/pinned model "gpt-4o-typo" could not be resolved/);
    });

    it('still carries the probe failures as context, since the pin may name that provider', async () => {
      const cascade = new Cascade(baseConfig, process.cwd());
      (cascade as any).router = deadRouter([{ provider: 'gemini', reason: 'API key not valid' }]);

      await expect((cascade as any).runFastAnswer(
        { prompt: 'hi', fastAnswerModel: 'gemini-2.5-flash' }, Date.now(), 'task-pin-2',
      )).rejects.toThrow(/API key not valid/);
    });

    it('reports the probe failure when nothing was pinned', async () => {
      const cascade = new Cascade(baseConfig, process.cwd());
      (cascade as any).router = deadRouter([{ provider: 'gemini', reason: 'API key not valid' }]);

      await expect((cascade as any).runFastAnswer({ prompt: 'hi' }, Date.now(), 'task-no-pin'))
        .rejects.toThrow(/gemini: API key not valid/);
    });

    it('only says "add an API key" when there is genuinely nothing configured', async () => {
      const cascade = new Cascade(baseConfig, process.cwd());
      (cascade as any).router = deadRouter([]);

      await expect((cascade as any).runFastAnswer({ prompt: 'hi' }, Date.now(), 'task-empty'))
        .rejects.toThrow(/add a provider API key first/);
    });
  });
});

describe('Small-talk gate (auto fast answer) + terse option replies', () => {
  const cascade = new Cascade(baseConfig, process.cwd()) as any;

  it('treats greetings and self-identity questions as small talk', () => {
    expect(cascade.looksLikeSmallTalk('hi')).toBe(true);
    expect(cascade.looksLikeSmallTalk('Hello!')).toBe(true);
    expect(cascade.looksLikeSmallTalk('thanks')).toBe(true);
    expect(cascade.looksLikeSmallTalk('who are you?')).toBe(true);
    expect(cascade.looksLikeSmallTalk('what can you do')).toBe(true);
    expect(cascade.looksLikeSmallTalk('hey there')).toBe(true);
  });

  it('does NOT treat lookups, tasks, or terse confirmations as small talk', () => {
    // These need tools or real context — they stay on the worker path.
    expect(cascade.looksLikeSmallTalk('what is a monad')).toBe(false);
    expect(cascade.looksLikeSmallTalk('show me the config file')).toBe(false);
    expect(cascade.looksLikeSmallTalk('list the failing tests')).toBe(false);
    expect(cascade.looksLikeSmallTalk('tell me the latest on the launch')).toBe(false);
    expect(cascade.looksLikeSmallTalk('fix the typo in README')).toBe(false);
    // Bare confirmations in an ongoing conversation are task input.
    const history = [{ role: 'assistant', content: 'Shall I proceed with the refactor?' }];
    expect(cascade.looksLikeSmallTalk('yes', history)).toBe(false);
    expect(cascade.looksLikeSmallTalk('ok', history)).toBe(false);
  });

  it('recognises terse option replies', () => {
    expect(cascade.looksLikeTerseOptionReply('3')).toBe(true);
    expect(cascade.looksLikeTerseOptionReply('b)')).toBe(true);
    expect(cascade.looksLikeTerseOptionReply('(2)')).toBe(true);
    expect(cascade.looksLikeTerseOptionReply('option 2')).toBe(true);
    expect(cascade.looksLikeTerseOptionReply('3 please, and make it a chart')).toBe(false);
    expect(cascade.looksLikeTerseOptionReply('proceed')).toBe(false);
  });

  it('ignores a context-free on-device hint for a terse option reply and classifies with history', async () => {
    const c = new Cascade(baseConfig, process.cwd());
    const generate = vi.fn().mockResolvedValue({
      content: 'Simple',
      usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2, estimatedCostUsd: 0 },
      finishReason: 'stop',
    });
    (c as any).router = { generate, quickTier: () => 'T1' };
    const history: ConversationMessage[] = [
      { role: 'assistant', content: 'Which would you like? 1) a table 2) prose 3) a recommendation chart' },
    ];
    // The tiny on-device model said Complex for "3" — that hint must be ignored
    // in favour of the LLM classifier, which sees the conversation.
    const complexity = await (c as any).determineComplexity('3', '/dummy', history, 'Complex');
    expect(generate).toHaveBeenCalledTimes(1);
    expect(complexity).toBe('Simple');
  });

  it('still honours an on-device hint for a normal prompt', async () => {
    const c = new Cascade(baseConfig, process.cwd());
    const generate = vi.fn();
    (c as any).router = { generate, quickTier: () => 'T1' };
    const complexity = await (c as any).determineComplexity(
      'refactor the auth flow to use sessions', '/dummy', [], 'Moderate',
    );
    expect(generate).not.toHaveBeenCalled(); // hint used, no classifier round-trip
    expect(complexity).toBe('Moderate');
  });
});

describe('Extended context (compaction integration)', () => {
  const enabledConfig: CascadeConfig = { ...baseConfig, extendedContext: { enabled: true, maxMultiplier: 2 } };

  function mockRouter(window: number | undefined, generate = vi.fn(async () => ({ content: 'CONDENSED', usage: {}, finishReason: 'stop' }))) {
    return { getReferenceContextWindow: () => window, generate };
  }

  it('is a no-op when extended context is disabled', async () => {
    const cascade = new Cascade(baseConfig, process.cwd());
    (cascade as any).router = mockRouter(1000);
    const opts = { prompt: 'x'.repeat(100_000), conversationHistory: [] };
    expect(await (cascade as any).applyExtendedContext(opts)).toBe(opts);
  });

  it('is a no-op when the model window is unknown', async () => {
    const cascade = new Cascade(enabledConfig, process.cwd());
    (cascade as any).router = mockRouter(undefined);
    const opts = { prompt: 'x'.repeat(100_000), conversationHistory: [] };
    expect(await (cascade as any).applyExtendedContext(opts)).toBe(opts);
  });

  it('folds an over-budget history into a leading summary (automatic)', async () => {
    const cascade = new Cascade(enabledConfig, process.cwd());
    const generate = vi.fn(async () => ({ content: 'CONDENSED', usage: {}, finishReason: 'stop' }));
    (cascade as any).router = mockRouter(1000, generate); // budget 800 tokens
    const history: ConversationMessage[] = Array.from({ length: 20 }, (_, i) => ({
      role: i % 2 ? 'assistant' : 'user', content: 'x'.repeat(400), // ~100 tokens each → ~2000 total
    }));
    const out = await (cascade as any).applyExtendedContext({ prompt: 'hi', conversationHistory: history });
    expect(generate).toHaveBeenCalled();
    expect(out.conversationHistory[0].role).toBe('system');
    expect(out.conversationHistory.length).toBeLessThan(history.length);
  });

  // Window 1000 → budget 800, cap 2× = 2000 tokens (~8000 chars). An input well
  // past the window still spans several chunks after the cap, so map-reduce runs.
  const bigInput = 'word here and there. '.repeat(1500); // ~31500 chars ≫ 1000-token window

  it('says, to whoever asked and to the model, when part of the input was not read or not told', async () => {
    const told = async (content: string, input: string) => {
      const cascade = new Cascade(enabledConfig, process.cwd());
      (cascade as any).router = mockRouter(1000, vi.fn(async () => ({ content, usage: {}, finishReason: 'stop' })));
      let notice: { truncated?: boolean } = {};
      cascade.on('context:compacted', (e: any) => { notice = e; });
      const out = await (cascade as any).applyExtendedContext({ prompt: input, conversationHistory: [] });
      return [notice.truncated, out.prompt.includes('left out here altogether')];
    };
    // More than may be read, all of it read and told, and read but told at a length that does not fit.
    expect(await told('S', bigInput)).toEqual([true, true]);
    expect(await told('S', bigInput.slice(0, 7_000))).toEqual([false, false]);
    expect(await told('S'.repeat(2_000), bigInput.slice(0, 7_000))).toEqual([true, true]);
  });

  it('compacts a single oversized input when there is no confirm listener (proceeds)', async () => {
    const cascade = new Cascade(enabledConfig, process.cwd());
    const generate = vi.fn(async () => ({ content: 'S', usage: {}, finishReason: 'stop' }));
    (cascade as any).router = mockRouter(1000, generate);
    const out = await (cascade as any).applyExtendedContext({ prompt: bigInput, conversationHistory: [] });
    expect(generate).toHaveBeenCalled();
    expect(out.prompt).not.toBe(bigInput);
  });

  it('leaves the oversized input untouched when the confirm is rejected', async () => {
    const cascade = new Cascade(enabledConfig, process.cwd());
    const generate = vi.fn(async () => ({ content: 'S', usage: {}, finishReason: 'stop' }));
    (cascade as any).router = mockRouter(1000, generate);
    cascade.on('context:approval-required', () => cascade.resolveContextApproval(false));
    const out = await (cascade as any).applyExtendedContext({ prompt: bigInput, conversationHistory: [] });
    expect(out.prompt).toBe(bigInput);
    expect(generate).not.toHaveBeenCalled();
  });

  it('announces that the confirm is over, whichever way it was answered', async () => {
    // The one thing this gate never said. Its three siblings all announce their
    // ending and hosts depend on it: the cloud server keeps the open question so
    // a reloaded page can be handed it back, and without a closure event there
    // is no reliable delete — the ANSWER arrives as an inbound socket message
    // the replay store never sees. A reconnecting page would have been shown a
    // question it had already decided, with buttons reaching a gate that is
    // gone.
    const cascade = new Cascade(enabledConfig, process.cwd());
    (cascade as any).router = mockRouter(1000, vi.fn(async () => ({ content: 'S', usage: {}, finishReason: 'stop' })));
    const closed: unknown[] = [];
    cascade.on('context:approval-closed', (e) => { closed.push(e); });
    cascade.on('context:approval-required', () => cascade.resolveContextApproval(true));

    await (cascade as any).applyExtendedContext({ prompt: bigInput, conversationHistory: [] });
    expect(closed, 'approved is an ending too').toHaveLength(1);

    cascade.removeAllListeners('context:approval-required');
    cascade.on('context:approval-required', () => cascade.resolveContextApproval(false));
    await (cascade as any).applyExtendedContext({ prompt: bigInput, conversationHistory: [] });
    expect(closed, 'and so is denied').toHaveLength(2);
  });

  it('announces the ending when nobody ever answered', async () => {
    // The gate resolves TRUE on its own two-minute timer — deliberately, since
    // the feature is opt-in and the budget cap is the real guardrail. That path
    // settles the gate without any host involvement at all, so it is exactly
    // the one where a dialog would be left standing over a run that has already
    // moved on.
    vi.useFakeTimers();
    try {
      const cascade = new Cascade(enabledConfig, process.cwd());
      (cascade as any).router = mockRouter(1000, vi.fn(async () => ({ content: 'S', usage: {}, finishReason: 'stop' })));
      const closed: unknown[] = [];
      cascade.on('context:approval-closed', (e) => { closed.push(e); });
      // Asked, and never answered.
      cascade.on('context:approval-required', () => { /* nobody is there */ });

      const running = (cascade as any).applyExtendedContext({ prompt: bigInput, conversationHistory: [] });
      await vi.advanceTimersByTimeAsync(120_001);
      await running;

      expect(closed, 'the timeout is an ending like any other').toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('.cascadeignore reaches the tools', () => {
  it("applies the workspace's .cascadeignore once init() runs", async () => {
    // Nothing used to hand the file's patterns to the tool registry, so a
    // .cascadeignore protected nothing: file_read opened what it listed.
    const fsp = await import('node:fs/promises');
    const os = await import('node:os');
    const nodePath = await import('node:path');
    const workspace = await fsp.mkdtemp(nodePath.join(os.tmpdir(), 'cascade-ignore-init-'));
    try {
      await fsp.mkdir(nodePath.join(workspace, 'private'));
      await fsp.writeFile(nodePath.join(workspace, 'private', 'plan.txt'), 'secret plan', 'utf-8');
      await fsp.writeFile(nodePath.join(workspace, '.cascadeignore'), 'private/\n', 'utf-8');
      const cascade = new Cascade(baseConfig, workspace);
      const { EventEmitter } = await import('node:events');
      const emitter = new EventEmitter();
      (cascade as any).router = new Proxy(emitter, {
        get(target, prop, receiver) {
          const existing = Reflect.get(target, prop, receiver);
          if (typeof existing === 'function') return existing.bind(target);
          if (existing !== undefined) return existing;
          return () => Promise.resolve();
        },
      });
      await cascade.init();
      await expect(
        cascade.getToolRegistry().execute('file_read', { path: 'private/plan.txt' }, { tierId: 'T3', sessionId: 's' }),
      ).rejects.toThrow(/cascadeignore/);
    } finally {
      await fsp.rm(workspace, { recursive: true, force: true });
    }
  });
});

// The record of what local-only subtasks wrote was read only when one
// existed at start: a run begun before another wrote its first entry never
// saw it, and its cloud workers read those files.
describe('what local-only subtasks wrote reaches every run in the workspace', () => {
  it('is read by a run that started before the record existed', async () => {
    const fsp = await import('node:fs/promises');
    const os = await import('node:os');
    const nodePath = await import('node:path');
    const { PrivacyPaths } = await import('./privacy/paths.js');
    const workspace = await fsp.mkdtemp(nodePath.join(os.tmpdir(), 'cascade-derived-init-'));
    try {
      const cascade = new Cascade(baseConfig, workspace);
      new PrivacyPaths([], { workspaceRoot: workspace }).addDerived(['summary.md']);
      expect((cascade as any).router.getPrivacyPaths()?.isLocalOnly('summary.md')).toBe(true);
    } finally {
      await fsp.rm(workspace, { recursive: true, force: true });
    }
  });
});

// An embedder builds a Cascade without a ConfigManager; the project's state
// still moves out of its .cascade/ the first time.
describe('a project opened by an embedder', () => {
  it('has its state moved out of .cascade/', async () => {
    const fsp = await import('node:fs/promises');
    const os = await import('node:os');
    const nodePath = await import('node:path');
    const { statePath } = await import('../config/project-state.js');
    const workspace = await fsp.realpath(await fsp.mkdtemp(nodePath.join(os.tmpdir(), 'cascade-embed-')));
    try {
      await fsp.mkdir(nodePath.join(workspace, '.cascade'));
      await fsp.writeFile(nodePath.join(workspace, '.cascade', 'dead-models.json'), '{}');
      new Cascade(baseConfig, workspace);
      await expect(fsp.stat(nodePath.join(workspace, '.cascade'))).rejects.toThrow();
      expect(await fsp.readFile(statePath(workspace, 'dead-models.json'), 'utf8')).toBe('{}');
    } finally {
      await fsp.rm(workspace, { recursive: true, force: true });
    }
  });
});

// A relative codeIndex.dbPath was protected under the workspace but opened
// under the process's directory — elsewhere on desktop and the server.
describe('the code index opens the database it protects', () => {
  it('resolves a relative dbPath against the workspace, not the process', async () => {
    const fsp = await import('node:fs/promises');
    const os = await import('node:os');
    const nodePath = await import('node:path');
    const workspace = await fsp.realpath(await fsp.mkdtemp(nodePath.join(os.tmpdir(), 'cascade-index-path-')));
    const rel = `idx-${process.pid}/code.db`;
    try {
      const cascade = new Cascade({
        ...baseConfig,
        providers: [{ type: 'openai', apiKey: 'sk-test' }],
        codeIndex: { enabled: true, dbPath: rel, autoRefresh: false },
      } as CascadeConfig, workspace);
      await (cascade as any).initCodeIndex();
      await expect(fsp.stat(nodePath.join(workspace, rel))).resolves.toBeTruthy();
      await expect(fsp.stat(nodePath.resolve(rel))).rejects.toThrow();
      expect(cascade.getToolRegistry().isProtected(nodePath.join(workspace, rel))).toBe(true);
    } finally {
      await fsp.rm(workspace, { recursive: true, force: true });
      await fsp.rm(nodePath.resolve(`idx-${process.pid}`), { recursive: true, force: true });
    }
  });
});

describe('provider:exhausted reaches consumers', () => {
  it('forwards the router event to Cascade listeners and records it in /why', async () => {
    // The policy this PR settled on is "continue on another provider, but say
    // so". The saying-so half is a chain — router emits, Cascade re-emits, a
    // client renders — and the middle link was the one nothing tested. A break
    // here is silent: the run just quietly spends on a different account.
    const cascade = new Cascade(baseConfig, process.cwd());

    // A stand-in router with the EventEmitter surface init() subscribes to.
    const { EventEmitter } = await import('node:events');
    const emitter = new EventEmitter();
    // Real EventEmitter behaviour for the event surface under test; a harmless
    // no-op for every other method init() happens to call, so this test does
    // not have to track the router's whole API to assert one wire.
    const fakeRouter = new Proxy(emitter, {
      get(target, prop, receiver) {
        const existing = Reflect.get(target, prop, receiver);
        if (typeof existing === 'function') return existing.bind(target);
        if (existing !== undefined) return existing;
        // A resolved promise, because init() fires several of these and attaches
        // .catch() to them; harmless where the result is ignored.
        return () => Promise.resolve();
      },
    });
    (cascade as any).router = fakeRouter;

    await cascade.init();

    const seen: Array<Record<string, unknown>> = [];
    cascade.on('provider:exhausted', (e: Record<string, unknown>) => seen.push(e));

    emitter.emit('provider:exhausted', {
      provider: 'gemini',
      modelId: 'gemini-2.5-flash',
      kind: 'quota_exhausted',
      message: 'Quota or billing limit reached on gemini-2.5-flash.',
      failedOverTo: 'azure:prod-gpt5',
    });

    expect(seen).toHaveLength(1);
    expect(seen[0]!['provider']).toBe('gemini');
    expect(seen[0]!['failedOverTo']).toBe('azure:prod-gpt5');

    // And it lands in the decision trail under its own kind, not folded into
    // 'failover' — an account going out of service is not a routing choice.
    const trail = cascade.getDecisionLog();
    const entry = trail.find((d) => d.kind === 'provider-exhausted');
    expect(entry).toBeDefined();
    expect(entry!.detail).toContain('gemini:gemini-2.5-flash');
    expect(entry!.detail).toContain('azure:prod-gpt5');
  });
});

describe('secretValuesIn — what the process jail keeps out of a command\'s environment', () => {
  it('finds every credential by its field name, wherever it sits in the config', () => {
    const found = secretValuesIn({
      providers: [
        { type: 'anthropic', apiKey: 'sk-ant-1' },
        { type: 'azure', apiKey: 'az-2', baseUrl: 'https://x.openai.azure.com' },
        { type: 'anthropic', authToken: 'oauth-3' },
      ],
      tools: { webSearch: { tavilyApiKey: 'tvly-4', searxngUrl: 'http://searx' }, remoteBrowser: { apiKey: 'steel-5' } },
      models: { t1: 'claude-opus' },
    });
    expect(found.sort()).toEqual(['az-2', 'oauth-3', 'sk-ant-1', 'steel-5', 'tvly-4']);
  });
});

// The host was handed a local-only subtask's request like any other, with
// nothing to tell it that the input may carry what the subtask read.
describe('Cascade.reconfigure: Auto routing settings apply on the next run (Codex on 27db466)', () => {
  it('turning facts off reaches the router workers ask (Codex on 4daf87b)', async () => {
    const c = new Cascade({ ...baseConfig } as never, '/tmp');
    (c as unknown as { initialized: boolean }).initialized = true;
    expect(c.getRouter().getKnowledgeConfig().factsExtraction).toBe(true);
    await c.reconfigure({ ...baseConfig, knowledge: { factsExtraction: false } } as never);
    expect(c.getRouter().getKnowledgeConfig().factsExtraction).toBe(false);
  });

  it('makes the analyzer again for a new bias, makes one when Auto is turned on, and drops it when off', async () => {
    const c = new Cascade({ ...baseConfig, cascadeAuto: false } as never, '/tmp');
    const analyzer = () => (c as unknown as { taskAnalyzer?: { bias?: string } }).taskAnalyzer;
    const routerAnalyzer = () => (c.getRouter() as unknown as { taskAnalyzer?: unknown }).taskAnalyzer;
    expect(analyzer()).toBeUndefined();
    await c.reconfigure({ ...baseConfig, cascadeAuto: true, autoBias: 'cost' } as never);
    const first = analyzer();
    expect(first).toBeDefined();
    expect(routerAnalyzer()).toBe(first);
    await c.reconfigure({ ...baseConfig, cascadeAuto: true, autoBias: 'quality' } as never);
    expect(analyzer()).not.toBe(first);
    expect(routerAnalyzer()).toBe(analyzer());
    await c.reconfigure({ ...baseConfig, cascadeAuto: false } as never);
    expect(analyzer()).toBeUndefined();
    expect(routerAnalyzer()).toBeUndefined();
  });
});

describe('approvalRequestFor', () => {
  it('says when the request is a local-only subtask\'s, so a host can withhold its input', async () => {
    const { approvalRequestFor } = await import('./cascade.js');
    const req = {
      id: 'r1', requestedBy: 't3', parentT2Id: 't2', toolName: 'shell', input: { command: 'ls' },
      isDangerous: true, subtaskContext: 'Summarize', sectionContext: 'Summarize',
    };
    expect(approvalRequestFor({ ...req, localOnly: true } as never).localOnly).toBe(true);
    expect(approvalRequestFor(req as never).localOnly).toBeUndefined();
    expect(approvalRequestFor(req as never).input).toEqual({ command: 'ls' });
  });

  it("a local-only call's risk keeps its kind but not words taken from its input (Codex on 53bc237)", async () => {
    const { approvalRequestFor } = await import('./cascade.js');
    const { assessRisk } = await import('./permissions/risk.js');
    const input = { command: "pkill -f 'PRIVATE_PROJECT_IDENTIFIER'" };
    const req = {
      id: 'r1', requestedBy: 't3', parentT2Id: 't2', toolName: 'shell', input,
      isDangerous: true, subtaskContext: 's', sectionContext: 's', risk: assessRisk('shell', input, '/proj'),
    };
    expect(req.risk.reason).toContain('PRIVATE_PROJECT_IDENTIFIER');
    const shown = approvalRequestFor({ ...req, localOnly: true } as never);
    expect(shown.risk).toEqual({ level: 'risky', category: 'processes', reason: 'stops processes or containers' });
    expect(JSON.stringify(shown.risk)).not.toContain('PRIVATE');
    expect(approvalRequestFor(req as never).risk?.reason).toContain('PRIVATE_PROJECT_IDENTIFIER');
  });

  it('tells the person when only they can allow it, rather than that the tiers could not decide', async () => {
    const { approvalRequestFor } = await import('./cascade.js');
    const req = {
      id: 'r2', requestedBy: 't3', parentT2Id: 't2', toolName: 'browser_control', input: { action: 'click', target: 'button "Subscribe"' },
      isDangerous: true, subtaskContext: 'Inspect the channel', sectionContext: 'Research', askPerson: true,
    };
    expect(approvalRequestFor(req as never).description).toBe('T3 Worker "Inspect the channel" wants to do this in your own browser, signed in as you. It may not be undoable, so only you can allow it.');
    expect(approvalRequestFor({ ...req, askPerson: undefined, trail: [{ tier: 'T2', verdict: 'unsure', reason: 'T2: unsure' }] } as never).description).toContain('T2 and T1 could not determine');
    // Not asked for advice (the default for a dangerous call): it doesn't say they were.
    expect(approvalRequestFor({ ...req, askPerson: undefined } as never).description).toBe('T3 Worker "Inspect the channel" wants to run "browser_control".');
  });
});

describe('prompt checks that run on the user\'s text', () => {
  type Checks = {
    isCasualGreeting(p: string): boolean;
    looksLikeSmallTalk(p: string, h?: unknown[]): boolean;
    looksLikeSimpleArtifactTask(p: string): boolean;
    buildSignals(p: string): { scaleCount: number };
  };
  const checks = () => new Cascade(baseConfig, '/tmp') as unknown as Checks;

  it('classify as before', () => {
    const c = checks();
    expect(c.isCasualGreeting('Thanks!!?')).toBe(true);
    expect(c.isCasualGreeting('thanks for the help')).toBe(false);
    expect(c.looksLikeSmallTalk('hey there!')).toBe(true);
    expect(c.looksLikeSmallTalk('hello, cascade.')).toBe(true);
    expect(c.looksLikeSmallTalk('hello build me an app')).toBe(false);
    expect(c.looksLikeSimpleArtifactTask('please create a notes.md file')).toBe(true);
    expect(c.looksLikeSimpleArtifactTask('create a report.md comparing vendors')).toBe(false);
    expect(c.looksLikeSimpleArtifactTask('create a file\ncalled notes.md')).toBe(false);
    expect(c.buildSignals('build the backend and then also wire up the frontend').scaleCount).toBe(2);
    expect(c.buildSignals('build a dashboard:\n- charts\n- filters for the team').scaleCount).toBe(1);
    expect(c.buildSignals('build an app; the application stores notes locally').scaleCount).toBe(1);
    expect(c.buildSignals('add rate limits to an authentication service today').scaleCount).toBe(1);
    expect(c.buildSignals('build a backend service and an admin dashboard').scaleCount).toBe(2);
  });

  it.each([
    ['build a payments service and a notifications service', 2],
    ['build a mobile app with a backend for orders', 2],
    ['build a web app and a mobile app', 2],
    ['build an admin dashboard and a customer dashboard', 2],
    ['Build a todo app; the application should persist its items', 1],
    ['Implement rate limiting in the authentication service', 0], // one already there
    ['Create a backend service that exposes the inventory over a small REST api with tests', 1],
    ['Build a full-stack web application with an authentication system and a REST api', 2],
    ['build a new backend service and an admin dashboard for the deploy pipeline', 2], // the pipeline exists
    ['Implement the bank account module so the whole test suite passes across the project', 0],
    ['Implement auth for my todo app', 0],
    ['Implement caching in the orders service so it stops hammering the inventory service', 1], // under 2: no floor
    ['Implement a login screen in my app and connect it to our backend', 0],
    ['Implement CSV export on the app\'s dashboard', 0],
    ['Build an app that calls a weather service', 2], // an app plus an integration: needs a design
    ['Build three microservices for orders, payments and shipping', 3],
    ['build a backend and a front-end', 2],
    ['Create a React frontend app with a todo list', 1],
    ['Refactor the retry logic in the two services', 0],
    ['Build a dashboard that reads from backend service data', 2], // the backend, not "from backend"
    ['Build a Node.js backend service', 1],
    ['Implement request tracing in our two services', 0],
    ['Refactor the logging helper shared by multiple services', 0],
    ['Implement a retry between the billing service and the orders service', 0],
    ['Integrate the billing service with the orders service', 1], // under 2: no floor
  ] as const)('counts the system components a prompt names: %s -> %d', (prompt, n) => {
    expect(checks().buildSignals(prompt).scaleCount).toBe(n);
  });

  it('stay linear on input made to make a regex backtrack', () => {
    const c = checks();
    const started = Date.now();
    c.isCasualGreeting(`${'!'.repeat(50_000)}x`);
    c.looksLikeSmallTalk(`hi${' '.repeat(50_000)}!x`);
    c.looksLikeSimpleArtifactTask(`create ${'create '.repeat(20_000)}`);
    c.buildSignals(`build an app ${'and '.repeat(20_000)}x`);
    c.buildSignals(`build an app${'\n'.repeat(50_000)}x`);
    c.buildSignals(`build ${'a-'.repeat(50_000)}x app`);
    expect(Date.now() - started).toBeLessThan(1000);
  });
});
