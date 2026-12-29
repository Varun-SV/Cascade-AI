# Cascade's Python sandbox: the tools a run uses inside the user's browser tab.
#
# Runs in Pyodide, in a web worker. Everything here works on the tab's own
# in-memory files: nothing reaches the user's computer, and there is no
# network beyond what Pyodide itself fetches (packages a script imports).
#
# The shell is small on purpose: the common file commands, pipes, `>`/`>>`
# redirects, here-documents, `&&`, `||` and `;`, scripts of several lines, and python/pip. For anything else the
# answer is Python (`python -c ...`), which is the full language.

import base64
import contextlib
import fnmatch
import io
import json
import os
import runpy
import shlex
import shutil
import sys
import time
import traceback

import re

HOME = "/home/sandbox"
MAX_OUTPUT = 100_000
os.makedirs(HOME, exist_ok=True)
os.chdir(HOME)

HELP = (
    "This is a sandbox in the user's browser: a small shell and real Python, on files kept in the tab.\n"
    "Commands: ls, cat, echo, printf, pwd, cd, mkdir, rm, rmdir, mv, cp, touch, head, tail, wc, grep, find, sort, uniq, "
    "basename, dirname, date, which, python (python3), pip install, pip list, true, false, help. Pipes (|), > and >> redirects, here-documents (<<EOF), && || ; and multi-line scripts work.\n"
    "Anything else: write Python (python -c '...', or a .py file). numpy, pandas, scipy, matplotlib, Pillow and "
    "scikit-learn load when a script imports them. There is no internet: pip install loads only the packages "
    "this sandbox ships (pip list shows them), nothing else."
)

# The packages the runner ships (its trimmed, hash-checked pyodide-lock.json), set by the
# runner's worker after this file runs. Nothing else can be loaded: the runner has no network.
AVAILABLE_PACKAGES = []


def _pkg_name(spec):
    """A requirement's project name, normalised: 'Scikit_Learn==1.0' -> 'scikit-learn'."""
    name = re.split(r"[<>=!~;\[ ]", spec.strip(), maxsplit=1)[0]
    return re.sub(r"[-_.]+", "-", name).lower()


class ShellError(Exception):
    def __init__(self, message, code=1):
        super().__init__(message)
        self.code = code


# `<<WORD`, `<<-WORD`, `<<'WORD'`, `<<"WORD"`: a here-document. WORD is a whole shell word
# (`END-HTML` included). The body is the lines after its command line, up to a line that is
# just WORD (with `<<-`, after leading tabs).
_HEREDOC = re.compile(r"""<<(-?)[ \t]*(?:'([^'\n]*)'|"([^"\n]*)"|([^\s;|&<>()'"]+))?""")
# Stands for a here-document in a command line: an input redirect from it, so its body is the
# input of the command that wrote `<<`, and of no other.
_HEREDOC_NAME = "\x00heredoc{}\x00"


class _ScriptError(Exception):
    """A script the shell will not run as written: the message says why."""


def _commands(script):
    """A script's command lines, each with its here-document bodies, as sh reads them.

    A line break outside quotes ends a command; inside quotes it is part of the argument; a
    backslash before it continues the line. A `#` that starts a word comments out the rest of
    its line, so an apostrophe there (`# don't`) opens no quote. Without this the whole script
    was one command line: a here-document's body became arguments, and every `>` in it (each
    `=>` of a web page's script) a redirect that made an empty file named after the code.

    Yields (line, bodies): `line` has each `<<WORD` replaced by `< NAME`, and `bodies` maps
    NAME to its text. Raises _ScriptError for a here-document that is malformed or never
    closes, before its line runs: a typo must not write half a file and report success.
    """
    i, n = 0, len(script)
    while i < n:
        line, mask, quote = [], [], None
        while i < n:
            c = script[i]
            if quote:
                if c == quote:
                    quote = None
                elif c == "\\" and quote == '"' and i + 1 < n:
                    line.append(c)
                    mask.append(" ")
                    i += 1
                    c = script[i]
                line.append(c)
                mask.append(" " if quote or c in "'\"" else c)
                i += 1
                continue
            if c == "\\" and i + 1 < n:
                if script[i + 1] == "\n":
                    i += 2
                    continue
                line.append(c + script[i + 1])
                mask.append("  ")
                i += 2
                continue
            if c == "#" and (not line or line[-1][-1:].isspace()):
                while i < n and script[i] != "\n":
                    i += 1
                continue
            if c == "\n":
                i += 1
                break
            if c in "'\"":
                quote = c
            line.append(c)
            mask.append(" " if c in "'\"" else c)
            i += 1
        text, masked = "".join(line), "".join(mask)
        # Each `<<` outside quotes (the mask blanks quoted text, never a bare `<`), in order.
        found = [m for m in _HEREDOC.finditer(text) if masked[m.start()] == "<" and masked[m.start() + 1] == "<"]
        if not found:
            yield text, {}
            continue
        out, bodies, last = [], {}, 0
        for k, m in enumerate(found):
            if text[m.end(): m.end() + 1] == "<" or text[m.start() + 2: m.start() + 3] == "<":
                raise _ScriptError("here-strings (<<<) are not supported: pipe the text in instead (printf '%s\\n' ... | command)")
            word = next((g for g in m.group(2, 3, 4) if g is not None), None)
            if not word:
                raise _ScriptError(f"syntax error: `<<` needs a delimiter word, as in <<'EOF', in: {text.strip()}")
            if m.group(4) is not None and not re.fullmatch(r"[A-Za-z0-9_.+-]+", word):
                raise _ScriptError(f"unsupported here-document delimiter `{word}`: use a plain word such as EOF (quote it, <<'EOF', to keep the body as written)")
            strip_tabs, body, closed = m.group(1) == "-", [], False
            while i < n:
                end = script.find("\n", i)
                raw = script[i:] if end < 0 else script[i:end]
                i = n if end < 0 else end + 1
                seen = raw.lstrip("\t") if strip_tabs else raw
                if seen == word:
                    closed = True
                    break
                body.append(seen)
            if not closed:
                raise _ScriptError(
                    f"here-document never closed: no line `{word}` after `{text.strip()}`. "
                    "Nothing in that command ran, so no file was written: end the body with a line that is just the delimiter."
                )
            name = _HEREDOC_NAME.format(k)
            bodies[name] = "\n".join(body) + ("\n" if body else "")
            out.append(text[last: m.start()] + f" < {name} ")
            last = m.end()
        out.append(text[last:])
        yield "".join(out), bodies


def _clip(text):
    if len(text) <= MAX_OUTPUT:
        return text
    return text[:MAX_OUTPUT] + f"\n[... {len(text) - MAX_OUTPUT} more characters cut ...]"


async def _load_imports(source):
    """Fetch the Pyodide packages a script imports (numpy, PIL, ...) before it runs.

    Returns why they could not be fetched, or None. Not in a browser (tests) is None:
    the import says what is missing. A download that failed is said, so the run
    turns to the standard library instead of retrying pip.
    """
    try:
        import pyodide_js  # type: ignore
    except ImportError:
        return None
    # Pyodide logs a failed download and carries on, so its errors are collected here.
    errors = []
    try:
        from pyodide.ffi import create_proxy, to_js  # type: ignore
        from js import Object  # type: ignore

        on_error = create_proxy(lambda msg: errors.append(str(msg)))
        on_message = create_proxy(lambda msg: None)
        try:
            options = to_js({"errorCallback": on_error, "messageCallback": on_message}, dict_converter=Object.fromEntries)
            await pyodide_js.loadPackagesFromImports(source, options)
        finally:
            on_error.destroy()
            on_message.destroy()
    except Exception as e:  # noqa: BLE001 - any failure is reported, not raised
        errors.append(str(e) or type(e).__name__)
    lines = [line.strip() for e in errors for line in e.splitlines() if line.strip()]
    return "; ".join(lines)[:300] if lines else None


async def run_python(code=None, path=None, module=None, args=(), stdin=""):
    """Run Python as `python` would; returns (stdout, stderr, exit code)."""
    if path is not None:
        with open(path, encoding="utf-8") as f:
            source = f.read()
    elif module is not None:
        source = f"import {module}"
    else:
        source = code or ""
    load_failed = await _load_imports(source)
    out, err = io.StringIO(), io.StringIO()
    old_argv, old_stdin = sys.argv, sys.stdin
    sys.argv = [path or ("-m" if module else "-c")] + list(args)
    sys.stdin = io.StringIO(stdin)
    exit_code = 0
    try:
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            try:
                if path is not None:
                    runpy.run_path(path, run_name="__main__")
                elif module is not None:
                    runpy.run_module(module, run_name="__main__", alter_sys=True)
                else:
                    exec(compile(source, "<string>", "exec"), {"__name__": "__main__"})
            except SystemExit as e:
                exit_code = e.code if isinstance(e.code, int) else (0 if e.code is None else 1)
                if e.code is not None and not isinstance(e.code, int):
                    print(e.code, file=sys.stderr)
            except BaseException as e:
                # Without this sandbox's own frame: the trace starts in the user's code.
                tb = e.__traceback__.tb_next if e.__traceback__ else None
                traceback.print_exception(type(e), e, tb)
                exit_code = 1
    finally:
        sys.argv, sys.stdin = old_argv, old_stdin
    errors = err.getvalue()
    if load_failed and exit_code != 0 and "ModuleNotFoundError" in errors:
        errors += (
            "\n[The sandbox could not load the packages this script imports ("
            + load_failed
            + "). It has no internet access and loads only the packages it ships (pip list shows them), "
            "so pip will not help. Use one of those, or the standard library (zlib, struct, json, csv, statistics, math).]\n"
        )
    return out.getvalue(), errors, exit_code


def _flags(args, allowed):
    """Split leading -abc flags (in `allowed`) from the operands."""
    flags, rest = set(), []
    for a in args:
        if a.startswith("-") and len(a) > 1 and not rest and all(c in allowed for c in a[1:]):
            flags.update(a[1:])
        else:
            rest.append(a)
    return flags, rest


def _read_inputs(names, stdin):
    if not names:
        return [stdin]
    texts = []
    for n in names:
        if os.path.isdir(n):
            raise ShellError(f"{n}: Is a directory")
        with open(n, encoding="utf-8", errors="replace") as f:
            texts.append(f.read())
    return texts


def _count_flag(args, default=10):
    n, rest, i = default, [], 0
    while i < len(args):
        a = args[i]
        if a == "-n" and i + 1 < len(args):
            n = int(args[i + 1])
            i += 2
            continue
        if a.startswith("-") and a[1:].isdigit():
            n = int(a[1:])
        else:
            rest.append(a)
        i += 1
    return n, rest


class Shell:
    async def builtin(self, name, args, stdin):
        """One command: returns (stdout, stderr, code)."""
        if name in ("python", "python3"):
            if not args:
                return await run_python(code=stdin)
            # `python3 - <<'PY'`: the program is the input, and what follows `-` its arguments.
            if args[0] == "-":
                return await run_python(code=stdin, args=args[1:])
            if args[0] == "-c" and len(args) > 1:
                return await run_python(code=args[1], args=args[2:], stdin=stdin)
            if args[0] == "-m" and len(args) > 1:
                if args[1] == "pip":
                    return await self.builtin("pip", args[2:], stdin)
                return await run_python(module=args[1], args=args[2:], stdin=stdin)
            if args[0] in ("-V", "--version"):
                return f"Python {sys.version.split()[0]}\n", "", 0
            return await run_python(path=args[0], args=args[1:], stdin=stdin)
        if name in ("pip", "pip3"):
            available = sorted(AVAILABLE_PACKAGES, key=str.lower)
            known = {_pkg_name(p): p for p in available}
            if args[:1] == ["install"] and len(args) > 1:
                pkgs = [a for a in args[1:] if not a.startswith("-")]
                missing = [p for p in pkgs if _pkg_name(p) not in known]
                if missing:
                    raise ShellError(
                        f"pip install {' '.join(missing)}: not available. This sandbox has no internet access, so it cannot "
                        f"download packages; it can load only these: {', '.join(available) or 'none'}. "
                        "Use one of those, or the standard library."
                    )
                names = [known[_pkg_name(p)] for p in pkgs]
                try:
                    import pyodide_js  # type: ignore
                except ImportError:
                    raise ShellError("pip install: packages load only in the browser")
                await pyodide_js.loadPackage(names)
                return f"Installed: {' '.join(names)}\n", "", 0
            if args[:1] == ["list"]:
                return "".join(f"{p}\n" for p in available), "", 0
            raise ShellError("pip: only `pip install <package>` and `pip list` work here")
        if name == "help":
            return HELP + "\n", "", 0
        if name == "true":
            return "", "", 0
        if name == "false":
            return "", "", 1
        if name == "printf":
            if not args:
                raise ShellError("printf: usage: printf FORMAT [ARGUMENTS...]")
            fmt = args[0].encode().decode("unicode_escape")
            values = args[1:]
            try:
                return (fmt % tuple(values)) if values else fmt.replace("%%", "%"), "", 0
            except TypeError:
                return fmt + " ".join(values), "", 0
        if name == "which":
            known = {"ls", "cat", "echo", "printf", "pwd", "cd", "mkdir", "rm", "rmdir", "mv", "cp", "touch", "head", "tail",
                     "wc", "grep", "find", "sort", "uniq", "python", "python3", "pip", "pip3", "which", "basename",
                     "dirname", "date", "help", "true", "false"}
            found = [f"/bin/{a}" for a in args if a in known]
            return "\n".join(found) + ("\n" if found else ""), "", 0 if len(found) == len(args) else 1
        if name == "basename":
            return (os.path.basename(args[0].rstrip("/")) if args else "") + "\n", "", 0
        if name == "dirname":
            return (os.path.dirname(args[0].rstrip("/")) or "." if args else ".") + "\n", "", 0
        if name == "date":
            return time.strftime("%a %b %d %H:%M:%S UTC %Y", time.gmtime()) + "\n", "", 0
        if name == "pwd":
            return os.getcwd() + "\n", "", 0
        if name == "cd":
            target = args[0] if args else HOME
            os.chdir(os.path.expanduser(target) if target != "~" else HOME)
            return "", "", 0
        if name == "echo":
            newline = True
            if args[:1] == ["-n"]:
                newline, args = False, args[1:]
            return " ".join(args) + ("\n" if newline else ""), "", 0
        if name == "ls":
            flags, paths = _flags(args, "laR1h")
            paths = paths or ["."]
            lines = []
            for p in paths:
                if not os.path.exists(p):
                    raise ShellError(f"ls: cannot access '{p}': No such file or directory", 2)
                if os.path.isfile(p):
                    lines.append(p)
                    continue
                walk = os.walk(p) if "R" in flags else [(p, None, None)]
                for d, _, _ in walk:
                    names = sorted(os.listdir(d))
                    if "a" not in flags:
                        names = [n for n in names if not n.startswith(".")]
                    if len(paths) > 1 or "R" in flags:
                        lines.append(f"{d}:")
                    for n in names:
                        full = os.path.join(d, n)
                        if "l" in flags:
                            kind = "d" if os.path.isdir(full) else "-"
                            size = os.path.getsize(full) if os.path.isfile(full) else 0
                            lines.append(f"{kind} {size:>10} {n}")
                        else:
                            lines.append(n + ("/" if os.path.isdir(full) else ""))
            return "\n".join(lines) + ("\n" if lines else ""), "", 0
        if name == "cat":
            return "".join(_read_inputs(args, stdin)), "", 0
        if name == "mkdir":
            flags, paths = _flags(args, "p")
            for p in paths:
                os.makedirs(p, exist_ok=True) if "p" in flags else os.mkdir(p)
            return "", "", 0
        if name == "touch":
            for p in args:
                with open(p, "a"):
                    os.utime(p)
            return "", "", 0
        if name == "rm":
            flags, paths = _flags(args, "rfR")
            for p in paths:
                if os.path.isdir(p) and not os.path.islink(p):
                    if not ({"r", "R"} & flags):
                        raise ShellError(f"rm: cannot remove '{p}': Is a directory")
                    shutil.rmtree(p)
                elif os.path.exists(p) or os.path.islink(p):
                    os.remove(p)
                elif "f" not in flags:
                    raise ShellError(f"rm: cannot remove '{p}': No such file or directory")
            return "", "", 0
        if name == "rmdir":
            for p in args:
                os.rmdir(p)
            return "", "", 0
        if name in ("mv", "cp"):
            flags, paths = _flags(args, "rRf")
            if len(paths) < 2:
                raise ShellError(f"{name}: missing destination")
            *srcs, dest = paths
            for s in srcs:
                target = os.path.join(dest, os.path.basename(s)) if os.path.isdir(dest) else dest
                if name == "mv":
                    shutil.move(s, target)
                elif os.path.isdir(s):
                    if not ({"r", "R"} & flags):
                        raise ShellError(f"cp: -r not specified; omitting directory '{s}'")
                    shutil.copytree(s, target, dirs_exist_ok=True)
                else:
                    shutil.copy2(s, target)
            return "", "", 0
        if name in ("head", "tail"):
            n, names = _count_flag(args)
            out = []
            for text in _read_inputs(names, stdin):
                lines = text.splitlines(keepends=True)
                out.extend(lines[:n] if name == "head" else lines[-n:] if n else [])
            return "".join(out), "", 0
        if name == "wc":
            flags, names = _flags(args, "lwc")
            rows = []
            for label, text in zip(names or [""], _read_inputs(names, stdin)):
                counts = {"l": text.count("\n"), "w": len(text.split()), "c": len(text.encode())}
                shown = [str(counts[k]) for k in "lwc" if not flags or k in flags]
                rows.append(" ".join(shown + ([label] if label else [])))
            return "\n".join(rows) + "\n", "", 0
        if name == "grep":
            flags, rest = _flags(args, "inrvlc")
            if not rest:
                raise ShellError("grep: no pattern")
            import re

            pattern = re.compile(rest[0], re.IGNORECASE if "i" in flags else 0)
            targets = rest[1:]
            if "r" in flags:
                files = []
                for t in targets or ["."]:
                    for d, _, fs in os.walk(t):
                        files += [os.path.join(d, f) for f in fs]
                targets = files
            out, found = [], False
            sources = [(t, _read_inputs([t], "")[0]) for t in targets] if targets else [("", stdin)]
            for label, text in sources:
                hits = 0
                for i, line in enumerate(text.splitlines(), 1):
                    if bool(pattern.search(line)) != ("v" in flags):
                        hits += 1
                        found = True
                        if "l" in flags or "c" in flags:
                            continue
                        prefix = (f"{label}:" if len(sources) > 1 else "") + (f"{i}:" if "n" in flags else "")
                        out.append(prefix + line)
                if "l" in flags and hits:
                    out.append(label)
                if "c" in flags:
                    out.append((f"{label}:" if len(sources) > 1 else "") + str(hits))
            return "\n".join(out) + ("\n" if out else ""), "", 0 if found else 1
        if name == "find":
            root = args[0] if args and not args[0].startswith("-") else "."
            pattern = args[args.index("-name") + 1] if "-name" in args else "*"
            want = args[args.index("-type") + 1] if "-type" in args else None
            out = []
            for d, dirs, fs in os.walk(root):
                for n, is_dir in [(x, True) for x in dirs] + [(x, False) for x in fs]:
                    if want == "f" and is_dir or want == "d" and not is_dir:
                        continue
                    if fnmatch.fnmatch(n, pattern):
                        out.append(os.path.join(d, n))
            return "\n".join(out) + ("\n" if out else ""), "", 0
        if name == "sort":
            flags, names = _flags(args, "rnu")
            lines = "".join(_read_inputs(names, stdin)).splitlines()
            key = (lambda s: float(s.split()[0]) if s.split() and s.split()[0].replace(".", "", 1).lstrip("-").isdigit() else 0.0) if "n" in flags else None
            lines = sorted(set(lines) if "u" in flags else lines, key=key, reverse="r" in flags)
            return "\n".join(lines) + ("\n" if lines else ""), "", 0
        if name == "uniq":
            lines, out = "".join(_read_inputs(args, stdin)).splitlines(), []
            for line in lines:
                if not out or out[-1] != line:
                    out.append(line)
            return "\n".join(out) + ("\n" if out else ""), "", 0
        raise ShellError(
            f"{name}: command not found. This sandbox has a small shell and real Python: "
            "run `help` for the commands, and do anything else in Python (python -c '...').",
            127,
        )

    async def run(self, script):
        """A command line or a script: returns (output, exit code). stdout and stderr together, as a terminal shows them."""
        output, code = [], 0
        lines = _commands(script)
        while True:
            try:
                line, bodies = next(lines)
            except StopIteration:
                break
            except _ScriptError as e:
                # As sh does on a syntax error: stop here; what ran before stays done.
                output.append(f"{e}\n")
                code = 2
                break
            if not line.strip():
                continue
            out, code = await self._line(line, bodies)
            output.append(out)
        return _clip("".join(output)), code

    async def _line(self, line, bodies=None):
        """One command line. `bodies` are its here-documents, by the names that stand for them."""
        try:
            lex = shlex.shlex(line, posix=True, punctuation_chars="|&;<>")
            lex.whitespace_split = True
            lex.commenters = "#"
            tokens = list(lex)
        except ValueError as e:
            return f"syntax error: {e}\n", 2
        # Split into and-or lists: [(op, pipeline_tokens)].
        chain, current, op = [], [], None
        for t in tokens:
            if t in ("&&", "||", ";"):
                chain.append((op, current))
                current, op = [], t
            else:
                current.append(t)
        chain.append((op, current))
        output, code = [], 0
        for op, part in chain:
            if not part:
                continue
            if op == "&&" and code != 0 or op == "||" and code == 0:
                continue
            out, code = await self._pipeline(part, bodies or {})
            output.append(out)
        return "".join(output), code

    async def _pipeline(self, tokens, bodies=None):
        stages, current = [], []
        for t in tokens:
            if t == "|":
                stages.append(current)
                current = []
            else:
                current.append(t)
        stages.append(current)
        stdin, errors, code = "", [], 0
        bodies = bodies or {}
        for i, stage in enumerate(stages):
            args, redirect, mode, infile = [], None, "w", None
            it = iter(stage)
            for t in it:
                if t in (">", ">>"):
                    redirect, mode = next(it, None), "a" if t == ">>" else "w"
                elif t == "<":
                    infile = next(it, None)
                else:
                    args.append(t)
            if infile in bodies:
                # A here-document: the input of this command, the one that wrote `<<`.
                stdin = bodies[infile]
            elif infile:
                with open(infile, encoding="utf-8", errors="replace") as f:
                    stdin = f.read()
            if not args:
                stdin = ""
                continue
            try:
                out, err, code = await self.builtin(args[0], args[1:], stdin)
            except ShellError as e:
                out, err, code = "", f"{e}\n", e.code
            except FileNotFoundError as e:
                out, err, code = "", f"{args[0]}: {e.filename}: No such file or directory\n", 1
            except Exception as e:
                out, err, code = "", f"{args[0]}: {e}\n", 1
            errors.append(err)
            if redirect:
                with open(redirect, mode, encoding="utf-8") as f:
                    f.write(out)
                out = ""
            stdin = out
        return "".join(errors) + stdin, code


SHELL = Shell()


def _numbered(text, offset=1, limit=None):
    lines = text.split("\n")
    start = max(offset, 1) - 1
    chosen = lines[start:start + limit] if limit else lines[start:]
    return "\n".join(f"{start + i + 1}\t{line}" for i, line in enumerate(chosen))


async def call(tool, payload):
    """One tool call from the run. Returns a JSON string: {"ok": true, "output": ...} or {"ok": false, "error": ...}."""
    try:
        inp = json.loads(payload)
        output = await _call(tool, inp)
        return json.dumps({"ok": True, "output": _clip(output)})
    except Exception as e:
        message = str(e) or e.__class__.__name__
        if isinstance(e, FileNotFoundError):
            message = f"No such file or directory: {e.filename}"
        return json.dumps({"ok": False, "error": message})


async def _call(tool, inp):
    if tool == "shell":
        cwd = inp.get("cwd")
        before = os.getcwd()
        try:
            if cwd:
                os.chdir(cwd)
            t0 = time.time()
            out, code = await SHELL.run(str(inp.get("command", "")))
        finally:
            if cwd:
                os.chdir(before)
        if code != 0:
            return f"Exit {code}:\n{out}" if out else f"Exit {code}: (no output)"
        return out or "(no output)"
    if tool == "run_code":
        if inp.get("language", "python") != "python":
            raise ValueError("Only Python runs in this sandbox. Write the script in Python.")
        t0 = time.time()
        out, err, code = await run_python(code=inp.get("code", ""), args=inp.get("args") or [])
        ms = int((time.time() - t0) * 1000)
        if code != 0:
            return f"Execution failed ({ms}ms):\nStdout: {out}\nStderr: {err}"
        return f"Execution successful ({ms}ms):\nStdout: {out}" + (f"\nStderr: {err}" if err else "")
    path = inp.get("path") or "."
    if tool == "file_read":
        if os.path.isdir(path):
            raise ValueError(f"{path} is a directory; use file_list")
        with open(path, encoding="utf-8", errors="replace") as f:
            text = f.read()
        return _numbered(text, int(inp.get("offset") or 1), int(inp["limit"]) if inp.get("limit") else None)
    if tool == "file_write":
        content = inp.get("content", "")
        d = os.path.dirname(path)
        if d:
            os.makedirs(d, exist_ok=True)
        if inp.get("encoding") == "base64":
            data = base64.b64decode(content)
            with open(path, "wb") as f:
                f.write(data)
            return f"Written {len(data)} bytes to {path}"
        with open(path, "w", encoding="utf-8") as f:
            f.write(content)
        return f"Written {len(content)} characters to {path}"
    if tool == "file_edit":
        with open(path, encoding="utf-8") as f:
            text = f.read()
        old, new = inp.get("old_string", ""), inp.get("new_string", "")
        count = text.count(old) if old else 0
        if count == 0:
            raise ValueError(f"old_string not found in {path}")
        if count > 1 and not inp.get("replace_all"):
            raise ValueError(f"old_string appears {count} times in {path}; give more context or set replace_all")
        text = text.replace(old, new) if inp.get("replace_all") else text.replace(old, new, 1)
        with open(path, "w", encoding="utf-8") as f:
            f.write(text)
        return f"Edited {path}"
    if tool == "file_list":
        names = sorted(os.listdir(path))
        return "\n".join(n + ("/" if os.path.isdir(os.path.join(path, n)) else "") for n in names) or "(empty directory)"
    if tool == "file_delete":
        if os.path.isdir(path):
            os.rmdir(path)
        else:
            os.remove(path)
        return f"Deleted {path}"
    raise ValueError(f"Unknown tool: {tool}")


def list_files():
    """Every file under HOME, for the user's file list: [{path, size}]."""
    out = []
    for d, _, fs in os.walk(HOME):
        for n in fs:
            full = os.path.join(d, n)
            # A link that leads nowhere is not a file, and must not keep the others from being listed.
            if os.path.isfile(full):
                out.append({"path": os.path.relpath(full, HOME), "size": os.path.getsize(full)})
    return json.dumps(sorted(out, key=lambda x: x["path"]))
