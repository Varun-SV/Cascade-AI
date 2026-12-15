import type { DocPage } from './types.js';
import { code, h2, h3, note, ol, p, table, ul, warn } from './dsl.js';

export const SIGN_IN_WITH_CASCADE: DocPage = {
  slug: 'sign-in-with-cascade',
  section: 'getting-started',
  title: 'Sign in with Cascade',
  summary: 'For app developers: let people connect your app to their Cascade account with a sign-in, instead of pasting a key.',
  blocks: [
    p('An app that speaks the OpenAI API can let its users connect their Cascade account with a **Sign in with Cascade** button. The user signs in to Cascade, sees what your app is asking for, and allows it. Your app gets tokens for Cascade\'s OpenAI-compatible API (`/v1`) and calls it as that user, on their plan. Nobody copies or pastes a key.'),
    p('It is standard OAuth 2.0: the authorization code flow with PKCE, for public clients. Any OAuth library that supports PKCE and dynamic client registration works.'),

    h2('What a token can do'),
    ul(
      'Call `GET /v1/models` and `POST /v1/chat/completions` as the user. Each call is a run on their plan, with its daily and concurrency limits.',
      'Use the provider keys the user saved for apps in **Settings → Connected apps**, when they saved any. Otherwise a request must carry its own `providers`, as with an API key (see [Use Cascade from other apps](/docs/other-apps#provider-keys)).',
    ),
    p('It can\'t read the user\'s chats, memories or files, use their connectors (MCP servers) or own skills, or reach any other part of the account. A run your app starts leaves those out. The only scope is `v1`.'),

    h2('Endpoints'),
    p('Everything is listed at `/.well-known/oauth-authorization-server` (RFC 8414). On the hosted site:'),
    table(
      ['What', 'Where'],
      ['Discovery', '`https://cascadeai.in/.well-known/oauth-authorization-server`'],
      ['Register your app', '`POST https://cascadeai.in/oauth/register`'],
      ['Send the user to', '`https://cascadeai.in/oauth/authorize`'],
      ['Tokens', '`POST https://cascadeai.in/oauth/token`'],
      ['Revoke', '`POST https://cascadeai.in/oauth/revoke`'],
      ['The API', '`https://cascadeai.in/v1`'],
    ),
    p('A self-hosted server serves the same paths at its own address.'),

    h2('1. Register your app'),
    p('Register once (RFC 7591). Give your app\'s name and every address a sign-in may return to. There is no client secret: your app is a public client and proves itself with PKCE on each sign-in.'),
    code(`curl -s https://cascadeai.in/oauth/register \\
  -H 'Content-Type: application/json' \\
  -d '{"client_name": "My App", "redirect_uris": ["https://myapp.example/oauth/cascade/callback"]}'`),
    p('The answer includes your `client_id`. Keep it in your app\'s configuration.'),
    ul(
      'Return addresses must be `https`, or `http` on `127.0.0.1`, `[::1]` or `localhost` for a desktop app. No fragments. Up to five.',
      'A sign-in must return to one of them exactly. A loopback address may use any port, so a desktop app can listen on whatever port is free.',
      'An app nobody has signed in to within 30 days is forgotten; register again if that happens.',
    ),

    h2('2. Send the user to sign in'),
    p('Make a fresh PKCE verifier (43 to 128 random URL-safe characters) and its S256 challenge, and a `state` value, then send the user to:'),
    code(`https://cascadeai.in/oauth/authorize
  ?response_type=code
  &client_id=<your client_id>
  &redirect_uri=https%3A%2F%2Fmyapp.example%2Foauth%2Fcascade%2Fcallback
  &scope=v1
  &state=<random>
  &code_challenge=<base64url(SHA-256(verifier))>
  &code_challenge_method=S256`, 'text'),
    p('The user signs in to Cascade if they need to, then sees your app\'s name, the host it returns to, and what it can and can\'t do. They choose **Allow** or **Cancel**.'),
    ul(
      '**Allowed:** Cascade sends them to your `redirect_uri` with `code` and your `state`.',
      '**Cancelled:** it sends `error=access_denied` and your `state`.',
      '**A bad request** (no PKCE, another scope) comes back as `error=invalid_request` or `invalid_scope`. A `redirect_uri` you did not register never gets a redirect: the user sees an error on Cascade instead.',
    ),
    warn('Check that `state` matches the one you sent before using the code.'),

    h2('3. Trade the code for tokens'),
    p('Within a minute, from your server:'),
    code(`curl -s https://cascadeai.in/oauth/token \\
  -d grant_type=authorization_code \\
  -d code=<code> \\
  -d client_id=<your client_id> \\
  -d redirect_uri=https://myapp.example/oauth/cascade/callback \\
  -d code_verifier=<verifier>`),
    code(`{
  "access_token": "cat_…",
  "token_type": "Bearer",
  "expires_in": 3600,
  "refresh_token": "crt_…",
  "scope": "v1"
}`, 'json'),
    p('A code works once. A wrong verifier, another app\'s `client_id` or another `redirect_uri` fails with `invalid_grant` and spends the code.'),

    h2('4. Call the API'),
    p('Use the access token as the API key with any OpenAI SDK:'),
    code(`from openai import OpenAI

client = OpenAI(api_key=access_token, base_url="https://cascadeai.in/v1")
reply = client.chat.completions.create(
    model="cascade",
    messages=[{"role": "user", "content": "Hello"}],
)`, 'python'),
    p('Model names, supported parameters and errors are in [OpenAI-compatible API](/docs/openai-api).'),

    h2('5. Refresh, and revoke'),
    p('An access token lasts an hour. Before it runs out, trade the refresh token for a new pair:'),
    code(`curl -s https://cascadeai.in/oauth/token \\
  -d grant_type=refresh_token \\
  -d refresh_token=<refresh token> \\
  -d client_id=<your client_id>`),
    ul(
      'A refresh token lasts 60 days and works **once**: always store the new one you get back.',
      'Using a refresh token a second time signs your app out for that user: Cascade takes it as a sign that someone copied it. The user then signs in again.',
      'When the user signs out of your app, revoke either token (RFC 7009) to end its access: `curl -s https://cascadeai.in/oauth/revoke -d token=<token>`.',
    ),
    p('A user can also remove your app any time in **Settings → Connected apps → Apps you signed in to**. Its tokens stop working at once and a refresh fails with `invalid_grant`, so send the user through sign-in again.'),

    h3('Errors from the token endpoint'),
    table(
      ['`error`', 'Meaning'],
      ['`invalid_grant`', 'The code or refresh token is unknown, used, expired or revoked, or does not match your app, address or verifier. Sign the user in again.'],
      ['`unsupported_grant_type`', 'Only `authorization_code` and `refresh_token` are supported.'],
      ['`invalid_redirect_uri`, `invalid_client_metadata`', 'From registration: check the return addresses and that you asked for no client secret.'],
    ),

    h2('For people using an app'),
    ol(
      'In the app, choose **Sign in with Cascade**.',
      'Sign in to Cascade if asked, check the address it says you will go back to, and choose **Allow**.',
      'To let its runs use your provider keys on cascadeai.in, save them for apps in **Settings → Connected apps**.',
    ),
    note('The name on the consent page is what the app calls itself; Cascade can\'t check it. The address is where you will really go back to, so allow only apps you trust at that address.'),
  ],
};
