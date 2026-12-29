'use strict';

// Reads the open project for the agents of a run: list, find, search, read. Nothing here writes
// or starts anything. It runs in a thread of its own (project-worker.js), as patterns come from
// a model and one can take forever.
const fs = require('node:fs/promises');
const path = require('node:path');

const { binary, eligible, privateFile } = require('./private');

const limits = { files: 40000, fileBytes: 8_000_000, searchBytes: 2_000_000, read: 100000, lines: 300, line: 400, out: 60000, paths: 400 };

class ProjectError extends Error {}

const text = (description, more) => ({ type: 'string', description, ...more });
const tools = [
  {
    name: 'file_list',
    description: 'List the files and folders in one folder of the user’s project. Hidden and ignored ones, and those that may hold secrets, are left out.',
    inputSchema: { type: 'object', properties: { path: text('Folder, relative to the project. The project itself when left out.') }, required: [] },
  },
  {
    name: 'file_read',
    description: 'Read a text file of the user’s project, with line numbers. A long file comes in parts: the answer says with which offset to go on.',
    inputSchema: { type: 'object', properties: {
      path: text('Path of the file, relative to the project'),
      offset: { type: 'number', description: 'Line to start at (from 1)' },
      limit: { type: 'number', description: 'How many lines at most' },
    }, required: ['path'] },
  },
  {
    name: 'glob',
    description: 'Find files of the user’s project by name. Returns paths relative to the project.',
    inputSchema: { type: 'object', properties: {
      pattern: text('Glob pattern, e.g. "**/*.ts" or "src/**/*.{js,jsx}". One without a slash matches in every folder.'),
      path: text('Folder to look in. The whole project when left out.'),
    }, required: ['pattern'] },
  },
  {
    name: 'grep',
    description: 'Search the text of the user’s project with a regular expression (JavaScript). Returns path:line:text.',
    inputSchema: { type: 'object', properties: {
      pattern: text('Regular expression'),
      path: text('File or folder to search in. The whole project when left out.'),
      glob: text('Only files that match this, e.g. "*.ts"'),
      output_mode: text('"content" for the lines (default), "files_with_matches" for the paths, "count" for how many per file', { enum: ['content', 'files_with_matches', 'count'] }),
      context: { type: 'number', description: 'Lines to show around each match, up to 10' },
      case_insensitive: { type: 'boolean', description: 'Ignore upper and lower case' },
    }, required: ['pattern'] },
  },
];

const posix = { alnum: '0-9A-Za-z', alpha: 'A-Za-z', blank: ' \\t', cntrl: '\\0-\\x1f\\x7f', digit: '0-9', graph: '!-~', lower: 'a-z', print: ' -~',
  punct: '!-/:-@[-`{-~', space: ' \\t\\n\\r', upper: 'A-Z', xdigit: '0-9A-Fa-f' };

/** A [set] of a pattern, from `at` on, read as Git's wildmatch.c does. Undefined: it isn't closed, or names no class, and then the pattern fits nothing. */
function setSource(glob, at) {
  const hex = c => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0');
  let i = at + 1, out = '', before = '';
  const not = glob[i] === '!' || glob[i] === '^';
  if (not) i++;
  // The first one stands for itself, also when it is a closing bracket.
  for (let first = true; first || glob[i] !== ']'; first = false, i++) {
    let c = glob[i];
    if (c === undefined) return undefined;
    if (c === '-' && before && glob[i + 1] !== undefined && glob[i + 1] !== ']') {
      c = glob[++i];
      if (c === '\\') c = glob[++i];
      if (c === undefined) return undefined;
      if (before <= c) out += hex(before) + '-' + hex(c);
      before = '';
      continue;
    }
    if (c === '[' && glob[i + 1] === ':') {
      const end = glob.indexOf(']', i + 2);
      if (end < 0) return undefined;
      if (end > i + 2 && glob[end - 1] === ':') {
        const name = glob.slice(i + 2, end - 1);
        if (!Object.hasOwn(posix, name)) return undefined;
        out += posix[name];
        i = end;
        before = '';
        continue;
      }
    } else if (c === '\\') {
      c = glob[++i];
      if (c === undefined) return undefined;
    }
    out += hex(c);
    before = c;
  }
  return { source: '(?!/)[' + (not ? '^' : '') + out + ']', end: i };
}

/**
 * A glob pattern as a regular expression. `braces`: {a,b} is a choice, as in a search. In a
 * .gitignore those are ordinary characters. Undefined: it fits nothing.
 *
 * `wide`: older versions of Git take "a**" + "/b" for any number of folders, newer ones for a single
 * one. Then it fits all that one of them means.
 */
function globSource(glob, braces, wide) {
  const special = wide ? glob.search(/[*?[\\]/) : 0;
  let out = '', depth = 0;
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === '\\') {
      if (i + 1 === glob.length) return undefined;
      out += escaped(glob[++i]);
    } else if (c === '*' && glob[i + 1] === '*') {
      const starts = i === 0 || i === special || glob[i - 1] === '/';
      let end = i;
      while (glob[end + 1] === '*') end++;
      if (starts && glob[end + 1] === '/') { out += '(?:.*/)?'; i = end + 1; }
      else if (starts && end === glob.length - 1) { out += '.*'; i = end; }
      else { out += '[^/]*'; i = end; }
    } else if (c === '*') out += '[^/]*';
    else if (c === '?') out += '[^/]';
    else if (c === '[') {
      const set = setSource(glob, i);
      if (!set) return undefined;
      out += set.source;
      i = set.end;
    } else if (braces && c === '{' && glob.indexOf('}', i) > 0) { out += '(?:'; depth++; }
    else if (depth && c === '}') { out += ')'; depth--; }
    else if (depth && c === ',') out += '|';
    else out += escaped(c);
  }
  return out + ')'.repeat(depth);
}
const escaped = c => c.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');

function pattern(source, flags) {
  try { return new RegExp(source, flags); } catch { throw new ProjectError('That pattern is not valid. Write it more simply.'); }
}

const caseless = ['win32', 'darwin'].includes(process.platform) ? 'is' : 's';

/** Git compares bytes: a "?" is one of the two that an "é" has. As a string with a character for each byte. */
const bytes = text => Buffer.from(text, 'utf8').toString('latin1');

/** The rules of one .gitignore, for paths from the folder it stands in. */
function ignoreRules(content) {
  const rules = [];
  for (let line of bytes(content.replace(/^\uFEFF/, '')).split('\n')) {
    if (line.startsWith('#')) continue;
    // Spaces at the end don't count, but for one behind a backslash.
    line = line.replace(/\r$/, '').replace(/^((?:\\[^]|[^\\ ]| +(?=[^ ]))*) *$/, '$1');
    const not = line.startsWith('!');
    if (not) line = line.slice(1);
    const folder = line.endsWith('/');
    if (folder) line = line.slice(0, -1);
    const fixed = line.includes('/');
    line = line.replace(/^\//, '');
    // Where versions of Git differ, a file is left out if one of them ignores it, and let in only if all do.
    const source = line && globSource(line, false, !not);
    if (source) rules.push({ not, folder, is: new RegExp('^' + (fixed ? '' : '(?:.*/)?') + source + '$', caseless) });
  }
  return rules;
}

/** What these rules say of a path: true, it is ignored. False, it is not. Undefined, nothing. The last one that fits counts. */
function ignoredBy(rules, name, folder) {
  const path = bytes(name);
  const rule = rules.findLast(r => (folder || !r.folder) && r.is.test(path));
  return rule && !rule.not;
}

/** No such file: no rules. One that is there and cannot be read may name anything, so nothing beside it is shown. */
const noRules = err => ['ENOENT', 'ENOTDIR', 'EISDIR'].includes(err.code) ? [] : [{ not: false, folder: false, is: /^/ }];

/** What looks like a key is not sent, wherever it stands. The lines stay where they are. */
const keyLike = new RegExp([
  /-----BEGIN (?:[A-Z ]+ )?PRIVATE KEY-----(?:[^]{0,20000}?-----END (?:[A-Z ]+ )?PRIVATE KEY-----|[A-Za-z0-9+/=\s\\"',:-]*)/,
  // With a digit in it: sk-folding-cube-container is a name.
  /\b(?:csk_|cat_|crt_|sk-|sk_live_|rk_live_|gh[opsur]_|github_pat_|glpat-|xox[abeoprs]-|AIza|pypi-)(?=[A-Za-z_-]*\d)[A-Za-z0-9_-]{20,}/,
  /\b(?:npm|hf|gsk)_[A-Za-z0-9]{30,}/,
  /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/,
  /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/,
  // The password in an address: postgres://user:password@host
  /(?<=\b[a-z][a-z0-9+.-]{1,20}:\/\/[^\s:/@"'`]{0,80}:)[^\s/@"'`$<{]{3,200}(?=@)/,
].map(r => r.source).join('|'), 'g');
const hidden = '[hidden: looks like a key]';
const masked = content => content.replace(keyLike, found => hidden + '\n'.repeat(found.split('\n').length - 1));

const inside = way => way === '' || (!path.isAbsolute(way) && way !== '..' && !way.startsWith('..' + path.sep));
const slashes = p => p.split(path.sep).join('/');
const notShown = name => new ProjectError(name + ' is not shown: it is hidden or ignored by the project, or it may hold secrets. The user can add it to the message if it is needed.');

/**
 * `folders`: [{ name, path, real }], the folders of the project. `real` is where one was when the user
 * allowed it: when its path leads elsewhere by now, it is another folder, and nothing of it is shown. With more than one, a path begins
 * with the name of its folder. `drafts`: the text of files that are open and not saved, by their
 * path, or null where it is too long to be handed over.
 */
function projectReader(folders) {
  const roots = Promise.all(folders.map(async folder => ({ ...folder, real: folder.real ?? await fs.realpath(folder.path) })));

  return (tool, input, drafts = {}) => look(folders, roots)(tool, input, drafts);
}

/** One call. It keeps nothing for the next one: what is ignored, and what stands where, can have changed. */
function look(folders, roots) {
  const rulesOf = new Map();

  /** Where Git has the excludes that are not in the repository. A linked worktree shares them with the first one. */
  async function ownExcludes(folder) {
    let git = path.join(folder, '.git');
    const text = file => fs.readFile(file, 'utf8').then(content => content.trim(), () => '');
    const elsewhere = /^gitdir: (.+)$/m.exec(await text(git))?.[1];
    if (elsewhere) {
      git = path.resolve(folder, elsewhere);
      git = path.resolve(git, await text(path.join(git, 'commondir')));
    }
    return path.join(git, 'info', 'exclude');
  }

  async function rulesIn(folder) {
    if (!rulesOf.has(folder)) {
      // What only this copy of the repository ignores counts less than its .gitignore, so it comes first.
      rulesOf.set(folder, Promise.all([ownExcludes(folder), path.join(folder, '.gitignore')].map(async file =>
        fs.readFile(await file, 'utf8').then(ignoreRules, noRules))).then(lists => lists.flat()));
    }
    return rulesOf.get(folder);
  }

  /** The folders above the project whose .gitignore counts for it: up to the one with the repository. */
  async function above(real) {
    const up = [];
    for (let at = real; ;) {
      if (await fs.lstat(path.join(at, '.git')).then(() => true, () => false)) return up;
      const next = path.dirname(at);
      if (next === at) return [];
      up.unshift(at = next);
    }
  }

  /**
   * The folders whose rules count for one of the project, down to itself. Undefined: the repository
   * around it ignores it, or a folder on the way to it. Then all of it is ignored.
   */
  async function chainOf(root) {
    if (await fs.realpath(root.path).catch(() => '') !== root.real) throw new ProjectError((root.name || 'This folder') + ' is another folder than the one the user allowed, so nothing of it is shown. They can turn reading off and on again.');
    const chain = [];
    for (const at of [...await above(root.real), root.real]) {
      if (chain.length && await ignored(chain, at, true)) return undefined;
      chain.push(at);
    }
    return chain;
  }

  /** Git's own order: a file further in counts more, and in one file the last rule that fits. */
  async function ignored(chain, full, folder) {
    for (const at of [...chain].reverse()) {
      const said = ignoredBy(await rulesIn(at), slashes(path.relative(at, full)), folder);
      if (said !== undefined) return said;
    }
    return false;
  }

  /** Every file under `at` that may be shown, or of the whole project. What is ignored is not looked into. */
  async function files(at) {
    const all = [];
    let more = false;
    const starts = at.root ? [at] : (await Promise.all((await roots).map(async root => ({ root, way: '', chain: await chainOf(root).catch(() => undefined) })))).filter(start => start.chain);
    const todo = starts.slice();
    // A folder after the other, from the top: in a project that is too large, what lies deepest is missing.
    for (let n = 0; n < todo.length && !more; n++) {
      const { root, way, chain } = todo[n];
      const { list } = await shown(root, way, chain).catch(() => ({ list: [] }));
      for (const entry of list) {
        const next = way ? way + '/' + entry.name : entry.name;
        const full = path.join(root.real, next);
        if (entry.folder) todo.push({ root, way: next, chain: [...chain, full] });
        else if (all.length < limits.files) all.push({ name: label(root, next), full });
        else more = true;
      }
    }
    all.sort((a, b) => a.name < b.name ? -1 : 1);
    return { all, more };
  }

  /**
   * What `act` finds at a place, while that is where its path says. A file or a folder can become a
   * link to anywhere at any moment, so this is looked at before and after.
   */
  async function steady(full, act) {
    const stays = async () => await fs.realpath(full).catch(() => '') === full;
    const found = await stays() && await act();
    if (!found || !await stays()) throw new ProjectError('This place in the project has just changed. Look again.');
    return found;
  }

  async function shown(root, way, chain) {
    const at = path.join(root.real, way);
    const list = [];
    let left = 0;
    const entries = await steady(at, () => fs.readdir(at, { withFileTypes: true }));
    if (!entries.some(e => e.name === '.gitignore' || e.name === '.git')) rulesOf.set(at, Promise.resolve([]));
    for (const entry of entries) {
      const folder = entry.isDirectory();
      const name = way ? way + '/' + entry.name : entry.name;
      // A link can lead anywhere. One inside the project shows what it leads to under its own name.
      if ((folder || entry.isFile()) && allowed(name, folder) && !await ignored(chain, path.join(at, entry.name), folder)) list.push({ name: entry.name, folder });
      else left++;
    }
    return { list: list.sort((a, b) => a.name < b.name ? -1 : 1), left };
  }

  const allowed = (name, folder) => (folder ? eligible(name + '/') : eligible(name)) && !name.split('/').some(privateFile);
  const label = (root, way) => folders.length > 1 ? root.name + (way && '/' + way) : way;

  /** Where a path of a model leads: the folder of the project and the way in it, checked at every step. */
  async function find(given, wanted) {
    const name = String(given ?? '').trim().replaceAll('\\', '/').replace(/^(?:\.\/+)+/, '').replace(/\/+$/, '').replace(/^\.$/, '');
    if (name.includes('\0') || name.length > 1000 || /^(?:\/|[A-Za-z]:|~)/.test(name) || name.split('/').includes('..') ||
        (process.platform === 'win32' && name.includes(':'))) {
      throw new ProjectError('Give a path in the project, relative to it.');
    }
    const all = await roots;
    let root = all[0], way = name;
    if (all.length > 1) {
      if (!name) return {};
      const [first, ...rest] = name.split('/');
      root = all.find(r => r.name === first);
      way = rest.join('/');
      if (!root) throw new ProjectError('This project has several folders. Begin a path with the name of one: ' + all.map(r => r.name).join(', '));
    }
    const chain = await chainOf(root);
    if (!chain) throw new ProjectError((root.name || 'This folder') + ' is ignored by the repository it lies in, so nothing of it is shown. The user can add files to the message.');
    if (!way) {
      if (wanted === 'file') throw new ProjectError('Give the path of a file.');
      return { root, way, chain, folder: true };
    }
    let real, stat;
    try {
      real = await fs.realpath(path.join(root.real, way));
      stat = await fs.stat(real);
    } catch (err) {
      if (!allowed(way, false)) throw notShown(way);
      throw new ProjectError(err.code === 'ENOENT' || err.code === 'ENOTDIR' ? 'There is no such file or folder: ' + name : name + ' cannot be read.');
    }
    const actual = path.relative(root.real, real);
    if (!inside(actual)) throw new ProjectError(name + ' leads out of the project, so it is not shown.');
    const folder = stat.isDirectory();
    // By the name it was asked for and by the one it has: a link must not show what is left out.
    for (const each of new Set([way, slashes(actual)])) {
      if (binary.test(each) && !folder) throw new ProjectError(name + ' is no text file.');
      if (each && !allowed(each, folder)) throw notShown(name);
    }
    const parts = slashes(actual).split('/').filter(Boolean);
    for (let n = 1; n <= parts.length; n++) {
      const full = path.join(root.real, ...parts.slice(0, n));
      if (await ignored(chain, full, n < parts.length || folder)) throw notShown(name);
      if (n < parts.length || folder) chain.push(full);
    }
    if (wanted === 'file' && !stat.isFile()) throw new ProjectError(name + ' is a folder. Use file_list.');
    if (wanted === 'folder' && !folder) throw new ProjectError(name + ' is a file. Use file_read.');
    return { root, way: slashes(actual), chain, folder, real, name: label(root, way) };
  }

  async function content(full, drafts, most) {
    // In the editor it reads otherwise than on the disk. Where that is too much, it is said, never the saved text instead.
    if (Object.hasOwn(drafts, full)) return typeof drafts[full] === 'string' && drafts[full].length <= most ? masked(drafts[full]) : null;
    const { raw } = await steady(full, async () => (await fs.stat(full)).size > most ? {} : { raw: await fs.readFile(full) });
    if (!raw) return null;
    if (raw.subarray(0, 8000).includes(0)) return undefined;
    return masked(raw.toString('utf8').replace(/^\uFEFF/, ''));
  }

  const actions = {
    async file_list(input) {
      const at = await find(input.path, 'folder');
      if (!at.root) return { output: (await roots).map(r => '[DIR] ' + r.name).join('\n') };
      const { list, left } = await shown(at.root, at.way, at.chain);
      const rows = list.slice(0, 1000).map(e => (e.folder ? '[DIR] ' : '      ') + e.name);
      if (list.length > rows.length) rows.push(`(${list.length - rows.length} more. Use glob.)`);
      if (left) rows.push(`(${left} not shown: hidden, ignored, a link, not text, or it may hold secrets.)`);
      return { output: rows.join('\n') || '(empty folder)' };
    },

    async file_read(input, drafts) {
      const at = await find(input.path, 'file');
      const all = await content(at.real, drafts, limits.fileBytes);
      if (all === null) {
        throw new ProjectError(at.name + (Object.hasOwn(drafts, at.real) ? ' is open with changes that are not saved, and too large to read like that. The user can save it.' : ' is too large to read. Use grep on it.'));
      }
      if (all === undefined) throw new ProjectError(at.name + ' is no text file.');
      const lines = all.split(/\r?\n/);
      const from = Math.max(1, Math.floor(Number(input.offset)) || 1);
      const most = Math.max(1, Math.floor(Number(input.limit)) || Infinity);
      if (from > lines.length) throw new ProjectError(`${at.name} has ${lines.length} lines.`);
      const rows = [];
      let size = 0;
      for (let n = from; n <= lines.length && rows.length < most; n++) {
        let row = n + '\t' + lines[n - 1];
        if (rows.length && size + row.length > limits.read) break;
        if (row.length > limits.read) row = row.slice(0, limits.read) + '… (the line goes on)';
        rows.push(row);
        size += row.length + 1;
      }
      const to = from + rows.length - 1;
      if (to < lines.length) rows.push(`\n(Lines ${from} to ${to} of ${lines.length}. Go on with offset ${to + 1}.)`);
      return { output: rows.join('\n'), seen: at.name };
    },

    /** One file as it is, for the extension itself. No tool of a run: see access.js. */
    async text(input, drafts) {
      const at = await find(input.path, 'file');
      const all = await content(at.real, drafts, limits.searchBytes);
      if (typeof all !== 'string') throw new ProjectError(at.name + (all === null ? ' is too large.' : ' is no text file.'));
      return { output: all };
    },

    async glob(input) {
      if (typeof input.pattern !== 'string' || !input.pattern.trim()) throw new ProjectError('Give a pattern, like **/*.js.');
      const { all, more } = await within(input.path);
      const wanted = matcher(input.pattern);
      const found = all.filter(f => wanted(f.below));
      const rows = found.slice(0, limits.paths).map(f => f.name);
      if (!rows.length) return { output: 'No file matches ' + input.pattern + '.' };
      if (found.length > rows.length) rows.push(`(${found.length - rows.length} more. Narrow it down.)`);
      if (more) rows.push('(The project is very large. Not all of it was looked at: give a path.)');
      return { output: rows.join('\n') };
    },

    async grep(input, drafts) {
      if (typeof input.pattern !== 'string' || !input.pattern) throw new ProjectError('Give a pattern to search for.');
      const is = pattern(input.pattern, input.case_insensitive === true ? 'i' : '');
      const mode = ['files_with_matches', 'count'].includes(input.output_mode) ? input.output_mode : 'content';
      const around = Math.min(10, Math.max(0, Math.floor(Number(input.context)) || 0));
      const wanted = input.glob ? matcher(String(input.glob)) : () => true;
      const { all, more } = await within(input.path, true);
      const rows = [], seen = [];
      const skipped = [];
      let size = 0, full = false, searched = 0;
      const put = row => {
        if (full) return;
        if (size + row.length > limits.out || rows.length >= (mode === 'content' ? limits.lines * (1 + around) : limits.paths)) { full = true; return; }
        rows.push(row);
        size += row.length + 1;
      };
      const text = file => content(file.full, drafts, limits.searchBytes).catch(() => undefined);
      const chosen = all.filter(file => wanted(file.below));
      let ahead = [];
      for (const [n, file] of chosen.entries()) {
        if (full) break;
        // Some at once, as most of the time goes into waiting for the disk.
        if (n % 32 === 0) ahead = chosen.slice(n, n + 32).map(text);
        const body = await ahead[n % 32];
        if (body === null) skipped.push(file.name);
        if (typeof body !== 'string') continue;
        searched++;
        const lines = body.split(/\r?\n/);
        const hits = [];
        for (let n = 0; n < lines.length; n++) if (is.test(lines[n])) hits.push(n);
        if (!hits.length) continue;
        seen.push(file.name);
        if (mode !== 'content') { put(mode === 'count' ? file.name + ':' + hits.length : file.name); continue; }
        const told = new Map();
        for (const hit of hits) {
          for (let n = Math.max(0, hit - around); n <= Math.min(lines.length - 1, hit + around); n++) if (!told.get(n)) told.set(n, n === hit);
        }
        let before = -1;
        for (const [n, hit] of [...told].sort((a, b) => a[0] - b[0])) {
          if (around && before >= 0 && n > before + 1) put('--');
          before = n;
          const at = hit ? Math.max(0, lines[n].search(is) - 100) : 0;
          const line = lines[n].length > limits.line ? (at ? '…' : '') + lines[n].slice(at, at + limits.line) + '…' : lines[n];
          put(file.name + (hit ? ':' : '-') + (n + 1) + (hit ? ':' : '-') + line);
        }
      }
      if (!rows.length) rows.push(`Nothing matches ${input.pattern} in ${searched} files.`);
      if (full) rows.push('(There is more. Narrow the search with path or glob.)');
      if (skipped.length) rows.push('(Too large, so not searched: ' + skipped.slice(0, 10).join(', ') + (skipped.length > 10 ? ` and ${skipped.length - 10} more` : '') + ')');
      if (more) rows.push('(The project is very large. Not all of it was searched: give a path.)');
      return { output: rows.join('\n'), ...(mode === 'content' ? { seen } : {}) };
    },
  };

  /** The files at or under a path, each with its path from there. */
  async function within(given, fileToo) {
    const at = await find(given, fileToo ? undefined : 'folder');
    if (at.root && !at.folder) return { all: [{ name: at.name, full: at.real, below: path.posix.basename(at.way) }], more: false };
    const { all, more } = await files(at);
    const start = at.root ? label(at.root, at.way) : '';
    return { all: all.map(f => ({ ...f, below: start ? f.name.slice(start.length + 1) : f.name })), more };
  }

  /** As people write them: a pattern without a slash fits in every folder. */
  function matcher(glob) {
    const clean = glob.trim().replaceAll('\\', '/').replace(/^(?:\.?\/)+/, '').slice(0, 1000);
    const source = globSource(clean, true);
    if (source === undefined) throw new ProjectError('That pattern is not valid. Write it more simply.');
    const is = pattern('^' + (clean.includes('/') ? '' : '(?:.*/)?') + source + '$', 's');
    return name => is.test(name);
  }

  /** What a call finds: `output`, and in `seen` the files whose text it holds. */
  return async (tool, input, drafts) => {
    if (!Object.hasOwn(actions, tool)) throw new ProjectError('This project can only be read: ' + tools.map(one => one.name).join(', ') + '.');
    try {
      return await actions[tool](input && typeof input === 'object' ? input : {}, drafts);
    } catch (err) {
      // Never the message of the system: it names places on this computer.
      throw err instanceof ProjectError ? err : new ProjectError('The project could not be read there.');
    }
  };
}

module.exports = { ProjectError, ignoredBy, ignoreRules, masked, projectReader, tools };
