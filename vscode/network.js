'use strict';

const { CascadeError } = require('./cascade');

// What stands between VS Code and cascadeai.in on many company networks: a proxy, a certificate
// of the company's own, a page that asks to sign in or says no. `fetch` calls all of it "fetch
// failed". Here it is told apart, in words for the user, with the code for whoever looks after the network.

class NetworkError extends CascadeError {
  /** `kind`: one of the words below, for the log. `begun`: the request may have arrived all the same. */
  constructor(kind, message, begun = false) {
    super(message);
    this.kind = kind;
    this.begun = begun;
  }
}

// The codes that may be shown and logged. All else in an error is somebody's text: it can name
// a proxy, an address or a key, in a form that nothing here would recognise.
const codes = new Set(`
  ENOTFOUND EAI_AGAIN ECONNREFUSED ECONNRESET ECONNABORTED ETIMEDOUT EHOSTUNREACH ENETUNREACH EPIPE EPROTO EACCES EPERM ENOENT
  UND_ERR_SOCKET UND_ERR_CONNECT_TIMEOUT UND_ERR_HEADERS_TIMEOUT UND_ERR_BODY_TIMEOUT UND_ERR_ABORTED
  DEPTH_ZERO_SELF_SIGNED_CERT SELF_SIGNED_CERT_IN_CHAIN UNABLE_TO_GET_ISSUER_CERT UNABLE_TO_GET_ISSUER_CERT_LOCALLY UNABLE_TO_VERIFY_LEAF_SIGNATURE
  CERT_SIGNATURE_FAILURE CERT_NOT_YET_VALID CERT_HAS_EXPIRED CERT_CHAIN_TOO_LONG CERT_REVOKED CERT_UNTRUSTED CERT_REJECTED INVALID_CA INVALID_PURPOSE
  HOSTNAME_MISMATCH ERR_TLS_CERT_ALTNAME_INVALID
  ERR_CERT_AUTHORITY_INVALID ERR_CERT_COMMON_NAME_INVALID ERR_CERT_DATE_INVALID ERR_CERT_INVALID ERR_CERT_REVOKED ERR_SSL_PROTOCOL_ERROR
  ERR_PROXY_CONNECTION_FAILED ERR_TUNNEL_CONNECTION_FAILED ERR_PROXY_AUTH_UNSUPPORTED ERR_PROXY_AUTH_REQUESTED ERR_UNEXPECTED_PROXY_AUTH
  ERR_PROXY_CERTIFICATE_INVALID ERR_MANDATORY_PROXY_CONFIGURATION_FAILED ERR_PAC_SCRIPT_FAILED ERR_NO_SUPPORTED_PROXIES
  ERR_NAME_NOT_RESOLVED ERR_INTERNET_DISCONNECTED ERR_NETWORK_CHANGED ERR_NETWORK_ACCESS_DENIED ERR_ADDRESS_UNREACHABLE
  ERR_CONNECTION_REFUSED ERR_CONNECTION_RESET ERR_CONNECTION_CLOSED ERR_CONNECTION_ABORTED ERR_CONNECTION_FAILED ERR_CONNECTION_TIMED_OUT ERR_TIMED_OUT
  ERR_BLOCKED_BY_ADMINISTRATOR ERR_BLOCKED_BY_CLIENT ERR_BLOCKED_BY_RESPONSE ERR_TOO_MANY_REDIRECTS ERR_UNSAFE_REDIRECT ERR_EMPTY_RESPONSE ERR_FAILED ERR_ABORTED
`.trim().split(/\s+/));
const names = new Set(['Error', 'TypeError', 'RangeError', 'SyntaxError', 'ReferenceError', 'AbortError', 'TimeoutError', 'SocketError', 'AggregateError']);

const settingsQuery = '@id:http.electronFetch,http.proxy,http.proxySupport,http.systemCertificates';
const tryThis = ' On a company network, turn on the VS Code setting “Http: Electron Fetch” and reload the window: VS Code then connects as your browser does.';
/** An error and those it came from, the outer one first. */
function chain(err) {
  const all = [];
  for (let at = err; at && typeof at === 'object' && all.length < 6 && !all.includes(at); at = at.cause ?? at.errors?.[0]) all.push(at);
  return all;
}

const textOf = err => chain(err).map(e => [e.code, e.message].filter(Boolean).join(' ')).join(' ');
/** The first code in it that is known, else undefined. */
const codeOf = err => textOf(err).match(/[A-Z][A-Z0-9_]{3,}/g)?.find(word => codes.has(word));

function explain(err, url) {
  const host = new URL(url).host;
  const all = chain(err);
  const text = textOf(err);
  const code = codeOf(err);
  const named = code ? ' (' + code + ')' : '';
  if (/CERT|SELF_SIGNED|UNABLE_TO_|certificate/i.test(text)) {
    return new NetworkError('certificate', 'VS Code does not trust the certificate it was shown for ' + host + named + '. Networks and virus scanners that inspect connections put their own in its place.' + tryThis);
  }
  if (/redirect/i.test(text)) return new NetworkError('redirect', 'Something on the way sent VS Code to another page instead of ' + host + '. That is usually a network’s sign-in or block page.' + tryThis);
  if (/PROXY|TUNNEL|\b407\b|Request was cancelled/i.test(text)) return new NetworkError('proxy', 'The proxy did not let VS Code through to ' + host + named + '. It may want you to sign in.' + tryThis);
  if (/ENOTFOUND|EAI_AGAIN|NAME_NOT_RESOLVED/.test(text)) return new NetworkError('name', 'VS Code could not find ' + host + named + '. Check that you are online.' + tryThis);
  if (all.some(e => e.name === 'TimeoutError') || /TIMEDOUT|TIMED_OUT|TIMEOUT/.test(text)) return new NetworkError('timeout', host + ' did not answer in time' + named + '.' + tryThis, true);
  if (/UND_ERR_SOCKET|ECONNRESET|EPIPE|CONNECTION_(?:RESET|CLOSED)|other side closed/.test(text)) return new NetworkError('cut off', 'The connection to ' + host + ' was cut off' + named + '.' + tryThis, true);
  return new NetworkError('unreachable', 'VS Code could not reach ' + host + named + '.' + tryThis);
}

const cascade = 'cascadeai.in';

/** What a request was for, in words of our own. An address can be a private one: that of a service the user has entered. */
const purposes = new Map([
  ['https://cascadeai.in/oauth/register', 'Sign-in, first step'], ['https://cascadeai.in/oauth/token', 'Sign-in or its renewal'], ['https://cascadeai.in/oauth/revoke', 'Signing out'],
  ['https://cascadeai.in/v1/chat/completions', 'A message to cascadeai.in'], ['https://cascadeai.in/v1/workspace', 'What the agents asked of the project'], ['https://cascadeai.in/v1/models', 'Checking the connection'],
]);
const purposeOf = url => purposes.get(String(url)) || (/^http:\/\/127\.0\.0\.1:/.test(url) ? 'The dashboard on this computer' : 'Checking a provider key');

/** `fetch`, whose failures say what is in the way. `note` hears of each, for the log. A request that was stopped stays that. */
function reachable(send, note = () => {}) {
  return async (url, options = {}) => {
    let response;
    try {
      response = await send(url, options);
    } catch (err) {
      if (err instanceof CascadeError) throw err;
      if (options.signal?.aborted && options.signal.reason?.name !== 'TimeoutError') throw err;
      const why = explain(err, url);
      note(purposeOf(url), err, why.kind);
      throw why;
    }
    // Nothing here ever answers with a page. One does come from a filter, or from a server that is just being replaced.
    if (new URL(url).host === cascade && response.status < 500 && response.headers?.get?.('content-type')?.includes('text/html')) {
      note(purposeOf(url), undefined, 'web page, HTTP ' + response.status);
      await response.body?.cancel?.().catch(() => {});
      throw new NetworkError('web page', 'A web page came back instead of an answer from ' + cascade + ' (HTTP ' + response.status + '). That is usually a network’s sign-in or block page. If your company blocks ' + cascade + ', only its IT can allow it.');
    }
    return response;
  };
}

const usersOwn = (workspace, name) => {
  const all = workspace.getConfiguration?.('http')?.inspect?.(name);
  return all?.globalValue ?? all?.defaultValue;
};

/** For the program on this computer: the way out that VS Code was given, as other programs take it. What the environment says itself stays. */
function networkEnv(workspace, env = process.env) {
  const has = name => Object.keys(env).some(key => key.toLowerCase() === name && env[key]);
  const more = {};
  const proxy = usersOwn(workspace, 'proxy');
  if (/^https?:\/\//i.test(proxy || '') && usersOwn(workspace, 'proxySupport') !== 'off' && !has('https_proxy') && !has('http_proxy')) {
    more.HTTPS_PROXY = more.HTTP_PROXY = proxy;
    const without = usersOwn(workspace, 'noProxy');
    if (Array.isArray(without) && without.length && !has('no_proxy')) more.NO_PROXY = without.join(',');
  }
  // The certificates this computer trusts, a company's own among them. Node otherwise knows only the public ones.
  if (usersOwn(workspace, 'systemCertificates') !== false && !has('node_use_system_ca')) more.NODE_USE_SYSTEM_CA = '1';
  return more;
}

const settingOf = value => typeof value === 'boolean' || ['off', 'on', 'fallback', 'override'].includes(value) ? value : value === undefined ? 'not set' : 'other';

/**
 * What went wrong, for the user to pass on. Only words that are written here, known codes, versions
 * and places in the extension's own code: never the text of an error, an address or a name.
 */
function log({ window, workspace, version }, own) {
  let channel;
  const line = text => (channel ??= window.createOutputChannel?.('Cascade AI'))?.appendLine(new Date().toISOString() + ' ' + text);
  const plain = text => /^\d+(?:\.\d+){1,3}(?:-insider)?$/.exec(text ?? '')?.[0] || 'unknown';
  const about = () => {
    const set = Object.keys(process.env).some(key => /^(?:https?|all)_proxy$/i.test(key) && process.env[key]);
    line('Cascade AI ' + plain(own) + ', VS Code ' + plain(version) + ', ' + process.platform + ', Node ' + process.versions.node + '. ' +
      ['electronFetch', 'proxySupport', 'systemCertificates', 'proxyStrictSSL', 'fetchAdditionalSupport'].map(name => 'http.' + name + ': ' + settingOf(usersOwn(workspace, name))).join(', ') +
      ', http.proxy: ' + (usersOwn(workspace, 'proxy') ? 'set' : 'not set') + ', proxy in the environment: ' + (set ? 'yes' : 'no') + '.');
  };
  return {
    failed(purpose, err, kind) {
      if (!channel) about();
      const kinds = chain(err).map(e => names.has(e.name) ? e.name : 'other error').join(' < ');
      const at = !kind && [...String(err?.stack || '').matchAll(/[\\/]([a-z-]+\.js):(\d+):\d+/g)].find(([, file]) => files.has(file));
      line(purpose + ': ' + [kind, codeOf(err), kinds, at && at[1] + ' line ' + at[2]].filter(Boolean).join(', '));
    },
    show: () => channel?.show(true),
    dispose: () => channel?.dispose(),
  };
}
const files = new Set(require('node:fs').readdirSync(__dirname).filter(file => file.endsWith('.js')));

module.exports = { NetworkError, explain, log, networkEnv, reachable, settingsQuery };
