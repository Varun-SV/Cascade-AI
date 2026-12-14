// The tools a browser sandbox offers a run: the names and inputs of Cascade's own
// file, shell and code tools, so a model uses them as it would anywhere else. They
// go to the server in the sandbox's `ready` frame (workspace protocol).

export interface SandboxToolDefinition {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

const str = (description: string) => ({ type: 'string', description });

export const PYTHON_SANDBOX_TOOLS: SandboxToolDefinition[] = [
  {
    name: 'shell',
    description: `Run a command in the sandbox shell in the user's browser. It has ls, cat, echo, printf, mkdir, rm, mv, cp, head, tail, wc, grep, find, sort, uniq, python, and pip install for the packages it ships (pip list; there is no internet), with pipes, > and >> redirects, here-documents (cat > page.html <<'EOF' … EOF, python3 - <<'PY' … PY), && || and ;, one command per line. Run \`help\` for the list; do anything else in Python.`,
    inputSchema: {
      type: 'object',
      properties: { command: str('The command line to run'), cwd: str('Working directory (optional)') },
      required: ['command'],
    },
  },
  {
    name: 'run_code',
    description: 'Run a Python script in the sandbox (Python 3 in WebAssembly). numpy, pandas, Pillow, matplotlib, scipy and other common packages load when imported. Files are the sandbox\'s, in the current directory.',
    inputSchema: {
      type: 'object',
      properties: {
        language: { type: 'string', enum: ['python'], description: 'Only python runs here' },
        code: str('The complete source code to execute'),
        args: { type: 'array', items: { type: 'string' }, description: 'Command line arguments for the script' },
      },
      required: ['language', 'code'],
    },
  },
  {
    name: 'file_read',
    description: 'Read a text file in the sandbox. Returns its lines, numbered.',
    inputSchema: {
      type: 'object',
      properties: {
        path: str('Path to the file'),
        offset: { type: 'number', description: 'Line number to start reading from (1-indexed)' },
        limit: { type: 'number', description: 'Maximum number of lines to read' },
      },
      required: ['path'],
    },
  },
  {
    name: 'file_write',
    description: 'Write a file in the sandbox, creating folders as needed. Overwrites existing content. Set encoding to base64 for binary content.',
    inputSchema: {
      type: 'object',
      properties: {
        path: str('Path to write to'),
        content: str('Content to write'),
        encoding: { type: 'string', enum: ['utf8', 'base64'], description: 'utf8 (default) or base64 for binary content' },
      },
      required: ['path', 'content'],
    },
  },
  {
    name: 'file_edit',
    description: 'Replace a specific string in a sandbox file with a new string. The old_string must match exactly.',
    inputSchema: {
      type: 'object',
      properties: {
        path: str('Path to the file to edit'),
        old_string: str('The exact string to find and replace'),
        new_string: str('The replacement string'),
        replace_all: { type: 'boolean', description: 'Replace all occurrences (default: false)' },
      },
      required: ['path', 'old_string', 'new_string'],
    },
  },
  {
    name: 'file_list',
    description: 'List files and folders in a sandbox directory (the current one when left out).',
    inputSchema: { type: 'object', properties: { path: str('Path to list') }, required: [] },
  },
  {
    name: 'file_delete',
    description: 'Delete a file or empty folder in the sandbox.',
    inputSchema: { type: 'object', properties: { path: str('Path to delete') }, required: ['path'] },
  },
];

/**
 * The Linux VM's tools (linuxWorker.ts, vm/agent.py): the same names and inputs, run for
 * real in a small Alpine Linux, with bash, coreutils and Python 3. What differs is said.
 */
export const LINUX_SANDBOX_TOOLS: SandboxToolDefinition[] = PYTHON_SANDBOX_TOOLS.map((t) => {
  if (t.name === 'shell') {
    return {
      ...t,
      description: 'Run a bash command in a Linux VM in the user\'s browser (Alpine Linux, 32-bit): bash, coreutils, grep, sed, awk, find, tar, gzip, xz, jq, bc, diff, file and Python 3. Each call starts in /home/sandbox (or cwd). No network, and no package installs.',
    };
  }
  if (t.name === 'run_code') {
    return {
      ...t,
      description: 'Run a Python 3 or bash script in the Linux VM. Python has its standard library only (no numpy or Pillow here); files are the VM\'s, under /home/sandbox.',
      inputSchema: {
        ...t.inputSchema,
        properties: {
          ...(t.inputSchema['properties'] as Record<string, unknown>),
          language: { type: 'string', enum: ['python', 'bash'], description: 'python or bash' },
          stdin: { type: 'string', description: 'Text passed to the script on standard input (optional)' },
        },
      },
    };
  }
  return { ...t, description: t.description.replace(/the sandbox/gi, 'the Linux VM').replace(/a sandbox/gi, 'a Linux VM') };
});
