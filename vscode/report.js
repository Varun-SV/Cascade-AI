'use strict';

const { tasks } = require('./cascade');

const demo = {
  offline: true,
  language: 'javascript',
  code: 'function average(values) {\n  return values.reduce((sum, value) => sum + value, 0) / values.length;\n}',
  answer: [
    '## Empty input returns NaN',
    'Calling average([]) divides zero by zero. If the empty list should average to zero, handle it before dividing.',
    '## Suggested fix',
    '~~~javascript',
    'function average(values) {',
    '  if (values.length === 0) return 0;',
    '  return values.reduce((sum, value) => sum + value, 0) / values.length;',
    '}',
    '~~~',
    '## Regression checks',
    '~~~javascript',
    'console.assert(average([]) === 0);',
    'console.assert(average([2, 4]) === 3);',
    '~~~',
  ].join('\n'),
};

function escape(value) {
  return String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

// Only headings, emphasis and fenced code. Model text can never create links,
// load remote images, run scripts, or invoke VS Code commands.
function renderAnswer(text) {
  const out = [];
  let fence = '', lines = [];
  for (const line of text.split(/\r?\n/)) {
    const start = line.match(/^\s*(\x60{3,}|~{3,})/);
    if (fence) {
      if (line.trim() === fence) {
        out.push('<pre><code>' + escape(lines.join('\n')) + '</code></pre>');
        fence = '';
        lines = [];
      } else lines.push(line);
    } else if (start) {
      fence = start[1];
    } else if (line.trim()) {
      const heading = /^#{1,6}\s+/.test(line);
      const content = escape(line.replace(/^#{1,6}\s+/, ''))
        .replace(/\x60([^\x60]+)\x60/g, '<code>$1</code>')
        .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
      out.push(heading ? '<h2>' + content + '</h2>' : '<p>' + content + '</p>');
    }
  }
  if (lines.length) out.push('<pre><code>' + escape(lines.join('\n')) + '</code></pre>');
  return out.join('\n');
}

function costText(cost) {
  if (!Number.isFinite(cost) || cost < 0) return 'Cost unavailable';
  return cost > 0 && cost < 0.0001 ? '< $0.0001' : '$' + cost.toFixed(4);
}

function runDetails({ info = {}, tokens, mode }) {
  const stats = [['Route', mode]];
  if (typeof info.tier === 'string') stats.push(['Tier', info.tier]);
  if (typeof info.model === 'string') stats.push(['Model', info.model]);
  if (Number.isSafeInteger(tokens) && tokens >= 0) stats.push(['Tokens', tokens.toLocaleString('en-US')]);
  stats.push(['Reported cost', costText(info.cost_usd)]);
  return '<dl>' + stats.map(([name, value]) =>
    '<div><dt>' + name + '</dt><dd>' + escape(value) + '</dd></div>').join('') + '</dl>';
}

function report(result) {
  const { code, language, offline, question, answer, source, task = 'review' } = result;
  const context = source ? source.name + ' · ' + source.detail : language;
  return '<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">' +
    '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; base-uri \'none\'; form-action \'none\'">' +
    '<meta name="viewport" content="width=device-width, initial-scale=1"><style>' + css +
    '</style></head><body><main><header><svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke-width="2.1" stroke-linecap="round" aria-hidden="true"><path d="M3.5 6 Q12 13 20.5 6" stroke="#9480fa"/><path d="M6.25 11 Q12 16.25 17.75 11" stroke="#609feb"/><path d="M9 16 Q12 19 15 16" stroke="#34bfcc"/></svg> Cascade AI<span>' +
    (offline ? 'Offline demo' : 'Cascade Cloud') + '</span></header>' +
    '<h1>' + tasks[task].label + '</h1>' + (question ? '<p>' + escape(question) + '</p>' : '') +
    (offline ? '<p class="hint">Sample answer · No network request or charge</p>' : runDetails(result)) +
    (result.info?.partial ? '<p class="warning" role="alert">Not all of the selection was read: it is too long for this model. Review a smaller part, or choose Balanced or Quality.</p>' : '') +
    '<details' + (offline ? ' open' : '') + '><summary>' +
    (offline ? 'Sample' : 'Sent selection') + ' · ' + escape(context) + '</summary><pre><code>' +
    escape(code) + '</code></pre></details><article>' + renderAnswer(answer) + '</article>' +
    '<footer>' + (offline ? 'To review your own code, select a snippet, right-click and choose Cascade AI → Review Selection.' :
      'Review suggestions before using them. Your files were left unchanged.') +
    '</footer></main></body></html>';
}

const css = [
  ':root{--rule:var(--vscode-widget-border,var(--vscode-panel-border));--muted:var(--vscode-descriptionForeground);--accent:var(--vscode-textLink-foreground)}',
  'body{font:var(--vscode-font-size)/1.65 var(--vscode-font-family);color:var(--vscode-editor-foreground);background:var(--vscode-editor-background)}',
  'main{max-width:760px;margin:auto;padding:20px clamp(0px,3vw,36px);overflow-wrap:anywhere}',
  'header{display:flex;gap:8px;align-items:center;font-weight:600;border-bottom:1px solid var(--rule);padding-bottom:14px;flex-wrap:wrap}',
  'header span{margin-left:auto;font-size:.9em;color:var(--muted);font-weight:400}',
  'h1,h2{line-height:1.3;font-weight:600}h1{font-size:1.7em;margin:1.2em 0 .5em}h2{font-size:1.16em;margin:1.6em 0 .5em}',
  'p{margin:.5em 0}details{margin:20px 0}summary{cursor:pointer;color:var(--vscode-textLink-foreground)}',
  'pre,code{font-family:var(--vscode-editor-font-family);font-size:var(--vscode-editor-font-size);background:var(--vscode-textCodeBlock-background)}',
  'pre{white-space:pre-wrap;tab-size:2;line-height:1.55;padding:14px 16px;border-left:2px solid var(--accent);border-radius:2px}',
  'details pre{border-color:var(--rule)}dl{display:flex;flex-wrap:wrap;gap:12px 28px}dd{margin:0;font-variant-numeric:tabular-nums;font-weight:600}',
  '.warning{border-left:2px solid var(--vscode-editorWarning-foreground,#cca700);padding:4px 12px}',
  'dt,.hint,footer{color:var(--muted);font-size:.93em}footer{border-top:1px solid var(--rule);margin-top:30px;padding-top:14px}',
].join('\n');

module.exports = { report, demo, costText };
