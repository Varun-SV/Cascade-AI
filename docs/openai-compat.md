# OpenAI-compatible API (`/v1`)

Design + security only. Internal — not served publicly (the user-facing copy
lives in `cloud/web/src/docs/content`, which is what `/docs` renders).

`POST /v1/chat/completions` and `GET /v1/models` let an existing OpenAI SDK
client point `base_url` at a Cascade instance and get an orchestrated run.
Implementation: `cloud/server/src/openai-compat.ts`.

---

## 1. Why this is an adapter, not a second pipeline

The endpoint calls `runChatTurn` — the same function `chat:run` calls. Two
changes made that possible, both in `cloud/server/src/runs.ts`:

**`ChatRunDeps.socket` is `RunSocket`, not `Socket`.** All 18 socket uses in the
run pipeline are a fire-and-forget `emit` plus a pair of `on`/`off` for the
client's answers. Naming that structurally lets `HttpRunSink` stand in. A real
socket.io `Socket` satisfies the interface unchanged, so the web path is
untouched.

> `on`/`off` are typed `(...args: any[]) => void` deliberately. socket.io
> declares them as function-valued **properties**, not methods, so
> `strictFunctionTypes` checks them contravariantly and only `any` is assignable
> in both directions. A narrower parameter type makes `Socket` stop satisfying
> `RunSocket`, which defeats the point.

**`ChatRunDeps.interactive`.** Default `true`. The HTTP path passes `false`.

## 2. The interactive gates, and why `interactive: false` is the whole design

`src/core/cascade.ts` returns each gate's unattended default the moment nothing
is listening:

| gate | no-listener default | timeout WITH a listener |
|---|---|---|
| `escalation:decision-required` | `{ action: 'skip', automatic: true }` | 5 min → `timeout` |
| `context:approval-required` | `true` (proceed) | 120 s → proceed |
| `plan:approval-required` | `{ approved: true }` | 120 s → proceed |
| `mcp:approval-required` | `false` (reject) | 30 s → reject, unless the listener calls the event's `keepWaiting()` |

So an unattended caller does **not** need a new "autonomous mode" flag. It needs
to **not attach the listeners** — the SDK already spells "nobody is watching" as
`listenerCount(...) === 0`.

The failure this avoids is specific and invisible in normal use. `runs.ts`
previously attached those listeners unconditionally. An HTTP caller has no way
to send `escalation:decide`, so a run that escalated would park for the full
`ESCALATION_DECISION_TIMEOUT_MS` (5 minutes, `cascade.ts:35`) holding the
connection open, and then resolve as `timeout` — strictly worse than the `skip`
it gets for free with no listener at all. It only fires when a worker actually
escalates, which is why `openai-compat.test.ts` asserts the listener counts
directly rather than waiting to notice.

`interactive: false` skips **all four** gate listeners, including
`plan:approval-required` (which resolves inline and was already safe). Uniform
rule: unattended runs attach no gate listeners. `stream:token`, `tier:status`
and `log` are not gates and stay attached — without them the endpoint could not
stream at all.

The socket path keeps every gate interactive. The web UI depends on it.

## 3. `model` is a routing mode

| `model` | payload |
|---|---|
| `cascade` | `routingMode: 'auto'` |
| `cascade-fast` | `fastAnswer: true` |
| `cascade-quality` | `routingMode: 'quality'` |

Anything else → **404 `model_not_found`** in OpenAI's error envelope.

Not a fallback to `auto`: a request that asked for `gpt-4o` and silently got a
full orchestration has been billed for something it never asked for and has no
way to tell. An OpenAI SDK client already knows how to handle that 404.

`GET /v1/models` serves the same three so clients can discover them. The
response's `model` field echoes the routing mode the caller asked for, so the
model that *actually* served the run is reported in the `cascade` extension
block instead.

### Cascade's own settings

`cascade` in the body (the OpenAI SDK's `extra_body`) takes settings of the website for this
one run, each optional and within the website's bounds:

| field | values |
|---|---|
| `thinking` | `auto`, `off`, `low`, `medium`, `high` |
| `prefer` | `balanced`, `quality` or `cost`: what counts most when Cascade picks a model. For the model `cascade`; the other two are a choice of their own |
| `models` | `{ "plan": …, "manage": …, "work": … }`, each a model as `provider:model`, for whoever plans, leads a part, or does the work. What is left out, or `auto`, is picked by Cascade. `cascade-fast` uses `manage`. A model that can't be had gives the error code `model_unavailable` |
| `skills` | `auto`: the run picks a skill for each of its agents where one fits, with one small extra call |
| `max_cost_usd` | 0.05 to 25. With the keys a user saved for apps it can only lower the server's limit |
| `max_cost_per_day_usd` | 0.05 to 1000. All runs of the account of today (UTC) together: a run gets what is left, and with nothing left none starts (`daily_budget_reached`) |
| `max_tokens_per_run` | 1,000 to 2,000,000, over all agents |
| `web_search` | `false` leaves the web out. Together with `workspace` it is out unless this is `true` |
| `web_search_service` | `{ "tavily_key": … }`, `{ "brave_key": … }` or `{ "searxng_url": … }`: search there |
| `extended_context` | `true` shortens an input that is over the model's window, where it would fail. The answer's `cascade` object then has `input`: `shortened`, or `partial` if part of it was not read at all |
| `workspace` | `true`: the app has a project open that the run may read (below) |

An unknown field is a 400, not ignored: nobody should believe in a limit that is not there.

### A project that the app has open

With `cascade: { workspace: true }`, `stream: true` and the header `X-Cascade-Activity: 1`, the
agents can look into a project that the app has open. The VS Code extension does this. What they
ask goes out in the stream, and the app answers each with a request of its own:

| direction | what |
|---|---|
| stream | `cascade: { workspace: { key, open: true } }`, once: the run is there |
| `POST /v1/workspace` | `{ key, frame: { v: 1, t: "ready", label, tools } }` within 20 seconds, or the run ends with `workspace_unavailable` |
| stream | `{ key, frame }`, with `frame` as text: `{ v: 1, t: "call", id, tool, input }`, or `t: "cancel"` with the `id` of a call |
| `POST /v1/workspace` | `{ key, frame: { v: 1, t: "result", id, ok: true, output } }`, or `ok: false` with an `error` |
| stream | `{ key, closed: true }`: the run needs it no more |

The frames are those of `src/workspace/protocol.ts`. What holds here:

- **Reading only:** `file_list`, `file_read`, `glob` and `grep`. Another tool that an app offers is left out.
- An answer counts from the account and the app that started the run, for as long as that goes on. For
  anybody else the key does not exist (404).
- **The app decides what may be read, and has to ask its user first.** The server doesn't ask, and logs none of it.
- The web is off, as a search takes words to a search service, and they could be the user's code. An app
  that has asked its user can send `web_search: true`. `web_fetch`, the picture tools and connectors stay
  off even then: an instruction in a file could otherwise have the agents put the code into an address.
- `cascade-fast` uses no tools, so it is refused together with `workspace`.
- `/v1/workspace` has a rate limit of its own (1,200 a minute), as it starts nothing.

## 4. Provider credentials — the self-host gate

Resolution order, per request:

1. A `providers` array on the request body (the OpenAI SDK's `extra_body`),
   validated by the **same Zod schema** `chat:run` uses. An API run can never
   construct a payload a socket run could not.
2. The operator's environment keys — **only when the instance has ≤ 1 account**.
3. Otherwise a 400 `no_provider_keys` naming the way out.

Rule (2) is the security-relevant one. On a single-account self-host the
operator and the caller are the same person, so their own keys are the obvious
source. The moment a second account exists, "the operator's key" pays for
someone else's runs with no per-user accounting and no way for the operator to
see it happening — so it stops, automatically and immediately. A multi-tenant
instance keeps the product's bring-your-own-key model: keys live in the caller's
browser (or on the request) and never on the server.

Evaluated **per request**, not cached: an instance that grows a second user must
stop spending the operator's keys at once, not at the next restart. The outcome
is logged once at boot (`describeProviderPolicy`) so the gate is visible rather
than inferred.

Env variable names match the CLI's own key discovery (`src/config/index.ts`) so
one `.env` serves both. At most one provider per type, which caps the list at 7
— exactly the bound `ChatRunPayloadSchema.providers` enforces.

## 5. Auth

The API key is the **native access token** the desktop/CLI flow already mints
(`auth/session.ts` → `createNativeAccessToken`). No new key system.

`requireApiKey` duplicates what `sessionMiddleware` does — same `bearerToken` +
`verifySessionToken` — for one reason: to answer in OpenAI's error envelope
(`401 invalid_api_key`), which is what an OpenAI SDK client parses. It does not
introduce a second way to authenticate.

Native access tokens are short-lived (1 h) by design, renewed with the refresh
token. `/v1` is for server-side clients: the app's CORS policy pins credentialed
requests to `WEB_ORIGIN` and does not allow the `Authorization` header
cross-origin, so a browser-side SDK is deliberately not served.

## 6. Streaming and the output reconciliation

Live deltas come from `stream:token` events with `primary: true` — the presenter
tier, i.e. the user-facing answer. Background workers interleave and are
dropped; a test asserts a non-primary token never reaches the wire.

But `result.output` is what the run returned and what was persisted, and the two
are only guaranteed equal when nothing post-processed the text. So the stream is
**reconciled** at the end (`reconcileStream`) rather than trusted:

| outcome | meaning | how the stream ends |
|---|---|---|
| `complete` | the deltas already are the answer | terminal `stop` frame |
| `append` | the answer *extends* what streamed, or has pictures and charts put back between its paragraphs | remainder (the pictures and charts, under the text), then `stop` |
| `diverged` | bytes were sent that are not a prefix of the answer | **error frame, no `stop`** |

`diverged` deliberately does **not** append a correction. SSE has no operation
that retracts bytes already emitted: for `streamed = "Hello there"` and
`output = "Hello world."`, appending from the common prefix makes a normal SDK
client assemble `"Hello thereworld."` and then read `finish_reason: "stop"` —
corrupted output reported as success, which is worse than a visible failure.
Instead the stream terminates with an OpenAI-shaped error frame (`code:
"stream_reconciliation_failed"`), which both official SDKs raise on, and the
server logs it. Callers who need a guaranteed answer retry without `stream`.

An answer that was corrected after its check is such a case: Cascade's own clients
are told with `stream:replace` what takes the place of the text on screen, and an
ordinary SSE client can't be. One that sends `X-Cascade-Activity: 1` can: it gets a
frame with an empty delta and `cascade.replace`, the whole answer to put in the
place of what streamed, and then the terminal `stop` frame.

Such a client is also not sent a model's thinking as if it were the answer. The
`<think>` block that a reply opens with is left out, in each reply of a run. A model
on a server of your own, or behind a gateway (`openai-compatible`, `ollama`,
`openrouter`), can begin inside its thinking, with only the closing tag to show for
it. Its text is held back until it is clear which it is. An answer that never shows
it comes in one piece at the end.

While the agents are at work and there is nothing to say yet, a comment (`: working`)
goes out every 15 seconds, so that nothing on the way takes the run for a dead
connection. Readers of event streams leave comments out.

The choices-less **usage frame is opt-in**, gated on
`stream_options.include_usage === true`, exactly as the streaming shape defines
it. It is the one frame without a `choices[0]`, so forcing it into an ordinary
stream throws in any client that indexes `chunk.choices[0]` in its loop — a
client that never asked for it has every reason to consider that safe.
`stream_options` is validated (object, boolean field, stream-only) rather than
ignored.

Cost is still on **every** stream: the `cascade` extension rides the terminal
`stop` frame, which does have a `choices[0]`, so it costs no compatibility.
Token counts follow the OpenAI opt-in.

## 7. Scope boundaries (v1)

- **No tool/function-calling passthrough.** Cascade's tools run server-side.
  `tools`, `functions`, `tool_choice`, `function_call` and `role: 'tool'`
  messages are rejected.
- **No `n`, `logprobs`, `presence_penalty`, `top_p`, `stop`, `seed`,
  `response_format`, `logit_bias`.** Rejected explicitly rather than ignored —
  silently dropping `n: 3` returns a response that looks successful and is
  wrong. The **no-op default** of each (`n: 1`, `top_p: 1`, penalties at `0`)
  passes through untouched: that is a wrapper filling in fields, not a request.
- **`temperature` / `max_tokens`** DO have an honest home — the per-tier
  generation knobs (`tierParams`) — applied uniformly across tiers, since one
  OpenAI-shaped value carries no per-tier intent.
- **Text only.** Images and documents go through `POST /api/uploads`; a
  non-text content part is rejected with that pointer.

## 8. Conversation state

An OpenAI client is stateless and resends its whole `messages` array each turn.
Prior turns ride the payload as `ChatRunPayload.seedHistory` and are written by
`runChatTurn`, so history reaches the run through the same tree walk the web
path uses and the transcript shows up in the user's own chat list. A stateless
client therefore gets one conversation per request — the honest reading of a
stateless protocol, not a bug.

**Seeding lives inside the payload, not in the route, and that placement is the
point.** `runChatTurn` runs `checkDailyLimit` + `beginRun` *before* calling
`runChatTurnInner`, so nothing is persisted for a request the entitlements
refuse. Importing in the route put the whole transcript on disk and then
returned 429 — repeatable at will, unmetered, and invisible until storage filled
up. `seedConversation` re-reads the conversation after the import because
`importConversation` returns the row it captured *before* appending the
messages, so its `activeLeafId` is still null; using the stale row would start a
second root branch and drop the seeded history from the run's context entirely.

`system` / `developer` turns land in the new `ChatRunPayload.systemPrompt`,
which composes with a selected skill preset. They are **not** folded into
`prompt`: routing reads the bare user text (`routingPrompt`), and a prepended
system preamble there makes even "hi" classify as Complex.

## 9. Entitlements

Unchanged and shared with the socket path — `checkDailyLimit`, `beginRun`
concurrency, the per-run cost cap. A refusal is mapped to `429 rate_limit_error`
rather than a flat 500, because it is the caller's to retry. `/v1` also carries
its own 60/min limiter, matching `/api`; the entitlement caps are the real
guard.

A client hanging up aborts the run (`res.on('close')` → `AbortController`),
exactly as a socket disconnect does — otherwise it keeps spending on an answer
nobody will read.
