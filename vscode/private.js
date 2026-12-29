'use strict';

const path = require('node:path');

// Which files of a project may leave this computer at all, whether the user attaches them or an
// agent asks for them. Decided by name, before anything is read.
const ignored = /(^|\/)(?:\.|node_modules\/|vendor\/|dist\/|out\/|coverage\/|build\/|__pycache__\/|target\/|package-lock\.json$|yarn\.lock$|pnpm-lock\.yaml$)/i;
const privateNames = ['.env', '.npmrc', '.netrc', 'credential', 'credentials', 'secret', 'secrets',
  'id_rsa', 'id_dsa', 'id_ed25519', 'id_ecdsa', 'kubeconfig', 'htpasswd'];
const privateExtensions = new Set(['pem', 'key', 'crt', 'p12', 'pfx', 'keystore', 'kdbx',
  'env', 'jks', 'ppk', 'ovpn', 'asc', 'gpg', 'tfvars', 'tfstate']);
// Data whose name says what is in it: client_secret_123.json, prod-credentials.yaml, passwords.txt.
const data = new Set(['json', 'yaml', 'yml', 'toml', 'ini', 'cfg', 'conf', 'properties', 'xml', 'csv', 'txt']);
const telling = /(?:^|[-_. ])(?:secrets?|credentials?|passwords?|service[-_]?account|firebase-adminsdk)(?:[-_. ]|$)/;
const binary = /\.(?:png|jpg|gif|jpeg|webp|zip|ico|pdf|mp4|wav|gz|bin|so|wasm|exe|dll|class|woff2?|sqlite|db)$/i;

function privateFile(name) {
  const base = path.posix.basename(name).toLowerCase();
  const extension = path.posix.extname(base).slice(1);
  return privateNames.some(stem => base === stem || base.startsWith(stem + '.')) ||
    privateExtensions.has(extension) || (data.has(extension) && telling.test(base));
}

function eligible(name) {
  return name && !path.isAbsolute(name) && !name.includes('..' + '/') &&
    !ignored.test(name) && !privateFile(name) && !binary.test(name) && !/[\r\n\0]/.test(name);
}

module.exports = { binary, eligible, privateFile };
