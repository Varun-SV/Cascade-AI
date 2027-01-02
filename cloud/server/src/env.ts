// ─────────────────────────────────────────────
//  Cascade Cloud Server — Environment Config
// ─────────────────────────────────────────────

import { z } from 'zod';
import path from 'node:path';

/** True when `child` resolves to `parent` or a directory beneath it. */
function isPathAtOrUnder(child: string, parent: string): boolean {
  const c = path.resolve(child);
  const p = path.resolve(parent);
  return c === p || c.startsWith(p + path.sep);
}

// CLOUD_DEV_BYPASS lets local dev/tests log in without real OAuth apps
// configured; it must never be settable in a way that survives into a real
// deploy, so callers treat it as boolean-string ("1"/"true") and default off.
const EnvSchema = z.object({
  PORT: z.coerce.number().int().positive().default(8787),
  // The address to listen on. Unset, or empty: all of them, which a host and a container need.
  LISTEN_HOST: z.string().trim().optional().transform((v) => v || undefined),
  SESSION_SECRET: z.string().min(16, 'SESSION_SECRET must be at least 16 characters'),
  // Where the SQLite DB + per-tenant uploads live. Defaults to ./data for local
  // dev; on Railway it's resolved to the attached persistent volume in loadEnv()
  // (see below) so data survives redeploys instead of sitting on the ephemeral
  // container filesystem.
  DATA_DIR: z.string().default('./data'),
  WEB_ORIGIN: z.string().default('http://localhost:5173'),
  OAUTH_REDIRECT_BASE_URL: z.string().default('http://localhost:8787'),
  GITHUB_CLIENT_ID: z.string().optional(),
  GITHUB_CLIENT_SECRET: z.string().optional(),
  GOOGLE_CLIENT_ID: z.string().optional(),
  GOOGLE_CLIENT_SECRET: z.string().optional(),
  // "Connect" broker — our OWN registered OAuth apps, per provider. The secret is
  // held here server-side and never shipped to the browser; when both halves are
  // set the matching connector becomes one-click OAuth instead of paste-a-token.
  // GitHub is the first: it has no Dynamic Client Registration, so a pre-registered
  // OAuth App is the only way to make it one-click. Unset → token-paste fallback.
  CONNECT_GITHUB_CLIENT_ID: z.string().optional(),
  CONNECT_GITHUB_CLIENT_SECRET: z.string().optional(),
  // Separate from Cascade login and the user's existing provider keys.
  CONNECT_GOOGLE_CLIENT_ID: z.string().optional(),
  CONNECT_GOOGLE_CLIENT_SECRET: z.string().optional(),
  CONNECT_GOOGLE_PICKER_KEY: z.string().optional(),
  CONNECT_GOOGLE_PROJECT_NUMBER: z.string().optional(),
  CONNECT_MICROSOFT_CLIENT_ID: z.string().optional(),
  CONNECT_MICROSOFT_CLIENT_SECRET: z.string().optional(),
  CONNECT_MICROSOFT_TENANT: z.string().optional(),
  CONNECT_GEMINI_CLIENT_ID: z.string().optional(),
  CONNECT_GEMINI_CLIENT_SECRET: z.string().optional(),
  CONNECT_GEMINI_PROJECT_ID: z.string().optional(),
  CONNECT_AZURE_OPENAI_CLIENT_ID: z.string().optional(),
  CONNECT_AZURE_OPENAI_CLIENT_SECRET: z.string().optional(),
  CONNECT_AZURE_OPENAI_TENANT: z.string().optional(),
  CONNECT_AZURE_OPENAI_RESOURCE: z.string().optional(),
  CONNECT_AZURE_OPENAI_DEPLOYMENT: z.string().optional(),
  // Read-only token for the desktop-download resolver's release lookup
  // (downloads.ts). Needs NO scopes — it reads a public release — and exists
  // only to move that call off the unauthenticated 60-per-hour-per-IP limit,
  // which on a shared host is shared with every other tenant on the same
  // egress IP. Unset is supported and means the old unauthenticated behaviour.
  // Not one of the OAuth pairs above: GitHub stopped accepting client
  // id/secret as API credentials in 2021, so those cannot serve here.
  GITHUB_API_TOKEN: z.string().optional(),
  CLOUD_DEV_BYPASS: z
    .string()
    .optional()
    .transform((v) => v === '1' || v === 'true'),
  // The browser relay: a user's own device serves their runs a browser, and the
  // server hosts none. Off by default while it is being built; with it off, the
  // endpoints do not exist at all (docs/design/byo-browser-and-routing-data.md).
  // Source C: a user may give their runs their own CDP endpoint (a wss:// connect URL
  // for Steel, Browserless or a Chrome). Off by default. The server dials only public
  // addresses, checked and pinned (user-endpoint.ts), unless BROWSER_ENDPOINTS_PRIVATE
  // is on, for a self-hosted server whose users' browsers are on its own network.
  BROWSER_ENDPOINTS: z
    .string()
    .optional()
    .transform((v) => v === '1' || v === 'true'),
  BROWSER_ENDPOINTS_PRIVATE: z
    .string()
    .optional()
    .transform((v) => v === '1' || v === 'true'),
  BROWSER_RELAY: z
    .string()
    .optional()
    .transform((v) => v === '1' || v === 'true'),
  // A folder on the user's own computer as a run's coding workspace, served by their
  // desktop app (docs/design/workspace-env.md). Off unless the operator turns it on:
  // with it off, none of its endpoints exist and a run can't ask for one.
  WORKSPACE_RELAY: z
    .string()
    .optional()
    .transform((v) => v === '1' || v === 'true'),
  // Hard per-run cost ceiling passed straight to Cascade's own budget guard
  // (src/core/router — maxCostPerRunUsd). A safety rail on the shared server
  // ahead of real per-plan entitlements (task #29).
  MAX_COST_PER_RUN_USD: z.coerce.number().positive().default(0.5),
  // Deployment policy boundary for hosted browser monetization. The open-source
  // default is self-hosted, so an operator providing their own browser backend
  // does not inherit Cascade Cloud's daily browser-session quota. Our managed
  // cascadeai.in service sets this to "hosted", which keeps the Free/Pro browser
  // entitlement even when its Steel backend is privately self-hosted.
  CASCADE_DEPLOYMENT_MODE: z.enum(['self-hosted', 'hosted']).default('self-hosted'),
  // Razorpay recurring subscriptions. All optional — billing is simply disabled
  // (the Upgrade page shows "not configured") until KEY_ID/KEY_SECRET/PLAN_ID
  // are set. WEBHOOK_SECRET verifies the /api/billing/webhook signature.
  RAZORPAY_KEY_ID: z.string().optional(),
  RAZORPAY_KEY_SECRET: z.string().optional(),
  RAZORPAY_WEBHOOK_SECRET: z.string().optional(),
  RAZORPAY_PLAN_ID: z.string().optional(),
  // Display-only price string for the Pro plan (actual price lives on the
  // Razorpay Plan). Shown on the Upgrade page.
  RAZORPAY_PRICE_LABEL: z.string().default('₹499 / month'),

  // ── Provider keys for the OpenAI-compatible API (SELF-HOST ONLY) ──
  // These are the operator's OWN provider credentials, and the only thing that
  // reads them is POST /v1/chat/completions — the socket path stays strictly
  // bring-your-own-key, with keys held in the browser and travelling with each
  // run request (see runs.ts).
  //
  // They are gated on the instance having a single account, because on a
  // multi-account instance "the operator's key" and "the caller" are different
  // people and every request would bill the operator. openai-compat.ts makes
  // that check explicitly and logs the outcome at boot. Names deliberately
  // match the CLI's own env-key discovery (src/config/index.ts) so one .env
  // serves both.
  ANTHROPIC_API_KEY: z.string().optional(),
  OPENAI_API_KEY: z.string().optional(),
  // The CLI accepts either spelling for Gemini; GEMINI_API_KEY wins.
  GEMINI_API_KEY: z.string().optional(),
  GOOGLE_API_KEY: z.string().optional(),
  AZURE_OPENAI_KEY: z.string().optional(),
  AZURE_OPENAI_ENDPOINT: z.string().optional(),
  AZURE_OPENAI_DEPLOYMENT: z.string().optional(),
  AZURE_OPENAI_API_VERSION: z.string().optional(),
  OPENAI_COMPATIBLE_BASE_URL: z.string().optional(),
  OPENAI_COMPATIBLE_API_KEY: z.string().optional(),
  OPENAI_COMPATIBLE_MODEL: z.string().optional(),
  OLLAMA_BASE_URL: z.string().optional(),

  // ── Remote browser (OPERATOR-CONFIGURED, off by default) ──
  // Where a hosted run gets a browser from. There is no per-user setting and
  // no field on the run payload, deliberately: the value is a URL the SERVER
  // connects to, so accepting it from a request body would hand every caller a
  // fetch from inside the deployment's network — the exact SSRF the whole
  // remote-browser design exists to avoid (see src/browser/remote/provider.ts).
  // The operator sets it once, for their own deployment, and it applies to
  // every run on it.
  //
  // Unset — the default — means hosted runs have no browser at all and the
  // tool is never registered. That is why there is no "off" switch: the
  // capability does not exist until an endpoint is supplied.
  //   cdp   — a browser you run (Browserless, a self-hosted Chrome, anything
  //           that speaks CDP). REMOTE_BROWSER_URL must be ws:// or wss://.
  //   steel — a Steel deployment. REMOTE_BROWSER_URL is the API base and
  //           defaults to Steel's hosted API; REMOTE_BROWSER_API_KEY is its key.
  REMOTE_BROWSER_PROVIDER: z.enum(['cdp', 'steel']).optional(),
  // The switch that retires the hosted browser (stage 4 of
  // docs/design/byo-browser-and-routing-data.md): `off` and every run's browser is
  // the user's own, through the browser relay. REMOTE_BROWSER_* are then ignored,
  // and the daily browser-session allowance, which rationed hosted sessions, goes
  // with them. On by default, so a deployment's hosted browser keeps working until
  // its operator turns it off.
  // A run can work in a sandbox in the user's own browser tab (Python in WebAssembly,
  // cloud/web/src/sandbox). On unless this says off: the server hosts nothing for it.
  // Accounts given Pro without a subscription: a comma- or space-separated list of
  // `github:<numeric GitHub user id>`, `google:<Google account id>`, or Cascade user ids.
  // The stored (billed) plan is left as it is, so removing an entry ends it at once.
  COMPLIMENTARY_PRO: z.string().optional(),
  // Turns on "provider keys for apps" (Settings → Connected apps): a user may
  // save provider keys for outside apps' /v1 runs, encrypted with a key derived
  // from this. At least 32 characters, and kept apart from SESSION_SECRET so a
  // leaked session secret alone can't read them. Unset: the feature is off.
  APP_PROVIDER_KEYS_SECRET: z.preprocess(
    (v) => (typeof v === 'string' && v.trim() === '' ? undefined : v),
    z.string().min(32, 'APP_PROVIDER_KEYS_SECRET must be at least 32 characters').optional(),
  ),
  // "Continue with GitHub Copilot": a GitHub App of this server's own, with the redirect
  // <OAUTH_REDIRECT_BASE_URL>/auth/copilot/callback. Needs APP_PROVIDER_KEYS_SECRET as well,
  // which what GitHub gives is encrypted with. Any of the three unset: the feature is off.
  // Optional registered public OAuth app instead of automatic client discovery.
  HUGGINGFACE_CLIENT_ID: z.string().trim().optional(),
  GITHUB_COPILOT_CLIENT_ID: z.string().trim().optional(),
  GITHUB_COPILOT_CLIENT_SECRET: z.string().trim().optional(),
  // Where GitHub's kit for it is kept, some 450 MB while it is fetched and 275 MB after. Default: the
  // system's temporary folder. Not on the disk of the database, unless that has room to spare.
  COPILOT_KIT_DIR: z.string().trim().optional(),
  // How many runs a Pro account may have going at once (default 3). A whole number, 1 to 20.
  PRO_MAX_CONCURRENT_RUNS: z.preprocess(
    (v) => (typeof v === 'string' && v.trim() === '' ? undefined : v),
    z.coerce.number().int().min(1).max(20).optional(),
  ),
  BROWSER_SANDBOX: z
    .string()
    .optional()
    .transform((v) => !['0', 'false', 'off', 'no'].includes((v ?? '').trim().toLowerCase())),
  // Each sandbox on its own switch, under BROWSER_SANDBOX: off turns only that one off.
  PYTHON_SANDBOX: z
    .string()
    .optional()
    .transform((v) => !['0', 'false', 'off', 'no'].includes((v ?? '').trim().toLowerCase())),
  // What runs once left on disk (see old-run-records.ts): counted, or deleted, as the
  // server starts. Unset, they are left alone.
  OLD_RUN_RECORDS: z.preprocess((v) => (v === '' ? undefined : v), z.enum(['count', 'delete']).optional()),
  LINUX_SANDBOX: z
    .string()
    .optional()
    .transform((v) => !['0', 'false', 'off', 'no'].includes((v ?? '').trim().toLowerCase())),
  // The origin of the page Python runs in: a separate site from WEB_ORIGIN, served by this
  // server when requests arrive for its host (runner.ts). Python is off without a usable one.
  PYTHON_SANDBOX_ORIGIN: z.string().optional(),
  HOSTED_BROWSER: z
    .string()
    .optional()
    .transform((v) => !['0', 'false', 'off', 'no'].includes((v ?? '').trim().toLowerCase())),
  // TRIMMED, so a value that is only whitespace becomes empty and is then
  // dropped by `remoteBrowserControls` as absent.
  //
  // Both of these arrive from a deployment's environment, where a trailing
  // space survives a copy-paste, a here-doc or a dashboard field without ever
  // being visible. Untrimmed, each produced its own inert control:
  //
  //   - a blank API KEY is truthy, so the hosted gate read the provider as
  //     authenticated, advertised the browser, and sent whitespace as
  //     `steel-api-key` for the request to be refused;
  //   - a padded URL parses (the URL parser ignores surrounding spaces) but is
  //     concatenated raw, so `${base}${path}` became `https://host /v1/sessions`.
  //
  // Normalised HERE, at the one boundary the operator's value enters, rather
  // than at each place that reads it. The gate and the provider then agree
  // about what was configured, which is the point: they disagreed before.
  REMOTE_BROWSER_URL: z.string().trim().optional(),
  REMOTE_BROWSER_API_KEY: z.string().trim().optional(),
  // Advanced CDP handshake workaround for direct Chromium/self-hosted proxies
  // that forward the incoming Host header unchanged. Chromium rejects DNS names
  // on its DevTools endpoint; "localhost" is explicitly accepted. Keep this
  // deliberately narrow rather than allowing arbitrary header injection.
  REMOTE_BROWSER_CDP_HOST_HEADER: z.literal('localhost').optional(),
  // Concurrent sessions across the whole deployment. One by default and
  // deliberately so: every session is billed, and a wave of workers each
  // opening their own is a cost the operator did not choose. A bare CDP
  // endpoint is capped at 1 whatever this says — that endpoint IS one browser,
  // so a second "session" would be the same page.
  REMOTE_BROWSER_MAX_SESSIONS: z.coerce.number().int().min(1).max(16).default(1),
  // What the browser shows the model of a page — the SDK's tools.browserVision.
  //   off    — page text and CSS selectors only.
  //   list   — (unset means this) a list of the page's controls, each with a ref.
  //   image  — the list, plus a screenshot for models that can see images.
  //   marked — the list, plus a screenshot with each ref drawn on it.
  // `image` and `marked` cost tokens on every browsing step for a vision
  // model; they are opt-in until a side-by-side test shows they pay.
  REMOTE_BROWSER_VISION: z.enum(['off', 'list', 'image', 'marked']).optional(),
});

export type CloudEnv = z.infer<typeof EnvSchema>;

/**
 * True when DATA_DIR resolved to a Railway persistent volume — i.e. the
 * operator didn't pin DATA_DIR themselves and a volume is mounted. Used only
 * for the boot diagnostic; persistence itself is just "is DATA_DIR on durable
 * storage", which the operator owns.
 */
export let dataDirIsRailwayVolume = false;

export function loadEnv(source: NodeJS.ProcessEnv = process.env): CloudEnv {
  // Railway mounts an attached persistent volume and injects its path as
  // RAILWAY_VOLUME_MOUNT_PATH. If the operator hasn't set DATA_DIR explicitly,
  // default it to that volume so the SQLite DB + tenant uploads persist across
  // redeploys. Without this, DATA_DIR falls back to ./data on the ephemeral
  // container filesystem and every deploy starts from an empty database — which
  // is exactly the "all my users vanished after redeploy" symptom. An explicit
  // DATA_DIR always wins; local dev (no volume) is unchanged.
  const volume = source.RAILWAY_VOLUME_MOUNT_PATH;
  const resolved: NodeJS.ProcessEnv = { ...source };
  if (!resolved.DATA_DIR && volume) {
    resolved.DATA_DIR = volume;
  }
  // Persistent when the resolved DATA_DIR actually lives on the mounted volume —
  // whether we defaulted to it OR the operator explicitly pointed DATA_DIR at
  // the mount path (e.g. DATA_DIR=/data with the volume mounted at /data). The
  // earlier check only credited the auto-default, so an explicit-but-correct
  // DATA_DIR still tripped the "not a volume" warning even though data was
  // persisting fine.
  dataDirIsRailwayVolume = !!volume && !!resolved.DATA_DIR && isPathAtOrUnder(resolved.DATA_DIR, volume);

  const parsed = EnvSchema.safeParse(resolved);
  if (!parsed.success) {
    throw new Error(`Invalid cloud server environment:\n${parsed.error.issues.map((i) => `  - ${i.path.join('.')}: ${i.message}`).join('\n')}`);
  }
  return parsed.data;
}
