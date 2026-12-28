'use strict';

// Executed by VS Code's Extension Development Host, never by node --test.
const assert = require('node:assert/strict');
const vscode = require('vscode');
const manifest = require('../package.json');

exports.run = async function run() {
  const id = manifest.publisher + '.' + manifest.name;
  const extension = vscode.extensions.getExtension(id);
  assert.ok(extension, 'VS Code discovered ' + id);
  await vscode.commands.executeCommand('cascadeAi.demo');
  assert.ok(extension.isActive, 'The demo command activated the extension');
  const available = await vscode.commands.getCommands(true);
  for (const item of manifest.contributes.commands) assert.ok(available.includes(item.command), item.command);
  const hasDemo = () => vscode.window.tabGroups.all.some(group => group.tabs.some(tab => tab.label === 'Cascade AI · Demo'));
  for (let i = 0; i < 60 && !hasDemo(); i++) await new Promise(resolve => setTimeout(resolve, 100));
  assert.ok(hasDemo(), 'The offline report opened in an editor tab');
  await vscode.commands.executeCommand('cascadeAi.actions.focus');
  console.log('Cascade AI activated, displayed a report and opened the activity view.');
};
