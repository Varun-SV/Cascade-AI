'use strict';

const { CascadeError } = require('./cascade');

// What stands between VS Code and cascadeai.in on many company networks: a proxy, a certificate
// of the company's own, a page that asks to sign in or says no. `fetch` calls all of it "fetch
// failed". Here it is told apart, in words for the user, with the code for whoever looks after the network.

class NetworkError extends CascadeError {
  /** `begun`: the request may have arrived all the same. */
  constructor(message, begun = false) {
    super(message);
    this.begun = begun;
  }
}

const settingsQuery = '@id:http.electronFetch,http.proxy,http.proxySupport,http.systemCertificates';
const tryThis = ' On a company network, turn on the VS Code setting “Http: Electron Fetch” and reload the window: VS Code then connects as your browser does.';
const secret = /\b(?:csk_|cat_|crt_|sk-|ghp_|github_pat_|AIza)[\w-]+|\/\/[^/\s@]+@/g;
const tidy = text => String(text ?? '').replace(secret, '…').replace(/\s+/g, ' ').slice(0, 300);

/** An error and those it came from, the outer one first. */
function chain(err) {
  const all = [];
  for (let at = err; at && typeof at === 'object' && all.length < 6 && !all.includes(at); at = at.cause ?? at.errors?.[0]) all.push(at);
  return all;
}

function explain(err, url) {
  const host = new URL(url).host;
  const all = chain(err);
  const text = all.map(e => [e.code, e.message].filter(Boolean).join(' ')).join(' ');
  const code = /\b(?:net::)?(ERR_[A-Z_]+|E[A-Z]{4,}|UND_ERR_[A-Z_]+|[A-Z]+(?:_[A-Z]+)+)\b/.exec(text)?.[1];
  const named = code ? ' (' + code + ')' : '';
  if (/CERT|SELF_SIGNED|UNABLE_TO_|certificate/i.test(text)) {
    return new NetworkError('VS Code does not trust the certificate it was shown for ' + host + named + '. Networks and virus scanners that inspect connections put their own in its place.' + tryThis);
  }
  if (/redirect/i.test(text)) return new NetworkError('Something on the way sent VS Code to another page instead of ' + host + '. That is usually a network’s sign-in or block page.' + tryThis);
  if (/PROXY|TUNNEL|\b407\b|Request was cancelled/i.test(text)) return new NetworkError('The proxy did not let VS Code through to ' + host + named + '. It may want you to sign in.' + tryThis);
  if (/ENOTFOUND|EAI_AGAIN|NAME_NOT_RESOLVED/.test(text)) return new NetworkError('VS Code could not find ' + host + named + '. Check that you are online.' + tryThis);
  if (all.some(e => e.name === 'TimeoutError') || /TIMEDOUT|TIMED_OUT|TIMEOUT/.test(text)) return new NetworkError(host + ' did not answer in time' + named + '.' + tryThis, true);
  if (/UND_ERR_SOCKET|ECONNRESET|EPIPE|CONNECTION_(?:RESET|CLOSED)|other side closed/.test(text)) return new NetworkError('The connection to ' + host + ' was cut off' + named + '.' + tryThis, true);
  return new NetworkError('VS Code could not reach ' + host + named + '.' + tryThis);
}

const cascade = 'cascadeai.in';

/** `fetch`, whose failures say what is in the way. `note` hears of each, for the log. A request that was stopped stays that. */
function reachable(send, note = () => {}) {
  return async (url, options = {}) => {
    let response;
    try {
      response = await send(url, options);
    } catch (err) {
      if (err instanceof CascadeError) throw err;
      if (options.signal?.aborted && options.signal.reason?.name !== 'TimeoutError') throw err;
      note(url, err);
      throw explain(err, url);
    }
    // Nothing here ever answers with a page. One does come from a filter, or from a server that is just being replaced.
    if (new URL(url).host === cascade && response.status < 500 && response.headers?.get?.('content-type')?.includes('text/html')) {
      note(url, new Error('a web page came back, HTTP ' + response.status));
      await response.body?.cancel?.().catch(() => {});
      throw new NetworkError('A web page came back instead of an answer from ' + cascade + ' (HTTP ' + response.status + '). That is usually a network’s sign-in or block page. If your company blocks ' + cascade + ', only its IT can allow it.');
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

/** What went wrong, for the user to read and pass on: no address of a proxy, no key, nothing that was sent. */
function log({ window, workspace, version }, own) {
  let channel;
  const out = () => channel ??= window.createOutputChannel?.('Cascade AI');
  const line = text => out()?.appendLine(new Date().toISOString() + ' ' + text);
  const about = () => {
    const env = Object.keys(process.env).filter(key => /^(?:https?|no|all)_proxy$/i.test(key));
    line('Cascade AI ' + own + ', VS Code ' + version + ', ' + process.platform + ', Node ' + process.versions.node + '. ' +
      ['electronFetch', 'proxySupport', 'systemCertificates', 'proxyStrictSSL', 'fetchAdditionalSupport'].map(name => 'http.' + name + ': ' + usersOwn(workspace, name)).join(', ') +
      ', http.proxy: ' + (usersOwn(workspace, 'proxy') ? 'set' : 'not set') + ', proxy variables: ' + (env.join(' ') || 'none') + '.');
  };
  return {
    failed(what, err) {
      if (!channel) about();
      line(what + ': ' + chain(err).map(e => [e.name, e.code, tidy(e.message)].filter(Boolean).join(' ')).join(' ← '));
    },
    show: () => channel?.show(true),
    dispose: () => channel?.dispose(),
  };
}

module.exports = { NetworkError, explain, log, networkEnv, reachable, settingsQuery, tidy };
