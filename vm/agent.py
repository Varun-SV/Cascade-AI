#!/usr/bin/env python3
"""The guest side of Cascade's Linux VM sandbox (cloud/web/src/sandbox/linux*.ts).

Runs as the VM's only program, on its serial port. Each request is one line from the
host: base64 of {"id", "tool", "input"}. Each answer is one line to the host: STX,
then base64 of {"id", "ok", "output" | "error"}. Anything else on the line (kernel
messages) is not STX-prefixed, so the host skips it.

The tools are the Python sandbox's (sandbox.py), with the same names and output
shapes, run for real: bash, coreutils and Python 3, on files under /home/sandbox.
There is no network in the VM.
"""
import base64
import json
import os
import shutil
import subprocess
import sys
import time

HOME = "/home/sandbox"
STX = "\x02"
MAX_OUTPUT = 100_000
CALL_LIMIT_S = 280  # The host stops waiting at 300 s and restarts the VM.
ENV = {
    "HOME": HOME,
    "PATH": "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin",
    "LANG": "C.UTF-8",
    "TERM": "dumb",
    "PYTHONDONTWRITEBYTECODE": "1",
}


def _clip(text):
    if len(text) <= MAX_OUTPUT:
        return text
    return text[:MAX_OUTPUT] + f"\n[... {len(text) - MAX_OUTPUT} more characters cut ...]"


def _path(p):
    """A path the run named: relative to the home folder, or absolute."""
    p = str(p or ".")
    return p if os.path.isabs(p) else os.path.normpath(os.path.join(HOME, p))


def _run(argv, stdin="", cwd=None):
    started = time.monotonic()
    try:
        r = subprocess.run(argv, cwd=cwd or HOME, env=ENV, input=stdin, capture_output=True, text=True,
                           errors="replace", timeout=CALL_LIMIT_S)
        return r.stdout, r.stderr, r.returncode, time.monotonic() - started
    except subprocess.TimeoutExpired as e:
        out = e.stdout.decode(errors="replace") if isinstance(e.stdout, bytes) else (e.stdout or "")
        err = e.stderr.decode(errors="replace") if isinstance(e.stderr, bytes) else (e.stderr or "")
        return out, err + f"\n[Stopped after {CALL_LIMIT_S} s.]", 124, time.monotonic() - started


def tool_shell(inp):
    cwd = _path(inp["cwd"]) if inp.get("cwd") else None
    out, err, code, _ = _run(["bash", "-c", str(inp.get("command", ""))], cwd=cwd)
    text = out + err
    return _clip(text if code == 0 else f"Exit {code}:\n{text}")


def tool_run_code(inp):
    language = str(inp.get("language", "python")).lower()
    code = str(inp.get("code", ""))
    args = [str(a) for a in inp.get("args") or []]
    if language in ("python", "python3", "py"):
        argv = ["python3", "-c", code, *args]
    elif language in ("bash", "sh", "shell"):
        argv = ["bash", "-c", code, "bash", *args]
    else:
        raise ValueError(f"This sandbox runs python and bash, not {language}.")
    out, err, code_, secs = _run(argv, str(inp.get("stdin", "")))
    head = f"Execution {'successful' if code_ == 0 else 'failed'} ({int(secs * 1000)}ms):"
    body = f"\nStdout: {out}" + (f"\nStderr: {err}" if err else "")
    return _clip(head + body)


def tool_file_read(inp):
    p = _path(inp.get("path"))
    with open(p, encoding="utf-8", errors="replace") as f:
        lines = f.read().splitlines()
    start = max(int(inp.get("offset") or 1), 1)
    limit = int(inp.get("limit") or 2000)
    shown = lines[start - 1:start - 1 + limit]
    return _clip("\n".join(f"{i:6}\t{line}" for i, line in enumerate(shown, start)))


def tool_file_write(inp):
    p = _path(inp.get("path"))
    os.makedirs(os.path.dirname(p) or HOME, exist_ok=True)
    content = inp.get("content", "")
    if inp.get("encoding") == "base64":
        data = base64.b64decode(content)
        with open(p, "wb") as f:
            f.write(data)
        return f"Wrote {len(data)} bytes to {inp.get('path')}"
    with open(p, "w", encoding="utf-8") as f:
        f.write(str(content))
    return f"Wrote {len(str(content))} characters to {inp.get('path')}"


def tool_file_edit(inp):
    p = _path(inp.get("path"))
    with open(p, encoding="utf-8") as f:
        text = f.read()
    old, new = str(inp.get("old_string", "")), str(inp.get("new_string", ""))
    count = text.count(old) if old else 0
    if count == 0:
        raise ValueError(f"old_string was not found in {inp.get('path')}.")
    if count > 1 and not inp.get("replace_all"):
        raise ValueError(f"old_string occurs {count} times in {inp.get('path')}: give more context, or set replace_all.")
    text = text.replace(old, new) if inp.get("replace_all") else text.replace(old, new, 1)
    with open(p, "w", encoding="utf-8") as f:
        f.write(text)
    return f"Edited {inp.get('path')}"


def tool_file_list(inp):
    p = _path(inp.get("path"))
    rows = []
    for name in sorted(os.listdir(p)):
        full = os.path.join(p, name)
        rows.append(f"{name}/" if os.path.isdir(full) else f"{name}\t{os.path.getsize(full)}")
    return "\n".join(rows) or "(empty)"


def tool_file_delete(inp):
    p = _path(inp.get("path"))
    if os.path.isdir(p) and not os.path.islink(p):
        shutil.rmtree(p)
    else:
        os.remove(p)
    return f"Deleted {inp.get('path')}"


def write_chunk(inp):
    """One piece of a large file the host sends in several lines: the serial port drops data
    on a line of more than about 100 KB, so linuxWorker.ts splits big writes into these."""
    p = _path(inp.get("path"))
    os.makedirs(os.path.dirname(p) or HOME, exist_ok=True)
    data = base64.b64decode(inp.get("data", ""))
    with open(p, "ab" if inp.get("append") else "wb") as f:
        f.write(data)
    return str(os.path.getsize(p))


def files_list(_inp):
    """Every file under the home folder, for the Files panel: [{path, size}]."""
    out = []
    for root, _dirs, names in os.walk(HOME):
        for n in names:
            full = os.path.join(root, n)
            try:
                out.append({"path": os.path.relpath(full, HOME), "size": os.path.getsize(full)})
            except OSError:
                pass
    return json.dumps(sorted(out, key=lambda r: r["path"]))


def files_read(inp):
    """A file's bytes, base64, for a download."""
    with open(_path(inp.get("path")), "rb") as f:
        return base64.b64encode(f.read()).decode()


TOOLS = {
    "shell": tool_shell, "run_code": tool_run_code, "file_read": tool_file_read, "file_write": tool_file_write,
    "file_edit": tool_file_edit, "file_list": tool_file_list, "file_delete": tool_file_delete,
    "_files": files_list, "_read": files_read, "_write_chunk": write_chunk,
}


def answer(fields, out):
    out.write(STX + base64.b64encode(json.dumps(fields).encode()).decode() + "\n")
    out.flush()


def handle(line):
    try:
        req = json.loads(base64.b64decode(line.strip()))
    except Exception:  # noqa: BLE001 - a garbled line is skipped, not fatal
        return None
    rid = req.get("id")
    fn = TOOLS.get(req.get("tool"))
    if fn is None:
        return {"id": rid, "ok": False, "error": f"This sandbox has no {req.get('tool')} tool."}
    try:
        return {"id": rid, "ok": True, "output": fn(req.get("input") or {})}
    except Exception as e:  # noqa: BLE001 - every failure goes back to the run as an error
        return {"id": rid, "ok": False, "error": f"{type(e).__name__}: {e}"}


def main(inp=sys.stdin, out=sys.stdout):
    os.makedirs(HOME, exist_ok=True)
    answer({"ready": True}, out)
    for line in inp:
        if not line.strip():
            continue
        reply = handle(line)
        if reply is not None:
            answer(reply, out)


if __name__ == "__main__":
    main()
