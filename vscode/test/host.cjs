'use strict';

// Executed by VS Code's Extension Development Host, never by node --test.
const assert = require('node:assert/strict');
const vscode = require('vscode');
const manifest = require('../package.json');

exports.run = async function run() {
  const id = manifest.publisher + '.' + manifest.name;
  const extension = vscode.extensions.getExtension(id);
  assert.ok(extension, 'VS Code discovered ' + id);
  const fs = require('node:fs');
  const path = require('node:path');
  for (const file of ['media/sidebar.html', 'media/sidebar.css', 'media/sidebar.js', 'media/icon.png',
    'auth.js', 'activity.js', 'media/activity.js', 'chat.js', 'context.js', 'stream.js', 'private.js', 'project.js', 'project-worker.js', 'access.js', 'memory.js', 'local.js', 'place.js', 'network.js', 'options.js', 'preview.js', 'media/preview.js']) {
    assert.ok(fs.existsSync(path.join(extension.extensionPath, file)), 'Installed ' + file);
  }
  assert.equal(extension.packageJSON.version, manifest.version);
  await vscode.commands.executeCommand('cascadeAi.demo');
  assert.ok(extension.isActive, 'The demo command activated the extension');
  const available = await vscode.commands.getCommands(true);
  for (const item of manifest.contributes.commands) assert.ok(available.includes(item.command), item.command);
  const hasDemo = () => vscode.window.tabGroups.all.some(group => group.tabs.some(tab => tab.label === 'Cascade AI · Demo'));
  for (let i = 0; i < 60 && !hasDemo(); i++) await new Promise(resolve => setTimeout(resolve, 100));
  assert.ok(hasDemo(), 'The offline report opened in an editor tab');
  // A run reads the open project: the installed files, VS Code's own workspace and a real thread.
  const { openFolders, projectSession } = require(path.join(extension.extensionPath, 'access.js'));
  const answers = [];
  const reading = projectSession({
    folders: openFolders(vscode.workspace), workspace: vscode.workspace, owner: 'me', account: async () => ({ id: 'me', access: 'none' }), signal: new AbortController().signal,
    send: async (_, options) => { answers.push(JSON.parse(options.body).frame); return new Response(null, { status: 204 }); },
  });
  reading.take({ key: 'k', open: true });
  reading.take({ key: 'k', frame: JSON.stringify({ v: 1, t: 'call', id: 'find', tool: 'glob', input: { pattern: '**/*' } }) });
  for (let i = 0; i < 100 && answers.length < 2; i++) await new Promise(resolve => setTimeout(resolve, 100));
  reading.dispose();
  assert.equal(answers[0]?.label, 'sample');
  assert.match(answers[1]?.output || answers[1]?.error || 'no answer', /average\.js/);
  await vscode.commands.executeCommand('cascadeAi.openChat');
  await vscode.commands.executeCommand('cascadeAi.newChat');
  await vscode.commands.executeCommand('cascadeAi.history');
  await vscode.commands.executeCommand('cascadeAi.latest');
  const demoCount = () => vscode.window.tabGroups.all.flatMap(group => group.tabs).filter(tab => tab.label === 'Cascade AI · Demo').length;
  assert.equal(demoCount(), 1);
  await vscode.commands.executeCommand('cascadeAi.clear');
  for (let i = 0; i < 60 && hasDemo(); i++) await new Promise(resolve => setTimeout(resolve, 100));
  assert.equal(demoCount(), 0, 'Clearing the saved answer closes the report');
  console.log('VS Code ' + vscode.version + ' passed activation, sidebar, demo, reopen and clear checks.');
};
