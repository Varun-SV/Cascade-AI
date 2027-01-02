import { WORK_SERVICES, workService } from '../../connections/catalog.js';
import { checkModelHere, unregisteredWork } from '../../connections/native.js';
import { openSystemBrowser } from '../../auth/chatgpt/index.js';
import { copilotClientId } from '../../auth/copilot/index.js';
import { connectHuggingFaceHere, nativeHuggingFace } from '../../auth/huggingface.js';
import { ConfigManager } from '../../config/index.js';
import { globalDir } from '../../config/project-state.js';
import { connectReadApp, removeReadApp } from '../../mcp/connect-read.js';
import { APP_CONNECTIONS, legacyAtlassian, readConnection } from '../../mcp/directory.js';
import { discoverMcpTools } from '../../mcp/discover.js';
import type { CascadeConfig } from '../../types.js';
import { printable } from '../../utils/printable.js';
import { chatgptSigninCommand, chatgptSignoutCommand } from './chatgpt.js';
import { copilotSigninCommand, copilotSignoutCommand } from './copilot.js';
import { openRouterSigninCommand, openRouterSignoutCommand } from './openrouter.js';

type Progress = (text: string) => void;
export function connectionRows(config: CascadeConfig, query = '') {
  const ai = [
    ['openrouter', 'OpenRouter'], ['chatgpt', 'ChatGPT plan'], ['huggingface', 'Hugging Face'],
    ...(copilotClientId() ? [['copilot', 'GitHub Copilot']] : []),
  ].map(([id, name]) => ({ id: id!, name: name!, kind: 'AI model', configured: config.providers.some(p => p.type === id) }));
  const unregistered = unregisteredWork();
  const checks = WORK_SERVICES.filter(s => s.kind === 'model').map(s => ({
    id: s.id, name: s.name, kind: 'Model check', configured: false, requiresRegistration: unregistered.includes(s.id), description: s.description,
  }));
  const apps = APP_CONNECTIONS.map(p => ({
    id: p.id.replace(/-read$/, ''), name: p.name, kind: 'Read only', description: p.description,
    requiresRegistration: unregistered.includes(p.id),
    configured: !!config.tools.mcpServers?.some(s => s.readOnlyPreset === p.id && s.url === p.url),
  }));
  return [...ai, ...checks, ...apps].filter(row => JSON.stringify(row).toLowerCase().includes(query.trim().toLowerCase()));
}

export function connectionsText(config: CascadeConfig, query = '') {
  const lines = connectionRows(config, query).map(r =>
    (r.configured ? '✓ ' : '  ') + r.name.padEnd(18) + r.kind.padEnd(12) + r.id +
      ('requiresRegistration' in r && r.requiresRegistration ? ' · registration needed' : ''));
  if (config.tools.mcpServers?.some(s => legacyAtlassian(s.url))) lines.push('An older Atlassian connection is configured. Sign in to v2 and review your old server.');
  return ['Connections · This computer   ✓ configured', ...lines,
    'cascade connections connect <id>   |   disconnect <id>   |   tools <app>',
    'API keys and local models in /settings. Custom servers in cascade mcp.',
    'App results can go to models used by the run. Other connections may allow writes.'].join('\n');
}

export async function huggingFaceAction(action: string, progress: Progress, device = false) {
  const account = nativeHuggingFace();
  if (action === 'status') {
    const view = account.view();
    return view ? 'Hugging Face · @' + printable(view.login, 80) + (view.ready ? ' · signed in' : ' · reconnect') : 'Hugging Face is disconnected.';
  }
  if (action === 'signout') return await account.disconnect()
    ? '✓ Hugging Face disconnected.'
    : 'Disconnected here. Revoke Cascade AI under authorized apps at Hugging Face too.';
  progress('Your prompts and tool results go to Hugging Face and the selected inference provider. Usage can cost money.');
  const login = await connectHuggingFaceHere({
    open(url) { progress('Sign in on this computer in your browser. If it does not open, visit ' + url); openSystemBrowser(url); },
    device: device ? (url, code) => progress('Open ' + url + ' and enter ' + code) : undefined,
  });
  return '✓ Signed in to Hugging Face as @' + printable(login, 80);
}

export async function appAction(action: string, presetId: string, workspace: string, progress: Progress) {
  const model = workService(presetId.replace(/-read$/, ''));
  if (action === 'connect' && unregisteredWork().includes(model?.kind === 'model' ? model.id : presetId)) {
    throw new Error('Provider registration needed on this computer. See docs/work-connections.md.');
  }
  if (model?.kind === 'model') {
    if (action !== 'connect') return 'This check does not store a sign-in. Run cascade connections connect ' + model.id + '.';
    progress(model.description + ' This check only lists models. It does not generate or save credentials.');
    return checkModelHere(model.id, url => {
      progress('Continue in your browser. If it does not open, visit ' + url);
      openSystemBrowser(url);
    });
  }
  const p = readConnection(presetId);
  if (!p) throw new Error('Unknown app. Run cascade connections list.');
  const cm = new ConfigManager(workspace);
  await cm.load();
  const config = cm.getConfig();
  const save = () => cm.updateConfig({ tools: config.tools });
  if (action === 'disconnect') return await removeReadApp(config, p.id, save)
    ? '✓ Disconnected ' + p.name + '. Revoke access at the provider too.'
    : p.name + ' is disconnected.';
  if (action === 'tools') {
    const server = config.tools.mcpServers?.find(s => s.readOnlyPreset === p.id);
    if (!server) throw new Error('Connect ' + p.name + ' first.');
    const [result] = await discoverMcpTools([server], { trusted: config.tools.mcpTrusted ?? [] });
    if (!result || result.error) throw new Error('Could not read the tool list. Reconnect ' + p.name + '.');
    return result.tools.map(t => t.tool + (config.tools.disabledTools?.includes(t.name) ? ' (off)' : '')).join('\n') || 'No permitted tools were returned.';
  }
  progress(p.name + ' · ' + p.url + '\n' + p.description + ' Only approved reads are enabled here. Your provider may grant wider access.');
  await connectReadApp(config, p.id, globalDir(), url => {
    progress('Approve ' + p.name + ' in your browser. If it does not open, visit ' + url);
    openSystemBrowser(url);
  }, save);
  return '✓ ' + p.name + ' sign-in saved. Run cascade connections tools ' + p.id.replace(/-read$/, '') + ' to check access.';
}

export async function connectionsCommand(action: string, name: string | undefined, workspace: string, opts: { json?: boolean; device?: boolean } = {}) {
  try {
    if (action === 'list') {
      const cm = new ConfigManager(workspace);
      await cm.load();
      const conf = cm.getConfig();
      console.log(opts.json ? JSON.stringify(connectionRows(conf, name)) : connectionsText(conf, name));
      return;
    }
    if (!['connect','disconnect','tools','status'].includes(action) || !name) throw new Error('Run cascade connections list for app names and actions.');
    const id = name.toLowerCase();
    const connect = action === 'connect';
    if (id === 'huggingface' && action !== 'tools') {
      console.log(await huggingFaceAction(action === 'status' ? action : connect ? 'signin' : 'signout', console.log, opts.device));
      return;
    }
    if (action === 'status') throw new Error('Use cascade connections list <name> for this provider.');
    if (action !== 'tools') {
      if (id === 'openrouter') return await (connect ? openRouterSigninCommand({}) : openRouterSignoutCommand());
      if (id === 'chatgpt') return await (connect ? chatgptSigninCommand({}) : chatgptSignoutCommand({}));
      if (id === 'copilot' && copilotClientId()) return await (connect ? copilotSigninCommand() : copilotSignoutCommand());
    }
    console.log(await appAction(action, id + '-read', workspace, console.log));
  } catch (error) {
    console.error(error instanceof Error ? printable(error.message, 400) : 'Connection failed.');
    process.exitCode = 1;
  }
}
