'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { NetworkError, log, networkEnv, reachable } = require('../network');

const url = 'https://cascadeai.in/oauth/register';
const failed = cause => Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error(cause.message || ''), cause) });
const from = (send, options, note) => reachable(send, note)(url, options).then(() => assert.fail('it should not work'), err => err);

test('what is in the way on a company network is told apart', async () => {
  // As Node 22 and Electron give them.
  for (const [error, says, begun] of [
    [failed({ code: 'DEPTH_ZERO_SELF_SIGNED_CERT', message: 'self-signed certificate' }), /does not trust the certificate.*\(DEPTH_ZERO_SELF_SIGNED_CERT\)/],
    [failed({ code: 'UNABLE_TO_GET_ISSUER_CERT_LOCALLY', message: 'unable to get local issuer certificate' }), /does not trust the certificate.*\(UNABLE_TO_GET_ISSUER_CERT_LOCALLY\)/],
    [new Error('net::ERR_CERT_AUTHORITY_INVALID'), /does not trust the certificate.*\(ERR_CERT_AUTHORITY_INVALID\)/],
    [failed({ message: 'unexpected redirect' }), /sent VS Code to another page/],
    [failed({ code: 0, message: 'Request was cancelled.' }), /proxy did not let VS Code through/],
    [new Error('net::ERR_TUNNEL_CONNECTION_FAILED'), /proxy did not let VS Code through.*\(ERR_TUNNEL_CONNECTION_FAILED\)/],
    [failed({ code: 'ENOTFOUND', message: 'getaddrinfo ENOTFOUND cascadeai.in' }), /could not find cascadeai\.in \(ENOTFOUND\)/],
    [failed({ code: 'UND_ERR_SOCKET', message: 'other side closed' }), /was cut off \(UND_ERR_SOCKET\)/, true],
    [failed({ code: 'UND_ERR_CONNECT_TIMEOUT', message: 'Connect Timeout Error' }), /did not answer in time \(UND_ERR_CONNECT_TIMEOUT\)/, true],
    [new DOMException('The operation was aborted due to timeout', 'TimeoutError'), /did not answer in time/, true],
    [failed({ errors: [Object.assign(new Error('connect ECONNREFUSED 10.0.0.1:443'), { code: 'ECONNREFUSED' })] }), /could not reach cascadeai\.in \(ECONNREFUSED\)/],
  ]) {
    const err = await from(async () => { throw error; });
    assert.ok(err instanceof NetworkError);
    assert.match(err.message, says);
    assert.match(err.message, /Http: Electron Fetch/);
    assert.equal(err.begun, !!begun, err.message);
  }
});

test('a page in place of an answer is not taken for one, and a stop stays a stop', async () => {
  const page = status => async () => new Response('<html>Blocked by policy', { status, headers: { 'Content-Type': 'text/html; charset=utf-8' } });
  for (const status of [200, 403]) assert.match((await from(page(status))).message, new RegExp('web page came back.*HTTP ' + status));
  assert.equal((await reachable(page(502))(url)).status, 502);
  assert.equal((await reachable(async () => Response.json({ error: 'invalid_grant' }, { status: 400 }))(url)).status, 400);
  const stop = AbortSignal.abort();
  const stopped = await from(async () => { throw stop.reason; }, { signal: stop }, () => assert.fail('it is no trouble'));
  assert.equal(stopped, stop.reason);
});

test('the log says what was tried and what is known of it, and holds nobody\'s words, names or addresses', async () => {
  const lines = [];
  const http = { proxy: 'http://me:hunter2@proxy.corp:8080', electronFetch: false, proxySupport: 'PRIVATE-VALUE' };
  const kept = log({ version: '1.200.0', window: { createOutputChannel: () => ({ appendLine: text => lines.push(text) }) },
    workspace: { getConfiguration: () => ({ inspect: name => ({ globalValue: http[name] }) }) } }, '1.8.1');
  const tried = async (at, error) => { await reachable(async () => { throw error; }, kept.failed)(at, { body: 'code=PRIVATE-BODY' }).catch(() => {}); return lines.at(-1); };
  const words = 'connecting to proxy.corp:8080 as me:hunter2 with 9f8e7d6c5b4a opaque OPAQUE_KEY_VALUE for /tenant-42/route';
  assert.match(await tried(url, failed({ code: 'SELF_SIGNED_CERT_IN_CHAIN', message: words })), /Sign-in, first step: certificate, SELF_SIGNED_CERT_IN_CHAIN, TypeError < Error$/);
  assert.match(await tried('https://llm.inner.example/tenant-42/route/models', failed({ code: 'OPAQUE_KEY_VALUE', message: words })), /Checking a provider key: \w+, TypeError < Error$/);
  await reachable(async () => new Response('<html>PRIVATE-BODY', { status: 403, headers: { 'Content-Type': 'text/html' } }), kept.failed)('https://cascadeai.in/v1/chat/completions').catch(() => {});
  assert.match(lines.at(-1), /A message to cascadeai\.in: web page, HTTP 403$/);
  kept.failed('An action', Object.assign(new Error(words), { name: 'PRIVATE-NAME' }));
  assert.match(lines.at(-1), /An action: other error$/);
  assert.match(lines[0], /VS Code 1\.200\.0.*http\.electronFetch: false, http\.proxySupport: other.*http\.proxy: set/);
  assert.doesNotMatch(lines.join('\n'), /proxy\.corp|8080|hunter2|me:|9f8e7d6c5b4a|OPAQUE|opaque|tenant-42|route|inner\.example|PRIVATE/);
  // Nor does a message on the screen take a word for a code that is none.
  assert.doesNotMatch((await from(async () => { throw failed({ code: 'OPAQUE_KEY_VALUE', message: words }); })).message, /OPAQUE|hunter2|proxy\.corp/);
});

test('the program here gets the way out that VS Code has, from the user\'s own settings', () => {
  const settings = (globalValue, workspaceValue = {}) => ({ getConfiguration: () => ({ inspect: name => ({ globalValue: globalValue[name], workspaceValue: workspaceValue[name] }) }) });
  const corp = { proxy: 'http://proxy.corp:8080', noProxy: ['localhost', '.corp'] };
  assert.deepEqual(networkEnv(settings(corp), {}), { HTTPS_PROXY: corp.proxy, HTTP_PROXY: corp.proxy, NO_PROXY: 'localhost,.corp', NODE_USE_SYSTEM_CA: '1' });
  // What the environment says stays, in whichever case Windows writes it.
  assert.deepEqual(networkEnv(settings(corp), { Https_Proxy: 'http://other:1', NODE_USE_SYSTEM_CA: '0' }), {});
  assert.deepEqual(networkEnv(settings({ ...corp, proxySupport: 'off', systemCertificates: false }), {}), {});
  // A project cannot send it through a proxy of its own.
  assert.deepEqual(networkEnv(settings({ systemCertificates: false }, corp), {}), {});
  assert.deepEqual(networkEnv({}, {}), { NODE_USE_SYSTEM_CA: '1' });
});
