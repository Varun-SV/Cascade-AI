# Connections

Choose **Settings → Connections** on desktop or the web. A model account answers questions. An app account lets a run look up information. You can disconnect either one independently. For example, connect a model and Linear, then ask Cascade to summarize one issue.

For Google Drive, OneDrive, calendar availability, and the Gemini and Azure OpenAI sign-in checks, see [Google and Microsoft setup](work-connections.md).

## Where an account is used

| Surface | Choose a connection | Where it applies |
| --- | --- | --- |
| Desktop | Settings → Connections | Model accounts on this computer, apps in the current workspace |
| Web | Account → Connections | Your cloud account. You can turn off Hugging Face for this browser. API keys stay in the browser unless you separately enable sync or save them for another use. |
| CLI | `cascade connections list` or `/settings` → Connections | This computer and the workspace where you connect the app |
| VS Code | Cascade AI → Connections | Choose where Cascade runs first. Local mode uses the installed CLI in the extension’s own folder. Cloud mode links to hosted chat settings and the extension’s own keys. |

OpenRouter, the ChatGPT plan on this computer and GitHub Copilot keep their existing sign-in flows. Copilot appears where configured. You can still use your own API keys, compatible servers and local models. Web chat uses Hugging Face for interactive runs. API clients, memory building and scheduled jobs cannot borrow this web sign-in.

## Try it in the terminal

```sh
cascade connections list gitlab
cascade connections connect huggingface
cascade huggingface status
cascade connections connect gitlab
cascade connections tools gitlab
cascade connections disconnect gitlab
cascade connections disconnect huggingface
```

Use `cascade huggingface signin --device` when the browser is on another device and the app supports device authorization. Other model IDs are `chatgpt`, `copilot` and `openrouter`. Use `cascade connections list --json` for setup flags without credentials. A checkmark means a configuration exists. Check tools or models, then read a sample item to verify the provider granted access.

## What Cascade can read

| App | CLI name | What a read connection permits |
| --- | --- | --- |
| [GitLab.com](https://docs.gitlab.com/user/model_context_protocol/mcp_server/) | `gitlab` | Issues, work items, notes and saved views. Your group or instance must allow MCP. The OAuth grant uses the `mcp` scope. |
| [Linear](https://linear.app/docs/mcp) | `linear` | Issues, comments, projects and teams. Uses Linear’s read-only endpoint and read scope. |
| [Notion](https://developers.notion.com/guides/mcp/mcp-supported-tools) | `notion` | Search, fetch pages and read comments available to your account. |
| [Sentry](https://mcp.sentry.dev/) | `sentry` | Organizations, projects and issue search. Cascade masks recognized credentials, email addresses, phone numbers and IPv4 addresses. Free text can still identify people. |
| [Atlassian](https://support.atlassian.com/atlassian-ai-gateway/docs/supported-tools/) | `atlassian` | Selected Jira and Confluence reads and searches using v2. |

Each preset restricts both tool discovery and tool calls to names in [the directory](../src/mcp/directory.ts). Newly advertised tools stay unavailable until reviewed. The restriction also applies during Complete Autonomous. The provider may give the underlying OAuth grant more permissions. Other connections, commands, files and credentials you enable remain independent. Review them before relying on read-only access. The web directory keeps broader presets and custom endpoints under **Show all apps & custom MCP**.

Use **Tools** to limit a connection further. Reconnect in place to keep those choices. Removing the connection clears its saved selections. To stop future use, remove the connection here and revoke the authorization with the provider. An app may share an authorization with other clients. Removing access cannot retract data from a completed request or chat.

### Existing Atlassian users

Atlassian [describes the v2 transition](https://support.atlassian.com/atlassian-ai-gateway/docs/how-to-upgrade-from-atlassian-mcp-v1-to-atlassian-mcp-v2/). New connections use the flat v2 tool list. A previously saved v1 URL keeps working as configured. On the web choose **Upgrade to v2 and sign in again** on the old row to preserve the row and its disabled tool names. Review renamed and new tools. For a narrower grant, add the read-only preset and disable or remove the old one. On this computer review and remove the old custom server separately.

## Set up a hosted installation

Use an HTTPS public origin in `OAUTH_REDIRECT_BASE_URL`, the correct `WEB_ORIGIN`, and the server’s existing session and encryption secrets. Keep `APP_PROVIDER_KEYS_SECRET` stable and private. The web server hides Hugging Face when encryption is unavailable. No secrets go in the extension, a project, the sign-in URL or the public JSON below.

| Integration | Automatic setup | Callback |
| --- | --- | --- |
| Hugging Face on this computer | Publish `https://cascadeai.in/.well-known/oauth-cimd` | `http://127.0.0.1/auth/callback` with an ephemeral port at runtime |
| Hugging Face on the web | Publish `/.well-known/oauth-cimd/huggingface-web` on the configured HTTPS origin | `/auth/huggingface/callback` on that origin |
| Read-only apps | The MCP SDK discovers the issuer and requests registration at sign-in | `/api/mcp/oauth/callback` on the web or `http://127.0.0.1:<port>/callback` locally |

For [Hugging Face](https://huggingface.co/docs/hub/oauth), check that both metadata documents return public JSON with the correct client ID, redirect and `token_endpoint_auth_method` of `none`. If the provider requires prior registration, create a **public** app with PKCE and only `profile` and `inference-api`. Put the public ID in `HUGGINGFACE_CLIENT_ID` on the web server or `CASCADE_HUGGINGFACE_CLIENT_ID` on the local machine. Use a separate app per redirect environment. Keep client secrets out of these settings.

Hugging Face publishes the available inference routes. Cascade chooses a live route per model with tool support, usable context and listed costs. A pin looks like `huggingface:Organization/Model:provider`. Prompts and tool results can go to that provider, and its usage can cost money. Checking the model list does not generate text.

## Verify with test accounts

1. Sign in and cancel once. Check that the previous account is unchanged. Return to Connections and finish sign-in.
2. Check the Hugging Face model list. Stop here for a test without model charges.
3. Connect Linear or GitLab using a workspace with one sample issue. Check tools. Disable a tool and reconnect. The saved choice should remain off.
4. With a model you have authorized for a run, try “Read issue TEST-123 and summarize its status and next step. Use only the Linear read-only connection.” Confirm the result against the sample. Check that no edit tool is offered.
5. Disconnect the app and start a fresh chat. Confirm that the app is gone and the model account remains. Repeat from a second user to check isolation.
