// ─────────────────────────────────────────────
//  Cascade Cloud Server — Express App
// ─────────────────────────────────────────────

import express from 'express';
import rateLimit from 'express-rate-limit';
import type { BrowserRelay } from './browser-relay.js';
import type { WorkspaceRelay } from './workspace-relay.js';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { registerWorkConnections } from './work-connections.js';
import { AZURE_BASE_MODELS, discoverMcpTools, workApp } from '#cascade-ai';
import type { CloudEnv } from './env.js';
import type { CloudStore, OAuthProvider } from './db.js';
import {
  createSessionToken,
  createNativeAccessToken,
  setSessionCookie,
  clearSessionCookie,
  sessionMiddleware,
  parseCookies,
  type AuthedRequest,
  sessionOf,
} from './auth/session.js';
import { providerIsUsable, providerRationsSessions } from './remote-browser.js';
import { formatZodError, remoteBrowserControls } from './runs.js';
import { acceptMemories, buildChatRows } from './memory-build.js';
import { ZodError, z } from 'zod';
import { NativeAuthStore, isLoopbackRedirect, hashRefreshToken } from './native-auth.js';
import { githubAuthUrl, exchangeGithubCode, googleAuthUrl, exchangeGoogleCode, type OAuthProfile } from './auth/oauth.js';
import { limitsForPlan, ORPHAN_UPLOAD_TTL_MS, todayKey, checkStorageQuota } from './entitlements.js';
import { checkEndpointUrl, endpointLabel } from './user-endpoint.js';
import { encryptAtRest } from './secrets.js';
import { buildSpendReport, DEVICE_RUN_ID, deviceEndedAt, deviceRunSpendId, parsePeriod, parseTimeZone, spendEntryFromRun } from './spend.js';
import { skillCatalog } from './skills.js';
import { sandboxRuntimes } from './sandbox-runtimes.js';
import { runnerHost, runnerMiddleware, runnerRateLimit } from './runner.js';
import { tenantScratchDir } from './paths.js';
import { pendingMediaPath, sweepPendingMediaInBackground } from './pending-media.js';
import {
  billingConfig, makeRazorpay, createSubscription, cancelSubscription,
  verifyWebhookSignature, planForStatus, subscriptionFromWebhook,
} from './billing.js';
import { HandoffStore, parseHandoffBody } from './handoff.js';
import { DownloadResolver, isTargetId, isCascadeReleaseAsset, RELEASES_PAGE_URL } from './downloads.js';
import { LeaderboardService } from './leaderboard.js';
import { DocumentTooLargeError, ExtractionBusyError, MAX_DOCUMENT_BYTES, parseDocument, resolveDocumentMime } from './documents.js';
import { connectorCatalog, getConnector, validateRemoteMcpUrl } from './mcp.js';
import { McpOAuthFlows, encodeOAuthBlob, resolveRunMcpServers } from './mcp-oauth.js';
import {
  BrokerFlows, getBrokerProvider, brokerConfigured, brokeredConnectorIds,
  brokerAuthorizeUrl, brokerExchangeCode,
} from './connect-broker.js';
import { registerOpenAiCompatRoutes, OPENAI_COMPAT_JSON_ROUTES } from './openai-compat.js';
import { registerProjectRoutes } from './projects.js';
import { registerShareRoutes } from './shares.js';
import { registerScheduleRoutes, type ScheduleRunner } from './schedules.js';
import { Notifier, registerPushRoutes } from './push.js';
import { registerAppAccessRoutes } from './app-access.js';
import { registerHuggingFace, huggingFaceOffered } from './huggingface.js';
import { copilotAccounts, registerCopilotRoutes } from './copilot.js';
import { registerAppOAuthRoutes } from './app-oauth.js';

const IMAGE_MIME_TYPES = new Set(['image/jpeg', 'image/png', 'image/gif', 'image/webp']);
const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;
const MAX_MEMORY_LEN = 2000;
const MAX_MEMORY_CATEGORY_LEN = 32;
const MAX_TITLE_LEN = 120;
const SEARCH_PAGE = 50;

/**
 * `before=<updatedAt>:<id>` from a search page's last chat. Absent is the first
 * page (undefined); anything else malformed is null.
 */
export function parseSearchCursor(raw: unknown): { updatedAt: number; id: string } | undefined | null {
  if (raw === undefined) return undefined;
  if (typeof raw !== 'string') return null;
  const m = /^(\d{1,15}):([\w-]{1,64})$/.exec(raw);
  return m ? { updatedAt: Number(m[1]), id: m[2]! } : null;
}

/** Upper bound on a persisted message (well above any real turn; a light DoS rail). */
const MAX_MESSAGE_LEN = 500_000;
/** A run's /why report as a device sends it: numbers and model ids, never content. */
const MAX_RUN_WHY_LEN = 64_000;
const MAX_SKILL_NAME_LEN = 60;
const MAX_SKILL_DESC_LEN = 200;
const MAX_SKILL_PROMPT_LEN = 8000;
// A generous ceiling so one account can't fill the shared DB with presets.
const MAX_SKILLS_PER_USER = 50;

/** Reads + trims an optional short category, or null when blank/oversized/absent. */
function parseCategory(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim().slice(0, MAX_MEMORY_CATEGORY_LEN);
  return trimmed ? trimmed : null;
}

/** Shapes a stored custom skill into the same wire shape as the /api/skills catalog. */
function customSkillView(s: { id: string; name: string; description: string; usageCount: number; systemPrompt: string }) {
  return { id: s.id, name: s.name, description: s.description, custom: true as const, usageCount: s.usageCount, systemPrompt: s.systemPrompt };
}

/** Validates a custom-skill create/update body into a normalized shape. */
function parseSkillBody(
  body: unknown,
): { name: string; description: string; systemPrompt: string } | { error: string } {
  const b = (body ?? {}) as Record<string, unknown>;
  const name = typeof b['name'] === 'string' ? b['name'].trim() : '';
  const description = typeof b['description'] === 'string' ? b['description'].trim() : '';
  const systemPrompt = typeof b['systemPrompt'] === 'string' ? b['systemPrompt'].trim() : '';
  if (!name) return { error: 'Skill name is required' };
  if (name.length > MAX_SKILL_NAME_LEN) return { error: `Name must be ≤ ${MAX_SKILL_NAME_LEN} characters` };
  if (description.length > MAX_SKILL_DESC_LEN) return { error: `Description must be ≤ ${MAX_SKILL_DESC_LEN} characters` };
  if (!systemPrompt) return { error: 'Skill instructions are required' };
  if (systemPrompt.length > MAX_SKILL_PROMPT_LEN) return { error: `Instructions must be ≤ ${MAX_SKILL_PROMPT_LEN} characters` };
  return { name, description, systemPrompt };
}

const OAUTH_STATE_COOKIE = 'cascade_oauth_state';
const OAUTH_STATE_TTL_MS = 10 * 60 * 1000;

/** Self-contained HTML for the device-approval page. No external resources
 *  (CSP-safe); the form calls the approve API with the session cookie. */
function renderActivatePage(authed: boolean, webOrigin: string, prefill: string): string {
  const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
  const body = authed
    ? `<form id="f"><label for="c">Device code</label>
         <input id="c" name="user_code" autocomplete="off" spellcheck="false" value="${esc(prefill)}" placeholder="WXYZ-1234" />
         <button type="submit">Approve device</button></form>
       <p id="msg" role="status"></p>
       <script>
         var f=document.getElementById('f'),m=document.getElementById('msg');
         f.addEventListener('submit',async function(e){e.preventDefault();m.textContent='Approving…';
           try{var r=await fetch('/api/native/device/approve',{method:'POST',credentials:'include',headers:{'Content-Type':'application/json'},body:JSON.stringify({user_code:document.getElementById('c').value})});
             var j=await r.json(); m.textContent=r.ok&&j.ok?'✓ Approved — return to your terminal or app.':'That code is invalid or expired.'; if(r.ok&&j.ok){f.querySelector('button').disabled=true;}}
           catch(_){m.textContent='Something went wrong. Try again.';}});
       </script>`
    : `<p>Sign in first, then reopen this page to approve your device.</p>
       <p><a class="btn" href="${esc(webOrigin)}">Sign in to Cascade</a></p>`;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"/>
    <meta name="viewport" content="width=device-width, initial-scale=1"/><title>Activate a device · Cascade</title>
    <style>
      :root{color-scheme:light dark}
      body{margin:0;min-height:100vh;display:grid;place-items:center;background:#0e0f13;color:#e7e7ea;font:16px/1.5 -apple-system,Segoe UI,Roboto,system-ui,sans-serif}
      .card{width:min(92vw,420px);background:#17181d;border:1px solid #2a2c33;border-radius:16px;padding:28px}
      h1{font-size:1.2rem;margin:0 0 6px} p{color:#a9abb3}
      label{display:block;font-size:.8rem;text-transform:uppercase;letter-spacing:.06em;color:#8b8d95;margin:14px 0 6px}
      input{width:100%;box-sizing:border-box;font:1.1rem ui-monospace,Menlo,monospace;letter-spacing:.12em;text-transform:uppercase;padding:12px 14px;border-radius:10px;border:1px solid #33353d;background:#0e0f13;color:#fff}
      button,.btn{margin-top:16px;display:inline-block;width:100%;box-sizing:border-box;text-align:center;text-decoration:none;padding:12px 14px;border:0;border-radius:10px;background:#c98a2a;color:#151006;font-weight:700;cursor:pointer}
      button:disabled{opacity:.5;cursor:default}
    </style></head>
    <body><main class="card"><h1>Activate a device</h1>
      <p>Enter the code shown in your terminal or desktop app to sign it in.</p>${body}</main></body></html>`;
}

export interface CreateAppOptions {
  /**
   * Overrides the release resolver. Only tests pass this — it keeps the
   * download routes exercisable without reaching GitHub, which would make the
   * suite both slow and dependent on someone else's rate limit.
   */
  downloads?: DownloadResolver;
  /** The public model leaderboard. One is made over DATA_DIR when not given. */
  leaderboard?: LeaderboardService;
  /**
   * The browser relay, when this deployment has it on. Passed in rather than
   * built here because it also owns WebSocket endpoints on the HTTP server,
   * which the app never sees.
   */
  browserRelay?: BrowserRelay;
  /** The workspace relay, when this deployment has it on: its desktop-device listing. */
  workspaceRelay?: WorkspaceRelay;
  /** Runs scheduled tasks and sends notifications; the server's own, so there is one of each. */
  scheduleRunner?: ScheduleRunner;
  notifier?: Notifier;
  /** Tells every page this person has open that their list of chats is another. */
  chatsChanged?: (userId: string) => void;
}

const readIfThere = (file: string): string => { try { return fs.readFileSync(file, 'utf8'); } catch { return ''; } };

/** What a script-src policy calls the scripts written into a page itself. */
export function inlineScriptHashes(html: string): string {
  return [...html.matchAll(/<script(?![^>]*\ssrc\s*=)[^>]*>([\s\S]*?)<\/script[^>]*>/gi)].map((m) => `'sha256-${createHash('sha256').update(m[1]!).digest('base64')}'`).join(' ');
}

export function createApp(env: CloudEnv, store: CloudStore, options: CreateAppOptions = {}) {
  const app = express();
  // The Python sandbox's runner site, when this server hosts one: answered here and only
  // here, before any session, API or page of the app (runner.ts).
  if (runnerHost(env)) app.use(runnerRateLimit(env), runnerMiddleware(env));
  // No other site may frame the app (clickjacking: a page overlays it and steers a click).
  // 'self' rather than 'none' because the app frames its own files (a PDF in the file
  // viewer). The runner above is answered before this and keeps its own frame-ancestors;
  // the Sign in with Cascade consent page tightens this to 'none'.
  app.use((_req, res, next) => {
    res.setHeader('Content-Security-Policy', "frame-ancestors 'self'");
    res.setHeader('X-Frame-Options', 'SAMEORIGIN');
    next();
  });
  // Behind Railway (and most PaaS) the app sits behind exactly one reverse
  // proxy that sets X-Forwarded-For. Without trusting it, express-rate-limit
  // THROWS ERR_ERL_UNEXPECTED_X_FORWARDED_FOR on every request (it refuses to
  // key limits off a spoofable header), which surfaced as 500s in production.
  // Trust exactly one hop — `true` would trust a client-supplied XFF and let
  // anyone forge their rate-limit identity.
  app.set('trust proxy', 1);
  // Image/document uploads carry a base64 payload larger than a normal API
  // body, so they get their own bigger parser on the route; every other
  // endpoint keeps the tight default limit. 16mb covers a 10 MB document once
  // base64 inflation (~33%) is accounted for — the per-file byte cap in the
  // handler is the real guard.
  const uploadJson = express.json({ limit: '16mb' });
  // The Razorpay webhook signature is an HMAC of the RAW request body, so that
  // route needs the unparsed bytes — capture them and skip the JSON parser.
  const webhookRaw = express.raw({ type: '*/*', limit: '1mb' });
  // Memories kept from a build: up to 200 a request, each up to 2,000 characters
  // with its 12 quotes (the page sends no more), about 1.3 MB at most.
  const memoryAcceptJson = express.json({ limit: '2mb' });
  // A transferred chat is bounded by parseHandoffBody at 500,000 characters.
  // Both handoff routes used to run through the 100kb default, so a long
  // transfer 413'd at the middleware and that validation never got to say
  // anything useful.
  //
  // Sized for the WORST-CASE encoding of what the validator accepts, not the
  // typical one. Ordinary chat text escapes to about its own length, but JSON
  // renders a low control character as a six-byte `\u0000` escape, so 500,000 accepted
  // characters can reach ~2.9 MiB on the wire. At 2mb the parser would still
  // have refused a transcript the validator calls valid — a limit the product
  // advertises has to be one the product can actually accept.
  //
  // Deliberately not the 16mb upload parser: POST /api/handoff is
  // UNAUTHENTICATED (rate-limited to 15/min, the code in the URL being the
  // whole secret), so its body ceiling is a memory-exposure surface and stays
  // as tight as the advertised limit allows.
  const handoffJson = express.json({ limit: '4mb' });
  // A SIGNED-IN sender may attach files to a handoff (images as base64, documents as
  // text: parseHandoffBody caps them at MAX_ATTACHMENT_CHARS), so its body may be
  // larger. The anonymous ceiling above is unchanged.
  const handoffFilesJson = express.json({ limit: '24mb' });
  // Routes that accept large bodies (file saves, chat/memory imports, chat
  // handoff) run their own parser; keep them off the tight 100kb default.
  const rawBodyRoutes = new Set([
    '/api/uploads', '/api/billing/webhook', '/api/files', '/api/memories/import',
    '/api/handoff', '/api/conversations/import', '/api/memories/accept',
    ...OPENAI_COMPAT_JSON_ROUTES,
  ]);
  app.use((req, res, next) => {
    // Trailing slash normalised before the lookup. Express routing is
    // non-strict by default, so POST /api/handoff/ reaches the same handler as
    // POST /api/handoff — but `req.path` keeps the slash and missed this exact
    // set, sending that request through the 100kb default parser and 413ing a
    // long transcript on one of two URLs Express otherwise treats as the same.
    const routePath = req.path.length > 1 ? req.path.replace(/\/+$/, '') : req.path;
    if (rawBodyRoutes.has(routePath)) { next(); return; }
    express.json()(req, res, next);
  });

  const secure = env.OAUTH_REDIRECT_BASE_URL.startsWith('https://');

  // Only the configured web origin may read cross-site responses, and only
  // that origin's requests carry the session cookie — cloud/web and
  // cloud/server run on different ports in dev, same origin in prod.
  app.use((req, res, next) => {
    // The handoff courier is reached cross-origin from the KEYLESS desktop app,
    // which carries no session cookie — so those routes advertise an open,
    // NON-credentialed CORS policy (the code in the URL is the only bearer
    // secret). Every other route stays pinned to the configured web origin and
    // allows credentials, so the session cookie only ever travels there.
    if (req.path.startsWith('/api/handoff')) {
      res.header('Access-Control-Allow-Origin', '*');
    } else {
      res.header('Access-Control-Allow-Origin', env.WEB_ORIGIN);
      res.header('Access-Control-Allow-Credentials', 'true');
    }
    res.header('Access-Control-Allow-Headers', 'Content-Type');
    res.header('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
    res.header('Vary', 'Origin');
    if (req.method === 'OPTIONS') { res.sendStatus(204); return; }
    next();
  });

  app.get('/health', (_req, res) => {
    res.json({ ok: true });
  });

  // Public: how each model has done on each kind of task across Cascade's runs on
  // this deployment. Counts from the shared learning pool only, never what a run
  // said or whose it was (see leaderboard.ts).
  const leaderboard = options.leaderboard ?? new LeaderboardService({ dataDir: path.resolve(env.DATA_DIR) });
  app.get('/api/leaderboard', async (_req, res) => {
    try {
      const board = await leaderboard.get();
      res.set('Cache-Control', 'public, max-age=300');
      res.json(board);
    } catch {
      res.status(503).json({ error: 'The leaderboard could not be read just now.' });
    }
  });

  // Public, non-sensitive — lets the SPA decide which login buttons to show
  // without hardcoding provider availability at build time. googleClientId
  // is not a secret (only GOOGLE_CLIENT_SECRET is) — the SPA needs it to run
  // its own client-side Drive appData consent flow (see task #28).
  app.get('/api/config', (_req, res) => {
    res.json({
      githubEnabled: Boolean(env.GITHUB_CLIENT_ID && env.GITHUB_CLIENT_SECRET),
      googleEnabled: Boolean(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET),
      googleClientId: env.GOOGLE_CLIENT_ID ?? null,
      devLoginEnabled: env.CLOUD_DEV_BYPASS,
      // Whether a person can connect their own GitHub Copilot plan here (copilot.ts).
      huggingface: huggingFaceOffered(env),
      copilot: copilotAccounts(env, store).offered,
      // Whether a user's own device can serve their runs a browser here.
      browserRelay: Boolean(options.browserRelay),
      // Whether a user's own desktop can serve their runs a coding workspace here.
      workspaceRelay: Boolean(options.workspaceRelay),
      // Whether a run can work in a sandbox in the user's own browser tab, and which ones.
      // Off with BROWSER_SANDBOX=off; each one alone with PYTHON_SANDBOX / LINUX_SANDBOX=off.
      // Python runs only on its own site (PYTHON_SANDBOX_ORIGIN), never on this origin.
      browserSandbox: sandboxRuntimes(env).python || sandboxRuntimes(env).linux,
      sandboxRuntimes: { python: sandboxRuntimes(env).python, linux: sandboxRuntimes(env).linux },
      pythonSandboxOrigin: sandboxRuntimes(env).pythonOrigin,
      // Whether a user may give their runs their own CDP endpoint here.
      browserEndpoints: env.BROWSER_ENDPOINTS === true,
      // Whether this deployment can actually produce a hosted browser. The
      // capability does not exist until an operator supplies a WORKING
      // endpoint, so the control for it must not either: a Browser toggle on a
      // deployment that cannot serve one is a button that silently does
      // nothing.
      //
      // Asked through the real mapping and the real provider check rather than
      // read off `REMOTE_BROWSER_PROVIDER`. A `cdp` provider with a missing or
      // non-websocket URL passes the env schema and fails at `buildProvider`,
      // so deciding from the provider name alone put back exactly the inert
      // switch this flag exists to prevent.
      //
      // Boolean, never the endpoint or the key — this route is unauthenticated.
      remoteBrowserEnabled: providerIsUsable(remoteBrowserControls(env).remoteBrowser),
      // Served from the SDK rather than hand-copied into the web bundle. The
      // web kept its own array and it went stale the moment a family was added:
      // gpt-5.4 and gpt-5.5 existed in routing and pricing but never appeared in
      // the Azure base-model picker, so those deployments were scored and priced
      // as whatever the stale list guessed instead.
      azureBaseModels: AZURE_BASE_MODELS,
    });
  });

  // Brute-force / abuse protection on unauthenticated entry points — OAuth
  // starts and callbacks and the dev-login shortcut all take unauthenticated
  // requests from the open internet.
  const authLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 20,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    message: { error: 'Too many auth attempts. Try again in 15 minutes.' },
  });
  app.use('/auth', authLimiter);

  // Counted per account: a household or an office shares one address, and a few open tabs reached 60
  // together. By address only for whoever is not signed in.
  const apiLimiter = rateLimit({
    windowMs: 60 * 1000,
    limit: (req) => (sessionOf(req, env.SESSION_SECRET) ? 300 : 60),
    keyGenerator: (req) => { const session = sessionOf(req, env.SESSION_SECRET); return session ? `user:${session.userId}` : `ip:${req.ip}`; },
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    message: { error: 'Too many requests. Slow down.' },
  });
  app.use('/api', apiLimiter);
  // Registered here so it sits behind the limiter and ahead of the SPA fallback.
  options.browserRelay?.routes(app, env.SESSION_SECRET, {
    // A device removed here stops serving a workspace too, not at its next connection.
    onDeviceRemoved: (id) => options.workspaceRelay?.hub.dropDevice(id, 'the device was removed'),
  });
  options.workspaceRelay?.routes(app, env.SESSION_SECRET);

  function finishLogin(res: express.Response, profile: OAuthProfile, provider: OAuthProvider) {
    const user = store.upsertUser({
      provider,
      providerId: profile.providerId,
      email: profile.email,
      name: profile.name,
      avatar: profile.avatar,
    });
    const token = createSessionToken({ userId: user.id }, env.SESSION_SECRET);
    setSessionCookie(res, token, secure);
    return user;
  }

  function beginOAuth(res: express.Response, buildUrl: (state: string) => string) {
    const state = randomBytes(16).toString('hex');
    res.cookie(OAUTH_STATE_COOKIE, state, {
      httpOnly: true,
      secure,
      sameSite: 'lax',
      maxAge: OAUTH_STATE_TTL_MS,
      path: '/',
    });
    res.redirect(buildUrl(state));
  }

  function verifyOAuthState(req: express.Request): { code: string } | null {
    const code = req.query['code'];
    const state = req.query['state'];
    if (typeof code !== 'string' || typeof state !== 'string') return null;
    const cookies = parseCookies(req.headers.cookie);
    const expected = cookies[OAUTH_STATE_COOKIE];
    if (!expected || expected !== state) return null;
    return { code };
  }

  // ── Native (desktop/CLI) auth broker ─────────
  // Desktop/CLI sign in against this server (which holds the provider secrets)
  // — never against Google/GitHub directly — so no OAuth secret ships in a
  // native app. Loopback flow for the desktop, device-code flow for the CLI.
  // See docs/native-auth.md.
  // Backed by the DB so an in-flight sign-in survives a restart/redeploy.
  const nativeStore = new NativeAuthStore(() => Date.now(), store);
  const NATIVE_REFRESH_TTL_MS = 60 * 24 * 60 * 60 * 1000; // 60 days

  function issueNativeTokens(userId: string) {
    const accessToken = createNativeAccessToken(userId, env.SESSION_SECRET);
    const refreshRaw = randomBytes(32).toString('base64url');
    store.addRefreshToken({ userId, tokenHash: hashRefreshToken(refreshRaw), expiresAt: Date.now() + NATIVE_REFRESH_TTL_MS });
    return { access_token: accessToken, refresh_token: refreshRaw, token_type: 'Bearer', expires_in: 3600 };
  }

  // Called from the shared OAuth callbacks: if the flow was a native loopback
  // sign-in (a pending record keyed by the validated state), mint a one-time
  // code and 302 it to the desktop's loopback listener. Returns true when it
  // handled the response, so the web branch is skipped.
  function completeNativeIfPending(
    req: express.Request, res: express.Response, profile: OAuthProfile, provider: OAuthProvider,
  ): boolean {
    const state = typeof req.query['state'] === 'string' ? req.query['state'] : '';
    const native = state ? nativeStore.consumePendingLoopback(state) : null;
    if (!native) return false;
    const user = store.upsertUser({
      provider, providerId: profile.providerId, email: profile.email, name: profile.name, avatar: profile.avatar,
    });
    const code = nativeStore.createLoopbackCode({ userId: user.id, challenge: native.challenge, redirect: native.redirect });
    const url = new URL(native.redirect);
    url.searchParams.set('code', code);
    if (native.appState) url.searchParams.set('state', native.appState);
    res.redirect(url.toString());
    return true;
  }

  // ── GitHub ──────────────────────────────────

  app.get('/auth/github', (_req, res) => {
    if (!env.GITHUB_CLIENT_ID || !env.GITHUB_CLIENT_SECRET) {
      res.status(503).json({ error: 'GitHub OAuth is not configured' });
      return;
    }
    beginOAuth(res, (state) => githubAuthUrl(state, env));
  });

  app.get('/auth/github/callback', async (req, res) => {
    const verified = verifyOAuthState(req);
    res.clearCookie(OAUTH_STATE_COOKIE, { path: '/' });
    if (!verified) { res.status(400).send('Invalid or expired OAuth state'); return; }
    try {
      const profile = await exchangeGithubCode(verified.code, env);
      if (completeNativeIfPending(req, res, profile, 'github')) return;
      finishLogin(res, profile, 'github');
      res.redirect(env.WEB_ORIGIN);
    } catch (err) {
      res.status(502).send(`GitHub login failed: ${(err as Error).message}`);
    }
  });

  // ── Google ──────────────────────────────────

  app.get('/auth/google', (_req, res) => {
    if (!env.GOOGLE_CLIENT_ID || !env.GOOGLE_CLIENT_SECRET) {
      res.status(503).json({ error: 'Google OAuth is not configured' });
      return;
    }
    beginOAuth(res, (state) => googleAuthUrl(state, env));
  });

  app.get('/auth/google/callback', async (req, res) => {
    const verified = verifyOAuthState(req);
    res.clearCookie(OAUTH_STATE_COOKIE, { path: '/' });
    if (!verified) { res.status(400).send('Invalid or expired OAuth state'); return; }
    try {
      const profile = await exchangeGoogleCode(verified.code, env);
      if (completeNativeIfPending(req, res, profile, 'google')) return;
      finishLogin(res, profile, 'google');
      res.redirect(env.WEB_ORIGIN);
    } catch (err) {
      res.status(502).send(`Google login failed: ${(err as Error).message}`);
    }
  });

  // ── Dev bypass ────────────────────────────────
  // Local-only shortcut so the chat flow can be built/tested without real
  // OAuth apps configured. Off unless CLOUD_DEV_BYPASS is explicitly set.
  if (env.CLOUD_DEV_BYPASS) {
    app.post('/auth/dev-login', (req, res) => {
      const name = typeof req.body?.name === 'string' && req.body.name.trim() ? req.body.name.trim() : 'Dev User';
      const user = finishLogin(
        res,
        { providerId: `dev-${name}`, email: `${name.toLowerCase().replace(/\s+/g, '-')}@dev.local`, name, avatar: null },
        'dev',
      );
      res.json({ user });
    });
  }

  app.post('/auth/logout', (_req, res) => {
    clearSessionCookie(res, secure);
    res.json({ ok: true });
  });

  // ── Native auth routes ───────────────────────

  // Loopback flow — start. The desktop opens this in the system browser with a
  // loopback redirect + PKCE challenge; we run the normal web OAuth, then the
  // shared callback 302s a one-time code back to the loopback listener.
  app.get('/auth/native/:provider', (req, res) => {
    const provider = req.params['provider'];
    const redirect = String(req.query['redirect_uri'] ?? '');
    const challenge = String(req.query['code_challenge'] ?? '');
    const appState = typeof req.query['state'] === 'string' ? req.query['state'] : '';
    // Validate the request shape before checking server config, so a malformed
    // native request is a clear 400 regardless of which providers are set up.
    if (provider !== 'github' && provider !== 'google') { res.status(400).json({ error: 'Unknown provider' }); return; }
    if (!isLoopbackRedirect(redirect)) { res.status(400).json({ error: 'redirect_uri must be a http loopback address (127.0.0.1 / localhost)' }); return; }
    if (!challenge) { res.status(400).json({ error: 'code_challenge (PKCE) is required' }); return; }
    if (provider === 'github' && (!env.GITHUB_CLIENT_ID || !env.GITHUB_CLIENT_SECRET)) { res.status(503).json({ error: 'GitHub OAuth is not configured' }); return; }
    if (provider === 'google' && (!env.GOOGLE_CLIENT_ID || !env.GOOGLE_CLIENT_SECRET)) { res.status(503).json({ error: 'Google OAuth is not configured' }); return; }

    const oauthState = randomBytes(16).toString('hex');
    nativeStore.createPendingLoopback(oauthState, { challenge, redirect, appState });
    res.cookie(OAUTH_STATE_COOKIE, oauthState, { httpOnly: true, secure, sameSite: 'lax', maxAge: OAUTH_STATE_TTL_MS, path: '/' });
    res.redirect(provider === 'github' ? githubAuthUrl(oauthState, env) : googleAuthUrl(oauthState, env));
  });

  // Loopback flow — redeem. The desktop posts the one-time code + PKCE verifier.
  app.post('/api/native/token', (req: AuthedRequest, res) => {
    const code = typeof req.body?.code === 'string' ? req.body.code : '';
    const verifier = typeof req.body?.code_verifier === 'string' ? req.body.code_verifier : '';
    const result = nativeStore.consumeLoopbackCode(code, verifier);
    if (!result) { res.status(400).json({ error: 'invalid_grant' }); return; }
    res.json(issueNativeTokens(result.userId));
  });

  // Device flow — start (CLI).
  app.post('/api/native/device', (_req, res) => {
    const d = nativeStore.createDevice();
    res.json({
      device_code: d.deviceCode,
      user_code: d.userCode,
      verification_uri: `${env.OAUTH_REDIRECT_BASE_URL}/activate`,
      expires_in: d.expiresIn,
      interval: d.interval,
    });
  });

  // Device flow — poll (CLI). Standard device-grant responses.
  app.post('/api/native/device/token', (req, res) => {
    const deviceCode = typeof req.body?.device_code === 'string' ? req.body.device_code : '';
    const poll = nativeStore.pollDevice(deviceCode);
    if (poll.status === 'approved') { res.json(issueNativeTokens(poll.userId)); return; }
    if (poll.status === 'slow_down') { res.status(429).json({ error: 'slow_down' }); return; }
    if (poll.status === 'pending') { res.status(428).json({ error: 'authorization_pending' }); return; }
    res.status(400).json({ error: 'expired_token' });
  });

  // Device flow — approve. Called by the /activate page; must be web-signed-in
  // so the approval binds to a real user.
  app.post('/api/native/device/approve', sessionMiddleware(env.SESSION_SECRET), (req: AuthedRequest, res) => {
    const userCode = typeof req.body?.user_code === 'string' ? req.body.user_code : '';
    if (!userCode) { res.status(400).json({ error: 'user_code required' }); return; }
    const ok = nativeStore.approveDevice(userCode, req.session!.userId);
    res.status(ok ? 200 : 400).json({ ok });
  });

  // The page a user opens to approve a device. Self-contained; no external
  // resources. Requires a web session to actually approve.
  app.get('/activate', sessionMiddleware(env.SESSION_SECRET, false), (req: AuthedRequest, res) => {
    const prefill = typeof req.query['code'] === 'string' ? req.query['code'].replace(/[^A-Za-z0-9-]/g, '').slice(0, 12) : '';
    res.type('html').send(renderActivatePage(!!req.session, env.WEB_ORIGIN, prefill));
  });

  // Rotate a refresh token → fresh access (+ refresh). Old token is single-use.
  app.post('/api/native/refresh', (req, res) => {
    const token = typeof req.body?.refresh_token === 'string' ? req.body.refresh_token : '';
    const result = token ? store.consumeRefreshToken(hashRefreshToken(token)) : null;
    if (!result) { res.status(401).json({ error: 'invalid_grant' }); return; }
    res.json(issueNativeTokens(result.userId));
  });

  // Revoke the presented refresh token (native sign-out).
  app.post('/api/native/logout', (req, res) => {
    const token = typeof req.body?.refresh_token === 'string' ? req.body.refresh_token : '';
    if (token) store.revokeRefreshToken(hashRefreshToken(token));
    res.json({ ok: true });
  });

  app.get('/api/me', sessionMiddleware(env.SESSION_SECRET, false), (req: AuthedRequest, res) => {
    if (!req.session) { res.json({ user: null }); return; }
    const user = store.getUserById(req.session.userId);
    res.json({ user });
  });

  app.get('/api/conversations', sessionMiddleware(env.SESSION_SECRET), (req: AuthedRequest, res) => {
    // `?q=` searches every chat by title, a page at a time (`&before=` the last
    // result's `updatedAt:id` for the next); without it, the most recent page.
    const q = typeof req.query['q'] === 'string' ? req.query['q'].trim().slice(0, MAX_TITLE_LEN) : '';
    // The projects come along: the sidebar shows both, and asks again after every run.
    if (!q) {
      const userId = req.session!.userId;
      const newest = store.listConversations(userId);
      // Chats in projects are listed there: however many are newer, the others still fill the
      // sidebar. And what nobody has looked at yet is in the list, however old.
      const more = [...store.listConversations(userId, undefined, null), ...store.listUnseen(userId)];
      const all = new Map([...newest, ...more].map((c) => [c.id, c]));
      // The ones added are all older than the newest page, so the order of that holds.
      const others = [...all.values()].slice(newest.length).sort((a, b) => b.updatedAt - a.updatedAt);
      res.json({ conversations: [...newest, ...others], projects: store.projects.list(userId) });
      return;
    }
    const before = parseSearchCursor(req.query['before']);
    if (before === null) { res.status(400).json({ error: 'Invalid cursor' }); return; }
    // One past the page says whether there is another.
    const rows = store.searchConversations(req.session!.userId, q, SEARCH_PAGE + 1, before);
    res.json({ conversations: rows.slice(0, SEARCH_PAGE), hasMore: rows.length > SEARCH_PAGE });
  });

  // Create an empty conversation — native surfaces (desktop/CLI) open a cloud-
  // backed session here, then persist locally-executed turns via /turns below.
  app.post('/api/conversations', sessionMiddleware(env.SESSION_SECRET), (req: AuthedRequest, res) => {
    const raw = typeof req.body?.title === 'string' ? req.body.title.trim() : '';
    const title = raw ? raw.slice(0, MAX_TITLE_LEN) : null;
    const conversation = store.createConversation(req.session!.userId, title);
    res.json({ conversation: { id: conversation.id, title: conversation.title, skillId: conversation.skillId } });
  });

  // Persist a locally-executed turn into the conversation tree. The run itself
  // ran on the client (its own keys + tools); we only store the resulting user +
  // assistant messages, honouring the branch params (edit / regenerate). Returns
  // the new active path so the client re-renders with authoritative sibling data.
  app.post('/api/conversations/:id/turns', sessionMiddleware(env.SESSION_SECRET), (req: AuthedRequest, res) => {
    const id = req.params['id'];
    const body = req.body as {
      userContent?: unknown;
      assistant?: { content?: unknown; model?: unknown; tier?: unknown; why?: unknown; costUsd?: unknown };
      editOfMessageId?: unknown;
      regenerateFromUserMessageId?: unknown;
      runId?: unknown;
      outcome?: unknown;
      endedAt?: unknown;
    };
    if (typeof id !== 'string' || typeof body?.userContent !== 'string' || typeof body?.assistant?.content !== 'string') {
      res.status(400).json({ error: 'userContent and assistant.content are required' }); return;
    }
    // The device's id for the run: the same turn sent again is added once.
    if (body.runId !== undefined && !(typeof body.runId === 'string' && DEVICE_RUN_ID.test(body.runId))) {
      res.status(400).json({ error: 'runId must be 8-64 letters, digits or dashes' }); return;
    }
    // A run the user stopped, with its partial reply: counted as stopped.
    if (body.outcome !== undefined && body.outcome !== 'answered' && body.outcome !== 'stopped') {
      res.status(400).json({ error: 'outcome must be answered or stopped' }); return;
    }
    const endedAt = deviceEndedAt(body.endedAt, Date.now());
    if (endedAt === undefined) { res.status(400).json({ error: 'endedAt must be a time in milliseconds' }); return; }
    const str = (v: unknown) => (typeof v === 'string' && v ? v : null);
    const path = store.appendTurn(id, req.session!.userId, {
      userContent: body.userContent.slice(0, MAX_MESSAGE_LEN),
      assistant: {
        content: body.assistant.content.slice(0, MAX_MESSAGE_LEN),
        model: str(body.assistant.model),
        tier: str(body.assistant.tier),
        why: str(body.assistant.why),
        costUsd: typeof body.assistant.costUsd === 'number' ? body.assistant.costUsd : null,
      },
      editOfMessageId: str(body.editOfMessageId),
      regenerateFromUserMessageId: str(body.regenerateFromUserMessageId),
      runId: str(body.runId),
      ...(body.outcome === 'stopped' ? { outcome: 'stopped' as const } : {}),
      endedAt,
    });
    if (!path) { res.status(404).json({ error: 'Not found' }); return; }
    res.json({ messages: serializeActivePath(id) });
  });

  // A run on the user's own device with no turn to sync: it failed, was
  // stopped, or answered with no text or from somewhere that is not copied as
  // a chat (a scheduled task), after its calls were billed. A hosted run with
  // no reply is added to the ledger the same way (runs.ts); the CLI and the
  // desktop app otherwise report a run only through /turns.
  app.post('/api/usage/runs', sessionMiddleware(env.SESSION_SECRET), (req: AuthedRequest, res) => {
    const body = req.body as { conversationId?: unknown; outcome?: unknown; costUsd?: unknown; why?: unknown; runId?: unknown; endedAt?: unknown };
    const outcome = body?.outcome === 'answered' || body?.outcome === 'failed' || body?.outcome === 'stopped' ? body.outcome : null;
    const costUsd = typeof body?.costUsd === 'number' && Number.isFinite(body.costUsd) && body.costUsd >= 0 ? body.costUsd : null;
    const why = typeof body?.why === 'string' && body.why.length <= MAX_RUN_WHY_LEN ? body.why : null;
    // The device's own id for the run: sending it again (a retry, or the same
    // run with no chat after its chat was gone) records it once, not twice.
    const runId = body?.runId === undefined ? randomUUID()
      : typeof body.runId === 'string' && DEVICE_RUN_ID.test(body.runId) ? body.runId : null;
    if (!outcome || costUsd === null || why === null || runId === null) {
      res.status(400).json({ error: 'outcome (answered|failed|stopped), costUsd and why are required' }); return;
    }
    // When the run finished: it can arrive long after, and counts on that day.
    const endedAt = deviceEndedAt(body?.endedAt, Date.now());
    if (endedAt === undefined) { res.status(400).json({ error: 'endedAt must be a time in milliseconds' }); return; }
    const userId = req.session!.userId;
    let conversationId: string | null = null;
    if (body.conversationId != null) {
      if (typeof body.conversationId !== 'string' || !store.getConversation(body.conversationId, userId)) {
        res.status(404).json({ error: 'Not found' }); return;
      }
      conversationId = body.conversationId;
    }
    const entry = spendEntryFromRun({ id: deviceRunSpendId(userId, runId), userId, conversationId, at: endedAt, costUsd, why, outcome });
    // Nothing billed, nothing to keep.
    if (entry.costUsd === 0 && entry.tokens === 0 && entry.lines.length === 0) { res.json({ recorded: false }); return; }
    store.recordSpend(entry);
    res.json({ recorded: true });
  });

  // Rename a conversation — used by the opt-in in-browser titler and manual edits.
  app.patch('/api/conversations/:id/title', sessionMiddleware(env.SESSION_SECRET), (req: AuthedRequest, res) => {
    const id = req.params['id'];
    if (typeof id !== 'string') { res.status(400).json({ error: 'Invalid conversation id' }); return; }
    const raw = typeof req.body?.title === 'string' ? req.body.title.trim() : '';
    if (!raw) { res.status(400).json({ error: 'Title is required' }); return; }
    const title = raw.slice(0, MAX_TITLE_LEN);
    if (!store.renameConversation(id, req.session!.userId, title)) {
      res.status(404).json({ error: 'Not found' });
      return;
    }
    res.json({ ok: true, title });
  });

  // Serialise the currently-selected path through the conversation tree, adding
  // per-message sibling ids so the client can render the < n/m > branch navigator
  // and jump between alternative edits/regenerations.
  const serializeActivePath = (conversationId: string) =>
    store.getActivePath(conversationId).map((m) => ({
      ...m,
      siblingIds: store.getSiblingIds(m.id),
      attachments: store.getAttachmentsForMessage(m.id).map((a) => ({
        id: a.id, mime: a.mime, kind: a.kind, filename: a.filename, charCount: a.charCount,
      })),
    }));

  // Looked at, each chat as far as the message named. Only what changes something is told on, or two pages
  // that tell each other would never stop.
  app.post('/api/conversations/seen', sessionMiddleware(env.SESSION_SECRET), (req: AuthedRequest, res) => {
    const parsed = z.object({ chats: z.array(z.object({ id: z.string().min(1).max(100), leaf: z.string().max(100).nullable() })).max(200) }).safeParse(req.body);
    if (!parsed.success) { res.status(400).json({ error: 'Invalid list of chats' }); return; }
    if (store.setSeen(req.session!.userId, parsed.data.chats)) options.chatsChanged?.(req.session!.userId);
    res.json({ ok: true });
  });

  app.get('/api/conversations/:id/messages', sessionMiddleware(env.SESSION_SECRET), (req: AuthedRequest, res) => {
    const id = req.params['id'];
    if (typeof id !== 'string') { res.status(400).json({ error: 'Invalid conversation id' }); return; }
    const conversation = store.getConversation(id, req.session!.userId);
    if (!conversation) { res.status(404).json({ error: 'Not found' }); return; }
    // The website reads a chat also while nobody looks at it (its run ended), and says itself when somebody does.
    if (req.query['seen'] !== '0' && store.setSeen(req.session!.userId, [{ id: conversation.id, leaf: conversation.activeLeafId }])) options.chatsChanged?.(req.session!.userId);
    res.json({
      conversation: { id: conversation.id, title: conversation.title, skillId: conversation.skillId, projectId: conversation.projectId },
      messages: serializeActivePath(conversation.id),
    });
  });

  // Branching: switch the active path to a chosen sibling (the < n/m > arrows).
  app.post('/api/conversations/:id/select-branch', sessionMiddleware(env.SESSION_SECRET), (req: AuthedRequest, res) => {
    const id = req.params['id'];
    const messageId = (req.body as { messageId?: unknown })?.messageId;
    if (typeof id !== 'string' || typeof messageId !== 'string') {
      res.status(400).json({ error: 'Invalid conversation or message id' }); return;
    }
    const path = store.selectBranch(id, req.session!.userId, messageId);
    if (!path) { res.status(404).json({ error: 'Not found' }); return; }
    res.json({ messages: serializeActivePath(id) });
  });

  // Branching: delete a message and its entire subtree; returns the new path.
  app.delete('/api/conversations/:id/messages/:messageId', sessionMiddleware(env.SESSION_SECRET), (req: AuthedRequest, res) => {
    const id = req.params['id'];
    const messageId = req.params['messageId'];
    if (typeof id !== 'string' || typeof messageId !== 'string') {
      res.status(400).json({ error: 'Invalid conversation or message id' }); return;
    }
    const path = store.deleteMessageSubtree(id, req.session!.userId, messageId);
    if (!path) { res.status(404).json({ error: 'Not found' }); return; }
    res.json({ messages: serializeActivePath(id) });
  });

  // ── Run explorer: tier mix for today ──
  app.get('/api/tier-mix', sessionMiddleware(env.SESSION_SECRET), (req: AuthedRequest, res) => {
    const start = new Date();
    start.setUTCHours(0, 0, 0, 0);
    res.json({ mix: store.tierMixSince(req.session!.userId, start.getTime()) });
  });

  // ── Skills — built-in catalog (public) merged with the user's custom
  // presets. Session is optional so a logged-out mount still gets the built-ins;
  // a logged-in user additionally gets their own editable skills + usage counts.
  app.get('/api/skills', sessionMiddleware(env.SESSION_SECRET, false), (req: AuthedRequest, res) => {
    const builtins = skillCatalog().map((s) => ({ ...s, custom: false, usageCount: 0 }));
    const userId = req.session?.userId;
    const custom = userId
      ? store.listUserSkills(userId).map((s) => ({
          id: s.id,
          name: s.name,
          description: s.description,
          custom: true,
          usageCount: s.usageCount,
          // Safe to return: the requester owns these skills. Built-in prompt
          // text stays server-side (it's the product's IP, not the user's).
          systemPrompt: s.systemPrompt,
        }))
      : [];
    res.json({ skills: [...builtins, ...custom] });
  });

  app.post('/api/skills', sessionMiddleware(env.SESSION_SECRET), (req: AuthedRequest, res) => {
    const parsed = parseSkillBody(req.body);
    if ('error' in parsed) { res.status(400).json({ error: parsed.error }); return; }
    const userId = req.session!.userId;
    if (store.listUserSkills(userId).length >= MAX_SKILLS_PER_USER) {
      res.status(400).json({ error: `You can have at most ${MAX_SKILLS_PER_USER} custom skills` });
      return;
    }
    res.json({ skill: customSkillView(store.createUserSkill(userId, parsed)) });
  });

  app.put('/api/skills/:id', sessionMiddleware(env.SESSION_SECRET), (req: AuthedRequest, res) => {
    const id = req.params['id'];
    if (typeof id !== 'string') { res.status(400).json({ error: 'Invalid skill id' }); return; }
    const parsed = parseSkillBody(req.body);
    if ('error' in parsed) { res.status(400).json({ error: parsed.error }); return; }
    const skill = store.updateUserSkill(id, req.session!.userId, parsed);
    if (!skill) { res.status(404).json({ error: 'Not found' }); return; }
    res.json({ skill: customSkillView(skill) });
  });

  app.delete('/api/skills/:id', sessionMiddleware(env.SESSION_SECRET), (req: AuthedRequest, res) => {
    const id = req.params['id'];
    if (typeof id !== 'string') { res.status(400).json({ error: 'Invalid skill id' }); return; }
    res.json({ ok: store.deleteUserSkill(id, req.session!.userId) });
  });

  // ── Memory (per-user persistent facts) ──
  // Anything that isn't literally 'volatile' is permanent. Defaulting the
  // unknown case to permanent is the safe direction: a fact wrongly kept is a
  // stale line in a prompt, a fact wrongly dropped is silent data loss.
  const parseDurability = (v: unknown): 'permanent' | 'volatile' =>
    v === 'volatile' ? 'volatile' : 'permanent';

  app.get('/api/memories', sessionMiddleware(env.SESSION_SECRET), (req: AuthedRequest, res) => {
    res.json({ memories: store.listMemories(req.session!.userId) });
  });

  app.post('/api/memories', sessionMiddleware(env.SESSION_SECRET), (req: AuthedRequest, res) => {
    const content = typeof req.body?.content === 'string' ? req.body.content.trim() : '';
    if (!content) { res.status(400).json({ error: 'Memory content is required' }); return; }
    if (content.length > MAX_MEMORY_LEN) { res.status(400).json({ error: `Memory must be ≤ ${MAX_MEMORY_LEN} characters` }); return; }
    res.json({ memory: store.addMemory(req.session!.userId, content, parseCategory(req.body?.category), parseDurability(req.body?.durability)) });
  });

  app.put('/api/memories/:id', sessionMiddleware(env.SESSION_SECRET), (req: AuthedRequest, res) => {
    const id = req.params['id'];
    const content = typeof req.body?.content === 'string' ? req.body.content.trim() : '';
    if (typeof id !== 'string') { res.status(400).json({ error: 'Invalid memory id' }); return; }
    if (!content) { res.status(400).json({ error: 'Memory content is required' }); return; }
    if (content.length > MAX_MEMORY_LEN) { res.status(400).json({ error: `Memory must be ≤ ${MAX_MEMORY_LEN} characters` }); return; }
    const memory = store.updateMemory(id, req.session!.userId, content, parseCategory(req.body?.category), parseDurability(req.body?.durability));
    if (!memory) { res.status(404).json({ error: 'Not found' }); return; }
    res.json({ memory });
  });

  // Building memories from chats: the picker's list (titles and counts, never
  // what was said), and saving what the person kept from a build. The build
  // itself runs over the socket (memories:build), with the person's providers.
  app.get('/api/memories/build/chats', sessionMiddleware(env.SESSION_SECRET), (req: AuthedRequest, res) => {
    res.json({ chats: buildChatRows(store, req.session!.userId) });
  });

  app.post('/api/memories/accept', sessionMiddleware(env.SESSION_SECRET), memoryAcceptJson, (req: AuthedRequest, res) => {
    try {
      res.json(acceptMemories(store, req.session!.userId, req.body));
    } catch (err) {
      res.status(400).json({ error: err instanceof ZodError ? formatZodError(err) : 'Invalid request' });
    }
  });

  app.delete('/api/memories/:id', sessionMiddleware(env.SESSION_SECRET), (req: AuthedRequest, res) => {
    const id = req.params['id'];
    if (typeof id !== 'string') { res.status(400).json({ error: 'Invalid memory id' }); return; }
    res.json({ ok: store.deleteMemory(id, req.session!.userId) });
  });

  // ── Message feedback (thumbs up / down) ──────

  app.get('/api/conversations/:id/feedback', sessionMiddleware(env.SESSION_SECRET), (req: AuthedRequest, res) => {
    const id = req.params['id'];
    if (typeof id !== 'string') { res.status(400).json({ error: 'Invalid conversation id' }); return; }
    res.json({ feedback: store.listConversationFeedback(req.session!.userId, id) });
  });

  app.put('/api/messages/:id/feedback', sessionMiddleware(env.SESSION_SECRET), (req: AuthedRequest, res) => {
    const id = req.params['id'];
    const verdict = req.body?.verdict;
    if (typeof id !== 'string') { res.status(400).json({ error: 'Invalid message id' }); return; }
    if (verdict !== 'good' && verdict !== 'bad') { res.status(400).json({ error: "verdict must be 'good' or 'bad'" }); return; }
    // 404 covers both "no such message" and "not yours" — the store scopes the
    // lookup through conversations.user_id, and the two must stay
    // indistinguishable so this can't be used to probe for message ids.
    if (!store.setMessageFeedback(req.session!.userId, id, verdict)) {
      res.status(404).json({ error: 'Not found' });
      return;
    }
    res.json({ ok: true, verdict });
  });

  app.delete('/api/messages/:id/feedback', sessionMiddleware(env.SESSION_SECRET), (req: AuthedRequest, res) => {
    const id = req.params['id'];
    if (typeof id !== 'string') { res.status(400).json({ error: 'Invalid message id' }); return; }
    res.json({ ok: store.clearMessageFeedback(req.session!.userId, id) });
  });

  // ── Key sync (E2E-encrypted settings relay) ──
  // The server stores one opaque ciphertext envelope per user and hands it back
  // verbatim; it has no passphrase and cannot decrypt it. See docs/key-sync.md.
  const MAX_SECRETS_BLOB_BYTES = 512 * 1024;

  app.get('/api/keysync', sessionMiddleware(env.SESSION_SECRET), (req: AuthedRequest, res) => {
    const rec = store.getUserSecrets(req.session!.userId);
    if (!rec) { res.json({ blob: null }); return; }
    res.json({ blob: JSON.parse(rec.blob), version: rec.version, updatedAt: rec.updatedAt });
  });

  app.put('/api/keysync', sessionMiddleware(env.SESSION_SECRET), (req: AuthedRequest, res) => {
    const blob = req.body?.blob;
    // Shape-check only — the contents are ciphertext we must not (and can't) read.
    if (!blob || typeof blob.ciphertext !== 'string' || typeof blob.salt !== 'string' || typeof blob.iv !== 'string') {
      res.status(400).json({ error: 'Invalid encrypted blob' });
      return;
    }
    const serialized = JSON.stringify({ ciphertext: blob.ciphertext, salt: blob.salt, iv: blob.iv });
    if (Buffer.byteLength(serialized, 'utf-8') > MAX_SECRETS_BLOB_BYTES) {
      res.status(413).json({ error: 'Encrypted settings are too large to sync' });
      return;
    }
    const saved = store.putUserSecrets(req.session!.userId, serialized);
    res.json({ ok: true, ...saved });
  });

  app.delete('/api/keysync', sessionMiddleware(env.SESSION_SECRET), (req: AuthedRequest, res) => {
    res.json({ ok: store.deleteUserSecrets(req.session!.userId) });
  });

  // ── Remote MCP servers & connectors ──
  // The catalog is static presets; the servers are per-user, with auth headers
  // stored server-side and never returned. Adding validates the URL (https +
  // no private/loopback hosts) so the hosted server can't be used for SSRF.
  const workConnections = registerWorkConnections(app, env, store);
  app.get('/api/mcp/connectors', sessionMiddleware(env.SESSION_SECRET, false), (_req: AuthedRequest, res) => {
    // Flag connectors whose broker OAuth app is configured, so the UI can offer a
    // one-click "Connect" (our own app) for providers that can't self-register.
    const brokered = new Set(brokeredConnectorIds(env));
    res.json({ connectors: connectorCatalog().map((c) => ({
      ...c, broker: brokered.has(c.id), ...workConnections.availability(c.id),
    })), modelChecks: workConnections.models });
  });

  app.get('/api/mcp/servers', sessionMiddleware(env.SESSION_SECRET), (req: AuthedRequest, res) => {
    res.json({ servers: store.listMcpServers(req.session!.userId) });
  });

  app.post('/api/mcp/servers', sessionMiddleware(env.SESSION_SECRET), (req: AuthedRequest, res) => {
    const userId = req.session!.userId;
    const body = req.body ?? {};
    const connectorId = typeof body.connectorId === 'string' ? body.connectorId : undefined;
    const connector = connectorId ? getConnector(connectorId) : undefined;
    if (connectorId && !connector) { res.status(400).json({ error: 'Unknown connector' }); return; }

    const name = (typeof body.name === 'string' && body.name.trim() ? body.name.trim() : connector?.name || '').slice(0, 80);
    const rawUrl = typeof body.url === 'string' && body.url.trim() ? body.url.trim() : connector?.url ?? '';
    if (connector?.readOnly) { res.status(400).json({ error: 'Use browser sign-in for a read-only connection.' }); return; }
    const token = typeof body.token === 'string' ? body.token.trim() : '';
    if (!name) { res.status(400).json({ error: 'A name is required.' }); return; }

    const valid = validateRemoteMcpUrl(rawUrl);
    if (!valid.ok) { res.status(400).json({ error: valid.reason }); return; }

    // Build the auth header. A connector preset defines the header name/prefix;
    // a custom server accepts an explicit { authHeader } or defaults to Bearer.
    let headers: Record<string, string> | undefined;
    if (token) {
      const headerName = connector?.authHeader || (typeof body.authHeader === 'string' && body.authHeader.trim()) || 'Authorization';
      const prefix = connector ? connector.authPrefix : 'Bearer ';
      headers = { [headerName]: `${prefix}${token}` };
    }
    const server = store.addMcpServer({ userId, name, url: valid.url, headers, connectorId: connectorId ?? null });
    res.json({ server });
  });

  app.patch('/api/mcp/servers/:id', sessionMiddleware(env.SESSION_SECRET), (req: AuthedRequest, res) => {
    const id = req.params['id'];
    if (typeof id !== 'string') { res.status(400).json({ error: 'Invalid server id' }); return; }
    const userId = req.session!.userId;

    // Per-tool selection is a single-tool DELTA, not a whole-list replacement.
    // Two tabs open on the same connector each hold a snapshot of the list;
    // sending the full list would make the later write silently erase the
    // other tab's change (disable A, then disable B, and only B survives). A
    // delta read-modify-written against the row as it is right now composes.
    const tool = typeof req.body?.tool === 'string' ? req.body.tool.trim() : '';
    const hasTool = tool.length > 0 && tool.length <= 200 && typeof req.body?.toolEnabled === 'boolean';
    const hasEnabled = typeof req.body?.enabled === 'boolean';
    if (!hasTool && !hasEnabled) {
      res.status(400).json({ error: 'enabled (boolean), or tool (string) + toolEnabled (boolean), is required' });
      return;
    }

    let ok = true;
    if (hasTool) ok = store.setMcpToolEnabled(id, userId, tool, req.body.toolEnabled) && ok;
    if (hasEnabled) ok = store.setMcpServerEnabled(id, userId, req.body.enabled) && ok;

    if (!ok) { res.status(404).json({ error: 'Not found' }); return; }
    res.json({ ok: true });
  });

  // What a connected server actually offers. Settings cannot present a per-tool
  // choice over a list it has never seen, which is exactly the reported gap:
  // with GitHub connected there was no way to fine-tune which tools were
  // reachable. Live connect-list-disconnect rather than a cache, because the
  // list changes when a connector is re-authorised or the vendor ships new
  // endpoints — a stale list would hide tools the user does have.
  app.get('/api/mcp/servers/:id/tools', sessionMiddleware(env.SESSION_SECRET), async (req: AuthedRequest, res) => {
    const id = req.params['id'];
    if (typeof id !== 'string') { res.status(400).json({ error: 'Invalid server id' }); return; }
    const userId = req.session!.userId;
    const server = store.listMcpServers(userId).find((s) => s.id === id);
    if (!server) { res.status(404).json({ error: 'Not found' }); return; }

    try {
      // Reuse the run-wiring resolver so an OAuth server's token is refreshed
      // and injected the same way it would be for a real run — otherwise
      // discovery would 401 on exactly the connectors this feature is for.
      const wired = await resolveRunMcpServers(store, userId, env.SESSION_SECRET, env);
      // By id, never by display name. Two connections can legitimately share a
      // name — the same connector added twice for two accounts — and matching
      // on the name would discover the FIRST one's tools using the FIRST one's
      // credentials, then present them under the second.
      const match = wired.find((s) => s.id === server.id);
      if (!match) {
        res.json({ tools: [], disabledTools: server.disabledTools, error: 'This server is turned off.' });
        return;
      }
      const [result] = await discoverMcpTools([match]);
      res.json({
        tools: result?.tools ?? [],
        disabledTools: server.disabledTools,
        ...(result?.error ? { error: result.error } : {}),
      });
    } catch (err) {
      res.status(502).json({ error: err instanceof Error ? err.message : 'Could not reach the server.' });
    }
  });

  app.delete('/api/mcp/servers/:id', sessionMiddleware(env.SESSION_SECRET), (req: AuthedRequest, res) => {
    const id = req.params['id'];
    if (typeof id !== 'string') { res.status(400).json({ error: 'Invalid server id' }); return; }
    res.json({ ok: store.deleteMcpServer(id, req.session!.userId) });
  });

  // ── MCP OAuth connect ──
  // "Connect" runs an OAuth flow (login + authorize) instead of pasting a token.
  // The MCP SDK drives discovery/DCR/PKCE/refresh; tokens are stored encrypted.
  const mcpOAuthFlows = new McpOAuthFlows();
  const mcpCallbackUrl = `${env.OAUTH_REDIRECT_BASE_URL.replace(/\/$/, '')}/api/mcp/oauth/callback`;

  app.post('/api/mcp/oauth/start', sessionMiddleware(env.SESSION_SECRET), async (req: AuthedRequest, res) => {
    const userId = req.session!.userId;
    const body = req.body ?? {};
    const connectorId = typeof body.connectorId === 'string' ? body.connectorId : null;
    const connector = connectorId ? getConnector(connectorId) : undefined;
    if (connectorId && !connector) { res.status(400).json({ error: 'Unknown connector' }); return; }
    const name = (typeof body.name === 'string' && body.name.trim() ? body.name.trim() : connector?.name || '').slice(0, 80);
    const rawUrl = typeof body.url === 'string' && body.url.trim() ? body.url.trim() : connector?.url ?? '';
    const reconnectId = typeof body.reconnectId === 'string' ? body.reconnectId : undefined;
    if (reconnectId && (!connector || (!connector.readOnly && connector.id !== 'atlassian') ||
      !store.listMcpServers(userId).some(s => s.id === reconnectId && s.connectorId === connector.id))) {
      res.status(400).json({ error: 'Unknown connection.' }); return;
    }
    if ((connector?.readOnly || reconnectId) && rawUrl !== connector?.url) { res.status(400).json({ error: 'This app uses a fixed address.' }); return; }
    if (!name) { res.status(400).json({ error: 'A name is required.' }); return; }
    const valid = validateRemoteMcpUrl(rawUrl);
    if (!valid.ok) { res.status(400).json({ error: valid.reason }); return; }
    try {
      const service = workApp(connectorId);
      if (service) { workConnections.start(req, res, service, name, reconnectId); return; }
      const started = await mcpOAuthFlows.start({ reconnectId, serverUrl: valid.url, name, connectorId, userId, redirectUrl: mcpCallbackUrl });
      // null → the server doesn't advertise OAuth; the client falls back to a pasted token.
      if (!started) { res.json({ oauth: false }); return; }
      res.json({ oauth: true, authorizeUrl: started.authorizeUrl });
    } catch (err) {
      res.status(502).json({ error: err instanceof Error ? err.message : 'Could not start authorization.' });
    }
  });

  // Top-level browser redirect back from the authorization server. Bound to the
  // user via the pending flow (captured under the session at /start); `state` is
  // the CSRF + lookup key. Directory connections must still have the same user.
  app.get('/api/mcp/oauth/callback', sessionMiddleware(env.SESSION_SECRET, false), async (req: AuthedRequest, res) => {
    res.set({ 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' });
    const code = typeof req.query['code'] === 'string' ? req.query['code'] : '';
    const state = typeof req.query['state'] === 'string' ? req.query['state'] : '';
    const backTo = `${env.WEB_ORIGIN.replace(/\/$/, '')}/`;
    if (!code || !state || req.query['error']) { mcpOAuthFlows.cancel(state); res.redirect(`${backTo}?mcp=error`); return; }
    try {
      const done = await mcpOAuthFlows.finish({ state, code, userId: req.session?.userId });
      const oauthJson = encodeOAuthBlob(done.stored, env.SESSION_SECRET);
      if (done.reconnectId) {
        if (!done.connectorId || !store.reconnectMcpServer(done.reconnectId, done.userId, done.connectorId, done.serverUrl, oauthJson)) {
          res.redirect(`${backTo}?mcp=error`); return;
        }
      } else {
        store.addMcpServer({ userId: done.userId, name: done.name, url: done.serverUrl, connectorId: done.connectorId, oauthJson });
      }
      res.redirect(`${backTo}?mcp=connected`);
    } catch {
      res.redirect(`${backTo}?mcp=error`);
    }
  });

  // ── "Connect" broker (our own OAuth apps) ──
  // For providers without Dynamic Client Registration (GitHub), run the
  // authorization-code flow with OUR registered OAuth app — client_id/secret held
  // server-side. Env-gated: a connector with no app configured returns 400 here
  // and the UI falls back to token paste. See docs/connectors-broker.md.
  const brokerFlows = new BrokerFlows();

  app.post('/api/connect/:provider/start', sessionMiddleware(env.SESSION_SECRET), (req: AuthedRequest, res) => {
    const providerId = String(req.params['provider'] ?? '');
    const provider = getBrokerProvider(providerId);
    if (!provider) { res.status(404).json({ error: 'Unknown connector' }); return; }
    if (!brokerConfigured(env, providerId)) {
      res.status(400).json({ error: 'This connector is not set up for one-click sign-in yet.' });
      return;
    }
    const state = brokerFlows.create(req.session!.userId, providerId);
    res.json({ authorizeUrl: brokerAuthorizeUrl(env, provider, state) });
  });

  // Top-level browser redirect back from the provider. `state` (minted at /start
  // under the session) is the CSRF + lookup key AND binds the token to the user;
  // it must match the provider it was issued for. No session cookie required here.
  app.get('/api/connect/:provider/callback', async (req, res) => {
    const backTo = `${env.WEB_ORIGIN.replace(/\/$/, '')}/`;
    const providerId = String(req.params['provider'] ?? '');
    const code = typeof req.query['code'] === 'string' ? req.query['code'] : '';
    const state = typeof req.query['state'] === 'string' ? req.query['state'] : '';
    const provider = getBrokerProvider(providerId);
    if (!provider || !code || !state) { res.redirect(`${backTo}?mcp=error`); return; }
    const flow = brokerFlows.take(state);
    if (!flow || flow.providerId !== providerId) { res.redirect(`${backTo}?mcp=error`); return; }
    try {
      const tokens = await brokerExchangeCode(env, provider, code);
      const stored = { tokens, ...(tokens.expires_in ? { expiresAt: Date.now() + tokens.expires_in * 1000 } : {}) };
      store.addMcpServer({
        userId: flow.userId, name: provider.name, url: provider.mcpUrl,
        connectorId: provider.id, oauthJson: encodeOAuthBlob(stored, env.SESSION_SECRET),
      });
      res.redirect(`${backTo}?mcp=connected`);
    } catch {
      res.redirect(`${backTo}?mcp=error`);
    }
  });

  // ── Uploads (multimodal images + documents) ──
  // Client sends { mime, dataBase64, filename? }. Images go straight to the
  // tenant dir for multimodal input; documents (PDF/DOCX/text) are parsed to
  // plain text at upload time so a run injects the text without re-parsing.
  // Both return an id the chat:run payload references. Bytes never leave the
  // tenant's own scratch space.
  app.post('/api/uploads', sessionMiddleware(env.SESSION_SECRET), uploadJson, async (req: AuthedRequest, res) => {
    const userId = req.session!.userId;
    const mime = typeof req.body?.mime === 'string' ? req.body.mime : '';
    const filename = typeof req.body?.filename === 'string' ? req.body.filename.slice(0, 255) : '';
    const dataBase64 = typeof req.body?.dataBase64 === 'string' ? req.body.dataBase64 : '';
    if (!dataBase64) { res.status(400).json({ error: 'Missing upload data' }); return; }
    const bytes = Buffer.from(dataBase64, 'base64');
    const dir = path.join(tenantScratchDir(env, userId), 'uploads');

    if (IMAGE_MIME_TYPES.has(mime)) {
      if (bytes.length === 0 || bytes.length > MAX_UPLOAD_BYTES) {
        res.status(400).json({ error: `Image must be between 1 byte and ${MAX_UPLOAD_BYTES / (1024 * 1024)} MB` });
        return;
      }
      fs.mkdirSync(dir, { recursive: true });
      const filePath = path.join(dir, randomUUID());
      fs.writeFileSync(filePath, bytes);
      const att = store.addAttachment({ userId, messageId: null, kind: 'image', mime, path: filePath });
      res.json({ id: att.id, kind: att.kind, mime: att.mime });
      return;
    }

    const docMime = resolveDocumentMime(mime, filename);
    if (!docMime) {
      res.status(400).json({ error: 'Unsupported file type. Upload an image, PDF, Word (.docx), or a text file.' });
      return;
    }
    // THE CALLER'S PLAN, not one constant for everybody. Document size is what
    // indexing cost tracks, so the ceiling is a plan entitlement beside the
    // other quotas rather than a number buried in this handler.
    //
    // The message says which plan it is talking about and what lifts it. A bare
    // "too large" leaves the user guessing whether the file is wrong or their
    // account is.
    const uploaderPlan = store.getUserById(userId)?.plan ?? 'free';
    const documentBytes = Math.min(limitsForPlan(uploaderPlan).documentBytes, MAX_DOCUMENT_BYTES);
    if (bytes.length === 0) {
      res.status(400).json({ error: 'That document is empty.' });
      return;
    }
    if (bytes.length > documentBytes) {
      const mb = (n: number) => `${Math.round((n / (1024 * 1024)) * 10) / 10} MB`;
      res.status(413).json({
        error: uploaderPlan === 'free'
          ? `That document is ${mb(bytes.length)}. The free plan accepts up to ${mb(documentBytes)} per file — upgrade to attach larger ones.`
          : `That document is ${mb(bytes.length)}, over the ${mb(documentBytes)} limit for a single file.`,
      });
      return;
    }
    // Abandoned uploads go first, so a ceiling is never held up by files the
    // user never sent. Opportunistic and global, like the pending-media sweep:
    // whoever uploads next pays for everyone's, which is the only way a tenant
    // who never came back is cleaned up at all.
    for (const orphan of store.listExpiredOrphanUploads(Date.now() - ORPHAN_UPLOAD_TTL_MS)) {
      try { fs.rmSync(orphan.path, { force: true }); } catch { /* the row still goes */ }
      store.deleteAttachmentById(orphan.id);
    }

    // Cheap refusal before the expensive part: someone already at the ceiling
    // gains nothing from extracting 25M characters we are about to refuse.
    const textCeiling = limitsForPlan(uploaderPlan).documentTextChars;
    const tooMuchStored = (used: number): boolean => used >= textCeiling;
    const refuseOverCeiling = (used: number): void => {
      const m = (n: number) => `${(n / 1_000_000).toFixed(1)}M characters`;
      res.status(413).json({
        error: uploaderPlan === 'free'
          ? `You are storing ${m(used)} of document text, and the free plan keeps up to ${m(textCeiling)}. `
            + 'Delete some conversations with attachments, or upgrade, to make room.'
          : `You are storing ${m(used)} of document text, over the ${m(textCeiling)} this plan keeps. `
            + 'Delete some conversations with attachments to make room.',
      });
    };
    if (tooMuchStored(store.totalAttachmentChars(userId))) {
      refuseOverCeiling(store.totalAttachmentChars(userId));
      return;
    }

    let extractedText: string;
    try {
      extractedText = await parseDocument({ bytes, mime: docMime, filename });
    } catch (err) {
      // A file that decompressed into more text than we will store read
      // perfectly well; saying it may be corrupt would send the user looking
      // for a problem that is not there. It is a size refusal, so it gets the
      // size status and the size remedy.
      if (err instanceof DocumentTooLargeError) {
        res.status(413).json({ error: err.message });
        return;
      }
      // Not this document's fault and not permanent — the queue of uploads
      // waiting to be read is full. Saying "corrupt" would send the user to
      // fix a file that is fine.
      if (err instanceof ExtractionBusyError) {
        res.setHeader('Retry-After', '5');
        res.status(503).json({ error: err.message });
        return;
      }
      res.status(422).json({ error: "Couldn't read that document — it may be scanned, encrypted, or corrupt." });
      return;
    }
    if (!extractedText.trim()) {
      res.status(422).json({ error: 'No text could be extracted from that document.' });
      return;
    }
    // Re-read rather than reusing the pre-extraction figure: another upload of
    // this user's may have landed while this one was being read.
    const storedChars = store.totalAttachmentChars(userId);
    if (storedChars + extractedText.length > textCeiling) {
      refuseOverCeiling(storedChars);
      return;
    }
    fs.mkdirSync(dir, { recursive: true });
    const filePath = path.join(dir, randomUUID());
    fs.writeFileSync(filePath, bytes);
    const att = store.addAttachment({
      userId, messageId: null, kind: 'document', mime: docMime, path: filePath,
      filename: filename || 'document', extractedText,
    });
    // No `truncated` any more: nothing here shortens a document, so there is
    // nothing to warn about. How much of it reaches a given model is decided
    // per run, against that run's real context window.
    res.json({ id: att.id, kind: att.kind, mime: att.mime, filename: att.filename, charCount: att.charCount });
  });

  app.get('/api/uploads/:id', sessionMiddleware(env.SESSION_SECRET), (req: AuthedRequest, res) => {
    const id = req.params['id'];
    if (typeof id !== 'string') { res.status(400).json({ error: 'Invalid upload id' }); return; }
    const att = store.getOwnedAttachment(id, req.session!.userId);
    if (!att) { res.status(404).json({ error: 'Not found' }); return; }
    res.type(att.mime);
    fs.createReadStream(att.path).on('error', () => res.status(404).end()).pipe(res);
  });

  // A document upload's text, as a run reads it: what a handoff to the desktop app
  // carries for a document, since the desktop doesn't parse PDF or DOCX itself.
  const uploadTextLimiter = rateLimit({ windowMs: 60_000, limit: 120, standardHeaders: true, legacyHeaders: false });
  app.get('/api/uploads/:id/text', uploadTextLimiter, sessionMiddleware(env.SESSION_SECRET), (req: AuthedRequest, res) => {
    const id = req.params['id'];
    if (typeof id !== 'string') { res.status(400).json({ error: 'Invalid upload id' }); return; }
    const userId = req.session!.userId;
    const att = store.getOwnedAttachment(id, userId);
    const text = att?.kind === 'document' ? store.getOwnedAttachmentText(id, userId) : null;
    if (!att || !text) { res.status(404).json({ error: 'Not found' }); return; }
    res.json({ filename: att.filename || 'document', text });
  });

  // ── Cascade Files (saved generated files) ──
  const MAX_SINGLE_FILE_BYTES = 5 * 1024 * 1024;
  const filesDir = (userId: string) => path.join(tenantScratchDir(env, userId), 'files');
  const MIME_BY_EXT: Record<string, string> = {
    md: 'text/markdown', txt: 'text/plain', json: 'application/json', csv: 'text/csv',
    html: 'text/html', xml: 'application/xml', yml: 'text/yaml', yaml: 'text/yaml',
    js: 'text/javascript', ts: 'text/typescript', py: 'text/x-python', sh: 'text/x-sh',
    css: 'text/css', sql: 'text/plain', log: 'text/plain',
    pdf: 'application/pdf',
    xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  };
  const mimeForFileName = (name: string): string => MIME_BY_EXT[name.split('.').pop()?.toLowerCase() ?? ''] ?? 'text/plain';

  app.get('/api/files', sessionMiddleware(env.SESSION_SECRET), (req: AuthedRequest, res) => {
    const userId = req.session!.userId;
    const plan = store.getUserById(userId)?.plan ?? 'free';
    res.json({
      files: store.listFiles(userId),
      usedBytes: store.sumUserFileBytes(userId),
      limitBytes: limitsForPlan(plan).storageBytes,
      plan,
    });
  });

  /**
   * Generated media the user has NOT saved yet — an image/video a run just
   * produced, held in the tenant's temp area and charged to nobody's quota
   * until they press Save. Listed so the UI can badge it as temporary and
   * offer Save after a page reload, when the socket event that announced it
   * is long gone.
   */
  app.get('/api/pending-media', sessionMiddleware(env.SESSION_SECRET), (req: AuthedRequest, res) => {
    const userId = req.session!.userId;
    const plan = store.getUserById(userId)?.plan ?? 'free';
    // Opportunistic sweep, the same way every other expiring artifact in this
    // server is cleaned (native-auth flows, MCP-OAuth registry). Backgrounded
    // so a listing never waits on unlinks; the query below already filters on
    // expires_at, so the response is correct either way.
    sweepPendingMediaInBackground(env, store);
    res.json({
      media: store.listPendingMedia(userId),
      usedBytes: store.sumUserPendingMediaBytes(userId),
      limitBytes: limitsForPlan(plan).pendingMediaBytes,
    });
  });

  app.post('/api/files', sessionMiddleware(env.SESSION_SECRET), uploadJson, (req: AuthedRequest, res) => {
    const userId = req.session!.userId;
    const body = req.body ?? {};
    const name = typeof body.name === 'string' && body.name.trim() ? body.name.trim().slice(0, 200) : '';
    const content = typeof body.content === 'string' ? body.content : '';
    const conversationId = typeof body.conversationId === 'string' ? body.conversationId : null;

    // ── Save generated media (promotion) ──
    // Deliberately the SAME route the text/office "unsaved artifact" cards
    // already save through, so there is exactly one metered save in the
    // product: same quota check, same 413, same { file, usedBytes, limitBytes }
    // response, same client helper. It differs only in what the client sends —
    // an id rather than the content — because for media the bytes are already
    // on the server (a run's media sink parked them there) and shipping tens of
    // megabytes of base64 back up the wire to store what we are already
    // holding would be absurd.
    const pendingMediaId = typeof body.pendingMediaId === 'string' ? body.pendingMediaId : '';
    if (pendingMediaId) {
      const plan = store.getUserById(userId)?.plan ?? 'free';
      const media = store.getPendingMedia(pendingMediaId, userId);
      if (!media) {
        res.status(404).json({ error: "That generated file is no longer available — unsaved media is kept for 24 hours." });
        return;
      }
      // THE quota check for generated media. Not at generation time: making a
      // picture isn't choosing to keep one.
      try {
        checkStorageQuota(store.sumUserFileBytes(userId), media.size, plan);
      } catch (err) {
        res.status(413).json({ error: err instanceof Error ? err.message : 'Storage full.' });
        return;
      }
      fs.mkdirSync(filesDir(userId), { recursive: true });
      // Row first (one transaction, and it keeps the id so the ![alt](/api/files/:id)
      // already sitting in the transcript still resolves), then the bytes. If
      // the move fails the row is undone rather than left charging quota for
      // bytes that aren't there.
      const file = store.promotePendingMedia(media.id, userId);
      if (!file) { res.status(404).json({ error: 'That generated file is no longer available.' }); return; }
      try {
        fs.renameSync(pendingMediaPath(env, userId, media.id), path.join(filesDir(userId), file.id));
      } catch {
        store.deleteFile(file.id, userId);
        res.status(500).json({ error: "Couldn't save that file — its data is no longer on the server." });
        return;
      }
      res.json({ file, usedBytes: store.sumUserFileBytes(userId), limitBytes: limitsForPlan(plan).storageBytes });
      return;
    }

    // Client renders binary formats (PDF/Office) and sends them base64-encoded;
    // text files are stored as UTF-8 as before.
    const encoding: BufferEncoding = body.encoding === 'base64' ? 'base64' : 'utf-8';
    if (!name) { res.status(400).json({ error: 'A file name is required.' }); return; }
    const bytes = Buffer.from(content, encoding);
    if (bytes.length === 0) { res.status(400).json({ error: 'Nothing to save.' }); return; }
    if (bytes.length > MAX_SINGLE_FILE_BYTES) { res.status(413).json({ error: `A single file must be ≤ ${MAX_SINGLE_FILE_BYTES / (1024 * 1024)} MB.` }); return; }
    const plan = store.getUserById(userId)?.plan ?? 'free';
    try {
      checkStorageQuota(store.sumUserFileBytes(userId), bytes.length, plan);
    } catch (err) {
      res.status(413).json({ error: err instanceof Error ? err.message : 'Storage full.' });
      return;
    }
    fs.mkdirSync(filesDir(userId), { recursive: true });
    const file = store.addFile({ userId, conversationId, name, mime: mimeForFileName(name), size: bytes.length });
    fs.writeFileSync(path.join(filesDir(userId), file.id), bytes);
    res.json({ file, usedBytes: store.sumUserFileBytes(userId), limitBytes: limitsForPlan(plan).storageBytes });
  });

  /**
   * Serves saved files AND still-pending generated media, transparently.
   *
   * One route rather than a parallel `/api/pending-media/:id` because the
   * locator is baked into the model's own reply the moment it writes
   * `![alt](/api/files/:id)`: a save-state-dependent URL shape would mean the
   * transcript, the Files panel and the client-side .pptx/.docx exporters each
   * had to know whether the user had pressed Save yet — and every message
   * persisted before a save would point at a URL that stops existing after
   * one. Promotion keeps the id, so this single URL is correct for the whole
   * life of the asset.
   */
  app.get('/api/files/:id', sessionMiddleware(env.SESSION_SECRET), (req: AuthedRequest, res) => {
    const id = req.params['id'];
    if (typeof id !== 'string') { res.status(400).json({ error: 'Invalid file id' }); return; }
    const userId = req.session!.userId;
    const file = store.getFile(id, userId);
    // Owner-scoped and expiry-scoped: getPendingMedia refuses another tenant's
    // asset and anything past its TTL, so a swept id reads as gone immediately
    // even if the bytes are still waiting for the sweeper.
    const pending = file ? null : store.getPendingMedia(id, userId);
    const asset = file ?? pending;
    if (!asset) { res.status(404).json({ error: 'Not found' }); return; }
    const onDisk = pending ? pendingMediaPath(env, userId, asset.id) : path.join(filesDir(userId), asset.id);
    res.type(asset.mime);
    res.setHeader('Content-Disposition', `attachment; filename="${asset.name.replace(/[^\w.\- ]/g, '_')}"`);
    fs.createReadStream(onDisk).on('error', () => res.status(404).end()).pipe(res);
  });

  app.delete('/api/files/:id', sessionMiddleware(env.SESSION_SECRET), (req: AuthedRequest, res) => {
    const id = req.params['id'];
    if (typeof id !== 'string') { res.status(400).json({ error: 'Invalid file id' }); return; }
    const userId = req.session!.userId;
    const file = store.getFile(id, userId);
    if (file) { try { fs.rmSync(path.join(filesDir(userId), file.id)); } catch { /* already gone */ } store.deleteFile(id, userId); }
    // Discarding unsaved media early, through the same delete the Files panel
    // uses. It frees the pending allowance, not the storage quota — pending
    // media never spent any.
    //
    // The on-disk path is built from the STORED row's id, never from the raw
    // `:id` param, exactly as the saved-file branch above uses `file.id`.
    // Every other path expression in this file already derives from a
    // server-generated id (see docs/file-generation.md: "paths are derived
    // from a server-generated id, never client input"); this branch was the
    // one that reached fs with the request param still attached, which is
    // what CodeQL flagged. The DB lookup made it unexploitable in practice —
    // ids are randomUUID(), so no traversal string can match a row — but
    // that is an implicit invariant one migration or import path away from
    // being untrue, and it is not the guarantee the rest of the file relies on.
    else {
      const pendingMedia = store.getPendingMedia(id, userId);
      if (pendingMedia) {
        try { fs.rmSync(pendingMediaPath(env, userId, pendingMedia.id)); } catch { /* already gone */ }
        store.deletePendingMedia(id, userId);
      }
    }
    res.json({ ok: true, usedBytes: store.sumUserFileBytes(userId) });
  });

  // ── Delete a chat / all chats + import chats/memories ──
  // Register the collection route before the ':id' route so "all" isn't parsed
  // as a conversation id.
  app.delete('/api/conversations', sessionMiddleware(env.SESSION_SECRET), (req: AuthedRequest, res) => {
    res.json({ deleted: store.deleteAllConversations(req.session!.userId) });
  });

  app.delete('/api/conversations/:id', sessionMiddleware(env.SESSION_SECRET), (req: AuthedRequest, res) => {
    const id = req.params['id'];
    if (typeof id !== 'string') { res.status(400).json({ error: 'Invalid id' }); return; }
    res.json({ ok: store.deleteConversation(id, req.session!.userId) });
  });

  app.post('/api/memories/import', sessionMiddleware(env.SESSION_SECRET), uploadJson, (req: AuthedRequest, res) => {
    const userId = req.session!.userId;
    const items = Array.isArray(req.body?.memories) ? req.body.memories : [];
    const existing = new Set(store.listMemories(userId).map((m) => m.content.trim()));
    let imported = 0;
    for (const it of items.slice(0, 500)) {
      const content = typeof it === 'string' ? it.trim() : (typeof it?.content === 'string' ? it.content.trim() : '');
      if (!content || content.length > MAX_MEMORY_LEN || existing.has(content)) continue;
      store.addMemory(userId, content, parseCategory(it?.category));
      existing.add(content);
      imported++;
    }
    res.json({ imported });
  });

  app.get('/api/usage', sessionMiddleware(env.SESSION_SECRET), (req: AuthedRequest, res) => {
    const user = store.getUserById(req.session!.userId);
    const plan = user?.plan ?? 'free';
    const limits = limitsForPlan(plan);
    const used = store.getUsage(req.session!.userId, todayKey());
    res.json({
      plan, dailyRuns: used, dailyRunLimit: limits.dailyRuns, maxConcurrentRuns: limits.maxConcurrentRuns,
      // So the Browser chip can be off BEFORE a run is refused, not after —
      // and only where sessions are rationed. Reported for a deployment that
      // does not count them, the chip would show a limit nothing enforces.
      ...(providerRationsSessions(remoteBrowserControls(env).remoteBrowser, env.CASCADE_DEPLOYMENT_MODE)
        ? {
          browserSessions: store.getBrowserSessions(req.session!.userId, todayKey()),
          browserSessionLimit: limits.dailyBrowserSessions,
        }
        : {}),
    });
  });

  // The spend & savings report: what runs cost and what delegation saved over
  // a period, by tier and model, and which chats cost the most. `tz` is the
  // viewer's IANA time zone (e.g. Europe/London), so each day ends at their
  // midnight under the rules in force that day; a bare offset in minutes east
  // of UTC is still accepted, as a fixed offset.
  // ── Where the user's runs get a browser (Settings → Browser) ──
  // Their own: the source they chose, and their CDP endpoint, which is stored encrypted
  // and only ever shown back as its host (user-endpoint.ts).
  const browserLimiter = rateLimit({ windowMs: 60_000, limit: 60, standardHeaders: true, legacyHeaders: false });
  const browserPrefsView = (userId: string) => {
    const p = store.getBrowserPrefs(userId);
    // A chosen device that has since been removed reads as no choice: the most recent online.
    const deviceId = p.deviceId && store.listRelayDevices(userId).some((d) => d.id === p.deviceId) ? p.deviceId : null;
    return {
      source: p.source,
      deviceId,
      endpoint: p.endpointHost ? { host: p.endpointHost } : null,
      // What this server offers: the relay for devices, endpoints if turned on. Handing
      // a chat to the desktop app needs nothing from the server.
      offers: { device: Boolean(options.browserRelay), endpoint: env.BROWSER_ENDPOINTS === true, desktop: true },
      privateEndpoints: env.BROWSER_ENDPOINTS_PRIVATE === true,
    };
  };
  app.get('/api/browser/prefs', browserLimiter, sessionMiddleware(env.SESSION_SECRET), (req: AuthedRequest, res) => {
    res.json(browserPrefsView(req.session!.userId));
  });
  app.put('/api/browser/prefs', browserLimiter, sessionMiddleware(env.SESSION_SECRET), (req: AuthedRequest, res) => {
    const body = (req.body ?? {}) as { source?: unknown; deviceId?: unknown };
    const userId = req.session!.userId;
    // Either or both: where runs get a browser, and which paired device (null: the most recent).
    if (body.source === undefined && body.deviceId === undefined) { res.status(400).json({ error: 'Send source, deviceId, or both.' }); return; }
    const source = body.source;
    if (source !== undefined && source !== 'device' && source !== 'endpoint' && source !== 'desktop') { res.status(400).json({ error: 'source must be device, endpoint or desktop' }); return; }
    if (source === 'endpoint' && !env.BROWSER_ENDPOINTS) { res.status(400).json({ error: 'This server doesn\'t offer your own CDP endpoint.' }); return; }
    if (body.deviceId !== undefined && body.deviceId !== null
      && (typeof body.deviceId !== 'string' || !store.listRelayDevices(userId).some((d) => d.id === body.deviceId))) {
      res.status(400).json({ error: 'That is not one of your paired devices.' });
      return;
    }
    if (source !== undefined) store.setBrowserSource(userId, source);
    if (body.deviceId !== undefined) store.setBrowserDevice(userId, body.deviceId as string | null);
    res.json(browserPrefsView(userId));
  });
  app.put('/api/browser/endpoint', browserLimiter, sessionMiddleware(env.SESSION_SECRET), (req: AuthedRequest, res) => {
    if (!env.BROWSER_ENDPOINTS) { res.status(404).json({ error: 'Not found' }); return; }
    const check = checkEndpointUrl((req.body as { url?: unknown } | undefined)?.url, { allowPrivate: env.BROWSER_ENDPOINTS_PRIVATE === true });
    if (!check.ok) { res.status(400).json({ error: check.error }); return; }
    const url = check.url.toString();
    store.setBrowserEndpoint(req.session!.userId, encryptAtRest(url, env.SESSION_SECRET, 'cascade-browser-endpoint-v1'), endpointLabel(url));
    res.json(browserPrefsView(req.session!.userId));
  });
  app.delete('/api/browser/endpoint', browserLimiter, sessionMiddleware(env.SESSION_SECRET), (req: AuthedRequest, res) => {
    store.setBrowserEndpoint(req.session!.userId, null, null);
    res.json(browserPrefsView(req.session!.userId));
  });

  app.get('/api/usage/report', sessionMiddleware(env.SESSION_SECRET), (req: AuthedRequest, res) => {
    const period = parsePeriod(req.query['period'] ?? '30d');
    const tz = parseTimeZone(req.query['tz']);
    if (!period || tz === null) { res.status(400).json({ error: 'Invalid period or tz' }); return; }
    res.json(buildSpendReport(store.spend, req.session!.userId, period, tz, Date.now()));
  });

  // ── Billing (Razorpay recurring subscriptions) ──
  const billing = billingConfig(env);
  // One-line boot diagnostic so a misconfigured deploy is obvious in the logs.
  // Only non-secret fields are printed (key id + plan id are safe to log; the
  // secret and webhook secret never are). The plan id length surfaces a stray
  // space/newline that would otherwise read as "ID not found" from Razorpay.
  if (billing) {
    const mode = billing.keyId.startsWith('rzp_live') ? 'live' : 'test';
    console.log(`[billing] configured — mode=${mode} keyId=${billing.keyId} planId="${billing.planId}" (len ${billing.planId.length})`);
  } else {
    console.log('[billing] not configured — set RAZORPAY_KEY_ID / RAZORPAY_KEY_SECRET / RAZORPAY_PLAN_ID to enable subscriptions');
  }

  // Current billing state for the signed-in user. `configured:false` when the
  // env vars are absent — the Upgrade page then shows the plan comparison only.
  app.get('/api/billing', sessionMiddleware(env.SESSION_SECRET), (req: AuthedRequest, res) => {
    const user = store.getUserById(req.session!.userId);
    res.json({
      configured: !!billing,
      keyId: billing?.keyId ?? null,
      priceLabel: billing?.priceLabel ?? null,
      plan: user?.plan ?? 'free',
      status: user?.subscriptionStatus ?? null,
      currentEnd: user?.subscriptionCurrentEnd ?? null,
      hasSubscription: !!user?.subscriptionId,
      // Pro given by the operator (COMPLIMENTARY_PRO), not paid for: nothing to cancel.
      complimentary: user?.billedPlan !== undefined,
      // Pro's runs-at-once limit as this server sets it (PRO_MAX_CONCURRENT_RUNS), for the plan page.
      proRunsAtOnce: limitsForPlan('pro').maxConcurrentRuns,
    });
  });

  // Create a subscription and return the id for Razorpay Checkout on the client.
  app.post('/api/billing/subscribe', sessionMiddleware(env.SESSION_SECRET), async (req: AuthedRequest, res) => {
    if (!billing) { res.status(503).json({ error: 'Billing is not configured' }); return; }
    try {
      const sub = await createSubscription(makeRazorpay(billing), billing.planId);
      // Persist the id now (status stays 'free' until the webhook confirms payment).
      store.setUserSubscription(req.session!.userId, {
        subscriptionId: sub.id,
        status: sub.status,
        currentEnd: sub.currentEnd,
        plan: planForStatus(sub.status),
      });
      res.json({ subscriptionId: sub.id, keyId: billing.keyId });
    } catch (err) {
      // Include the (non-secret) mode + plan id so a 400 "ID not found" / 401
      // auth error in the logs points straight at which value is wrong.
      const mode = billing.keyId.startsWith('rzp_live') ? 'live' : 'test';
      console.error(`[billing] subscribe failed (mode=${mode} keyId=${billing.keyId} planId="${billing.planId}"):`, err);
      res.status(502).json({ error: 'Could not start the subscription. Try again.' });
    }
  });

  // Cancel at cycle end — access continues until the paid period ends.
  app.post('/api/billing/cancel', sessionMiddleware(env.SESSION_SECRET), async (req: AuthedRequest, res) => {
    if (!billing) { res.status(503).json({ error: 'Billing is not configured' }); return; }
    const user = store.getUserById(req.session!.userId);
    if (!user?.subscriptionId) { res.status(400).json({ error: 'No active subscription' }); return; }
    try {
      await cancelSubscription(makeRazorpay(billing), user.subscriptionId);
      // Leave plan as-is until the webhook fires 'subscription.cancelled'; just
      // reflect the pending cancellation in status.
      store.setUserSubscription(req.session!.userId, {
        subscriptionId: user.subscriptionId,
        status: 'cancel_scheduled',
        currentEnd: user.subscriptionCurrentEnd,
        // The billed plan, never complimentary Pro: that is not billing's to store.
        plan: user.billedPlan ?? user.plan,
      });
      res.json({ ok: true });
    } catch (err) {
      console.error('[billing] cancel failed:', err);
      res.status(502).json({ error: 'Could not cancel. Try again.' });
    }
  });

  // Razorpay → us. Signature-verified, no session. Drives the plan transitions.
  app.post('/api/billing/webhook', webhookRaw, (req, res) => {
    if (!billing) { res.status(503).end(); return; }
    const raw = Buffer.isBuffer(req.body) ? req.body.toString('utf8') : '';
    const signature = req.header('x-razorpay-signature');
    if (!verifyWebhookSignature(raw, signature, billing.webhookSecret)) {
      res.status(400).json({ error: 'Invalid signature' });
      return;
    }
    let body: unknown;
    try { body = JSON.parse(raw); } catch { res.status(400).end(); return; }
    const sub = subscriptionFromWebhook(body);
    if (sub) {
      const user = store.getUserBySubscriptionId(sub.subscriptionId);
      if (user) {
        store.setUserSubscription(user.id, {
          subscriptionId: sub.subscriptionId,
          status: sub.status,
          currentEnd: sub.currentEnd,
          plan: planForStatus(sub.status),
        });
      }
    }
    res.json({ ok: true }); // always 200 to a validly-signed event so Razorpay stops retrying
  });

  // ── Conversation handoff (open-and-continue, web ↔ desktop) ──
  // A short-lived courier: snapshot a transcript here → get a code, redeem the
  // code on the other surface → get the snapshot back. Nothing is stored
  // durably (see handoff.ts). Create + read are unauthenticated so the keyless
  // desktop app can use them; they get their own tighter limiters on top of the
  // /api one, and the read endpoint 404s a bad/expired code without leaking
  // which it was.
  const handoffs = new HandoffStore();
  const handoffCreateLimiter = rateLimit({
    windowMs: 60 * 1000, limit: 15, standardHeaders: 'draft-7', legacyHeaders: false,
    message: { error: 'Too many handoff codes. Slow down.' },
  });
  const handoffReadLimiter = rateLimit({
    windowMs: 60 * 1000, limit: 30, standardHeaders: 'draft-7', legacyHeaders: false,
    message: { error: 'Too many attempts. Slow down.' },
  });

  app.post('/api/handoff', handoffCreateLimiter, sessionMiddleware(env.SESSION_SECRET, false), (req: AuthedRequest, res, next) => {
    (req.session ? handoffFilesJson : handoffJson)(req, res, next);
  }, (req: AuthedRequest, res) => {
    const parsed = parseHandoffBody(req.body, { attachments: req.session ? 'allow' : 'refuse' });
    if ('error' in parsed) { res.status(400).json({ error: parsed.error }); return; }
    const { code, expiresAt } = handoffs.create(parsed);
    res.json({ code, expiresAt });
  });

  app.get('/api/handoff/:code', handoffReadLimiter, (req, res) => {
    const code = req.params['code'];
    if (typeof code !== 'string') { res.status(400).json({ error: 'Invalid code' }); return; }
    const snapshot = handoffs.get(code);
    if (!snapshot) { res.status(404).json({ error: 'That code is invalid or has expired.' }); return; }
    res.json(snapshot);
  });

  // Seed a NEW conversation from a redeemed transcript — the web side of a
  // redeem. Authenticated + owner-scoped: the imported chat becomes the
  // caller's own conversation, ready to continue in the cloud.
  app.post('/api/conversations/import', sessionMiddleware(env.SESSION_SECRET), handoffFilesJson, (req: AuthedRequest, res) => {
    // A chat redeemed here keeps its text; files a handoff carried are for the desktop app.
    const parsed = parseHandoffBody(req.body, { attachments: 'ignore' });
    if ('error' in parsed) { res.status(400).json({ error: parsed.error }); return; }
    const convo = store.importConversation(req.session!.userId, parsed.title, parsed.skillId, parsed.messages);
    res.json({ conversation: { id: convo.id, title: convo.title, skillId: convo.skillId } });
  });

  // ── Desktop downloads (cascadeai.in/download/…) ─────
  // The site serves the installers itself rather than sending visitors to the
  // GitHub releases page to pick a file out of twenty. See downloads.ts for why
  // the bytes are still redirected to GitHub's CDN rather than proxied.
  // Authenticated when a token is configured, and warm-started from DATA_DIR:
  // the cache used to be in-process only, so a redeploy began with nothing and
  // a single rate-limited first fetch put the whole download section behind
  // its "temporarily unavailable" fallback with no stale copy to serve.
  const downloads = options.downloads ?? new DownloadResolver(fetch, Date.now, {
    token: env.GITHUB_API_TOKEN,
    cacheFile: path.join(path.resolve(env.DATA_DIR), 'downloads-manifest.json'),
  });

  // The manifest behind the download section: version, per-platform filename
  // and size. Public and identical for everyone, so it caches at the edge too.
  app.get('/api/downloads', async (_req, res) => {
    const manifest = await downloads.get();
    if (!manifest) {
      // The site falls back to a plain releases link on this, which is exactly
      // where it used to send people — a worse experience, not a broken one.
      res.status(503).json({ error: 'Downloads are temporarily unavailable.', releasesUrl: RELEASES_PAGE_URL });
      return;
    }
    res.set('Cache-Control', 'public, max-age=900');
    res.json(manifest);
  });

  // A stable, shareable URL per build: /download/mac-arm64 always means "the
  // current Apple-silicon build", with no version in the link to go stale.
  app.get('/download/:target', async (req, res) => {
    const target = req.params['target'];
    if (typeof target !== 'string' || !isTargetId(target)) {
      res.redirect(302, '/#download');
      return;
    }
    const manifest = await downloads.get();
    const asset = manifest?.targets.find((t) => t.id === target);
    // Unresolvable (GitHub down, or a release that genuinely lacks this build)
    // sends the visitor to the releases page rather than a dead end.
    // Re-checked at the redirect, and with the STRICT check: this is the point
    // where a visitor's browser is actually sent somewhere, so "an asset of a
    // Cascade release" is the question that matters, not "some URL on
    // github.com". Both manifest sources already guarantee it; this is the last
    // gate before it becomes someone's download.
    if (!asset || !isCascadeReleaseAsset(asset.url)) {
      res.redirect(302, RELEASES_PAGE_URL);
      return;
    }
    // Not cached: the target is stable but what it points at changes with every
    // release, and a browser holding a 302 to an old version would keep
    // installing it after a new one shipped.
    res.set('Cache-Control', 'no-store');
    res.redirect(302, asset.url);
  });

  // Bare /download is the human-typable form — send it to the section that
  // explains the choices.
  app.get(['/download', '/download/'], (_req, res) => res.redirect(302, '/#download'));

  // ── Public docs site (cascadeai.in/docs) ─────
  // Served by the SPA, not here: /docs and /docs/<topic> fall through to the
  // catch-all below, which sends index.html, and cloud/web renders the docs
  // (src/docs). Nothing is registered for them on purpose — a deep link such
  // as /docs/workspaces must reach the app shell like any other client route.

  // ── OpenAI-compatible API (/v1) ──────────────
  // Registered before the SPA catch-all so an SDK client gets JSON rather than
  // the app shell. See openai-compat.ts.
  registerOpenAiCompatRoutes(app, env, store);
  // Settings → Connected apps: the keys outside apps use for /v1. See app-access.ts.
  registerAppAccessRoutes(app, env, store);
  // Sign in with Cascade: OAuth for outside apps. See app-oauth.ts.
  registerAppOAuthRoutes(app, env, store);
  // A person's own GitHub Copilot plan for their runs. See copilot.ts.
  registerHuggingFace(app, env, store);
  registerCopilotRoutes(app, env, store);
  registerProjectRoutes(app, env, store);
  registerShareRoutes(app, env, store);
  registerScheduleRoutes(app, env, store, options.scheduleRunner);
  registerPushRoutes(app, env, store, options.notifier ?? new Notifier(env, store));

  // ── Serve the built SPA ──────────────────────
  // In dev, cloud/web runs its own Vite server (proxying /api, /auth,
  // /socket.io back here — see cloud/web/vite.config.ts) and this simply
  // finds nothing to serve. In production (one Railway service), cloud/web
  // is built first and this serves it directly — no separate static host.
  const webDistDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../web/dist');
  if (fs.existsSync(webDistDir)) {
    // The page's own inline script (the theme, before the first paint), by its hash.
    const inlineScripts = inlineScriptHashes(readIfThere(path.join(webDistDir, 'index.html')));
    app.use(express.static(webDistDir, {
      // Vite content-hashes every JS/CSS chunk's filename, so a hashed asset
      // can be cached forever — a new deploy simply ships new hashes, never
      // overwrites an old one. `index.html` is the one file that ISN'T
      // hashed, and it's what names the current build's hashes, so it must
      // never be served stale: `index: false` stops express.static's own
      // auto-index (which used no-cache-free defaults) from ever answering
      // it, forcing every request through the explicit no-cache handler
      // below instead. Without this, a browser tab left open across a
      // redeploy can keep running an old bundle indefinitely — e.g. one that
      // predates a feature entirely — while talking to the new server, with
      // no error and no visible sign anything is wrong.
      index: false,
      setHeaders: (res, filePath) => {
        // These keep one name for good, so the browser must ask for them afresh: the notification worker, and what
        // the site looks like on a home screen.
        if (path.basename(filePath) === 'notifications-worker.js' || path.basename(filePath) === 'manifest.webmanifest' || path.basename(path.dirname(filePath)) === 'icons') {
          res.setHeader('Cache-Control', 'no-cache');
        } else if (path.basename(filePath) !== 'index.html') {
          res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
        }
      },
    }));
    app.get('*', (req, res) => {
      res.set('Cache-Control', 'no-cache');
      // The Sign in with Cascade consent page must never be framed: another
      // site could overlay it and steer the user's click onto "Allow".
      if (req.path === '/oauth/authorize') {
        res.set('Content-Security-Policy', "frame-ancestors 'none'");
        res.set('X-Frame-Options', 'DENY');
      }
      // A shared chat is for those who have its link: not for search engines, nor for the
      // sites its messages link to, which would otherwise be told where they were found.
      // And its words are a stranger's: whatever they might get past the page, no script of theirs runs.
      if (req.path.startsWith('/s/')) {
        res.set({
          'X-Robots-Tag': 'noindex, nofollow', 'Referrer-Policy': 'no-referrer',
          'Content-Security-Policy': `script-src 'self' ${inlineScripts}; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
        });
      }
      res.sendFile(path.join(webDistDir, 'index.html'));
    });
  }

  return app;
}
