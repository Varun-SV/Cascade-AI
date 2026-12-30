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

test('the log helps, and holds no key, no address of a proxy and nothing that was sent', async () => {
  const lines = [];
  const http = { proxy: 'http://me:secret@proxy.corp:8080', electronFetch: false };
  const kept = log({ version: '1.200.0', window: { createOutputChannel: () => ({ appendLine: text => lines.push(text) }) },
    workspace: { getConfiguration: () => ({ inspect: name => ({ globalValue: http[name] }) }) } }, '1.8.1');
  const note = (at, err) => kept.failed(new URL(at).pathname, err);
  await from(async () => { throw failed({ code: 'X_FAILED', message: 'via http://me:secret@proxy.corp with csk_abcDEF123' }); }, { body: 'code=PRIVATE' }, note);
  const all = lines.join('\n');
  assert.match(all, /VS Code 1\.200\.0.*http\.electronFetch: false.*http\.proxy: set/);
  assert.match(all, /\/oauth\/register: TypeError fetch failed ← Error X_FAILED/);
  assert.doesNotMatch(all, /secret|abcDEF123|PRIVATE/);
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
