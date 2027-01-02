import { WORK_SERVICES } from '../connections/catalog.js';

/** Data only. Shared by the renderer, native clients and the hosted broker.
 * A read preset is a positive list, independent of remote MCP annotations. */
export interface ReadConnection {
  id: string;
  name: string;
  description: string;
  url: string;
  docsUrl: string;
  scope?: string;
  tools: readonly string[];
}

export const ATLASSIAN_V2 = 'https://mcp.atlassian.com/v2/mcp?tools=all';
export const READ_CONNECTIONS: readonly ReadConnection[] = [
  {
    id: 'gitlab-read', name: 'GitLab', description: 'Read issues, work items and notes. Your group must allow MCP.',
    url: 'https://gitlab.com/api/v4/mcp', scope: 'mcp',
    docsUrl: 'https://docs.gitlab.com/user/model_context_protocol/mcp_server/',
    tools: ['get_issue', 'get_work_item', 'list_work_items', 'get_workitem_notes', 'get_work_item_types',
      'list_work_item_saved_views', 'get_saved_view_work_items'],
  },
  {
    id: 'linear-read', name: 'Linear', description: 'Find issues, comments, teams and projects.',
    url: 'https://mcp.linear.app/mcp/readonly', scope: 'read', docsUrl: 'https://linear.app/docs/mcp',
    tools: ['get_issue', 'list_issues', 'list_comments', 'list_projects', 'get_project', 'list_teams',
      'list_issue_statuses', 'list_cycles', 'get_user', 'list_users'],
  },
  {
    id: 'notion-read', name: 'Notion', description: 'Search and read shared pages and comments.',
    url: 'https://mcp.notion.com/mcp', docsUrl: 'https://developers.notion.com/guides/mcp/mcp-supported-tools',
    tools: ['notion-search', 'notion-fetch', 'notion-get-comments', 'search', 'fetch', 'get-comments'],
  },
  {
    id: 'sentry-read', name: 'Sentry', description: 'Find projects and search issue summaries.',
    url: 'https://mcp.sentry.dev/mcp', docsUrl: 'https://mcp.sentry.dev/',
    tools: ['find_organizations', 'find_projects', 'search_issues'],
  },
  {
    id: 'atlassian-read', name: 'Atlassian', description: 'Read Jira issues and Confluence pages using Atlassian v2.',
    scope: 'read:me read:account offline_access read:jira:agent-interface search:jira:agent-interface read:confluence:agent-interface search:confluence:agent-interface',
    url: ATLASSIAN_V2, docsUrl: 'https://support.atlassian.com/atlassian-ai-gateway/docs/supported-tools/',
    tools: ['getAccessibleAtlassianResources', 'getJiraIssue', 'listJiraProjects', 'listJiraIssueComments',
      'searchJiraIssuesUsingJql', 'getJiraCurrentUser', 'getConfluenceContent', 'listConfluenceContent',
      'listConfluenceSpaces', 'getConfluenceSpace', 'listConfluenceComments', 'searchConfluence'],
  },
];

/** The work apps use fixed provider APIs. They never negotiate MCP transports. */
export const APP_CONNECTIONS: readonly ReadConnection[] = [
  ...READ_CONNECTIONS,
  ...WORK_SERVICES.flatMap(s => s.kind === 'model' ? [] : [{
    id: s.id + '-read', name: s.name, url: s.url, docsUrl: s.docsUrl, scope: s.scope,
    description: s.description, tools: [s.tool],
  }]),
];

export function readConnection(id?: string | null): ReadConnection | undefined {
  return APP_CONNECTIONS.find(preset => preset.id === id);
}

/** Reject mismatched or obsolete directory entries before opening a transport. */
export function checkReadConnection(id: string | undefined, url: string | undefined, command?: string): ReadConnection | undefined {
  if (id === undefined) return;
  const preset = readConnection(id);
  if (!preset || url !== preset.url || command) throw new Error('Invalid read-only connection preset or destination.');
  return preset;
}

export function legacyAtlassian(url?: string): boolean {
  return /^https:\/\/mcp\.atlassian\.com\/v1\/mcp(?:\/authv2)?\/?$/.test(url ?? '');
}
