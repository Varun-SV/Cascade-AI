// ─────────────────────────────────────────────
//  Cascade AI — Package Exports
// ─────────────────────────────────────────────

export { Cascade, secretValuesIn } from './core/cascade.js';
export { CascadeRouter } from './core/router/index.js';
export { T1Administrator } from './core/tiers/t1-administrator.js';
export { T2Manager } from './core/tiers/t2-manager.js';
export { T3Worker } from './core/tiers/t3-worker.js';
export { withAdded } from './core/steering/changes.js';
export { tookIn } from './core/steering/standing.js';
export { GIVEN_DIRS, isGiven } from './core/given-files.js';
export { RunProgress } from './core/run-progress.js';
export { putBackInto } from './core/tiers/kept-items.js';
export { ReasoningStream, withoutReasoning } from './utils/reasoning.js';
// What an app's extension gets of a run, over /v1 and from `cascade editor` alike.
export { AnswerStream, reconcileStream } from './editor/answer-stream.js';
export type { StreamReconciliation } from './editor/answer-stream.js';
export { RunActivity } from './editor/run-activity.js';
export { answeringModel, EditorSettingsSchema, isModelRefusal, tierModels } from './editor/run-settings.js';
export type { EditorSettings } from './editor/run-settings.js';
export { AUTO_SKILL, SKILLS, getSkill, skillCatalog, skillOffers } from './skills/catalog.js';
export type { Skill } from './skills/catalog.js';
export type { ActivityFrame } from './editor/run-activity.js';
export { AppWorkspaceError, AppWorkspaces, projectGuidance as openProjectGuidance } from './editor/app-workspace.js';
export type { AppWorkspace, AppWorkspaceFrame } from './editor/app-workspace.js';
export type { SteerOptions, SteerUpdate } from './core/steering/steering.js';
export * from './core/orchestration/index.js';
export * from './core/verification/index.js';

export { setUnsandboxedNoticeStore, fileNoticeStore, UNSANDBOXED_NOTICE, commandsMode, COMMANDS_MODES, type CommandsMode, type NoticeStore } from './tools/jail/unsandboxed.js';
export { runCascade, createCascade, streamCascade } from './sdk/index.js';

export { ConfigManager, hasUsableProvider, hasProviderCredential, applyProviderApiKey, withPlans } from './config/index.js';
export { useProjectStateDir, projectStateDir, statePath, globalDir, STATE } from './config/project-state.js';
// The schema `createCascade` validates against. Exported so an embedder can
// check a config it assembled BEFORE handing it over — the parse strips keys it
// does not declare, which is silent, so being able to see what survives is the
// difference between a setting that works and one that vanishes.
export { CascadeConfigSchema } from './config/schema.js';
export {
  applyProviderCredential, applyEndpointEdit, applySettingsCredentials,
  credentialDispositionForEdit, endpointFromSettingsPayload, explainRefusal,
  type CredentialEndpoint, type CredentialDisposition,
  type CredentialWriteOutcome, type SettingsCredentialResult,
} from './config/credential-write.js';
export {
  applySettingsPayload, commitSettings, priorAzureRow, settingsSnapshot,
  type SettingsPayload, type AzureDeploymentInput, type SettingsSnapshot,
  type SettingsCommitResult,
} from './config/settings-payload.js';
// The desktop settings save has to ask "is this the same endpoint?" to decide
// whether a stored key may be kept across an edit. Exported rather than
// reimplemented in app/: a second copy of this rule is how the answer starts
// differing between the surfaces that share the config.
export { sameEndpoint, normalizeEndpoint } from './utils/net.js';
// Provider-aware: absence of a baseUrl means the provider's own public host,
// not "any host". The desktop decides credential scope with this, not with the
// generic string compare above.
export { sameCredentialEndpoint, credentialEndpointIdentity, hasDefaultEndpoint } from './config/endpoint-identity.js';
export { sameAzureEndpoint } from './config/azure-endpoint.js';
// ChatGPT plan usage (Sign in with ChatGPT). CLI and desktop only.
export * from './auth/chatgpt/index.js';
export {
  beginHuggingFace, finishHuggingFace, HuggingFaceAccount, nativeHuggingFace, HF_NATIVE_CLIENT,
  lendHuggingFace, connectHuggingFaceHere, type HuggingFaceGrant,
} from './auth/huggingface.js';
export { HuggingFaceProvider } from './providers/huggingface.js';
// The person's own OpenRouter account.
export { signInToOpenRouterHere, openRouterAccount, openRouterAccountLines, type OpenRouterAccount } from './auth/openrouter/index.js';
// The person's own GitHub Copilot plan.
export { connectCopilotHere, copilotClientId, copilotQuotas, copilotUsable, disconnectCopilotHere, readCopilotAccount, type CopilotStep } from './auth/copilot/index.js';
export { copilotHost } from './providers/copilot/host.js';
// For a server, where each person has a sign-in of their own.
export { lendCopilot, quotaText, renew as renewCopilotToken, lastsLongEnough as copilotTokenLasts, secondsLeft as copilotSecondsLeft, tokenForCode as copilotTokenForCode, whoIs as copilotWhoIs, type GitHubToken as CopilotGitHubToken } from './auth/copilot/index.js';
export { copilotKitIsIn, fetchCopilotKit, keepCopilotKitIn } from './providers/copilot/kit.js';
export { CopilotError } from './providers/copilot/errors.js';
export { CopilotProvider, type CopilotSignIn } from './providers/copilot.js';
export { Keystore } from './config/keystore.js';
export { CascadeIgnore } from './config/ignore.js';
export { MemoryStore } from './memory/store.js';
export { ToolRegistry } from './tools/registry.js';
export { DashboardServer } from './dashboard/server.js';
export { TaskScheduler } from './scheduler/index.js';
export { HooksRunner } from './hooks/index.js';
export { describeProvider, ProvidersWaitingError } from './config/held-providers.js';
export { connectReadApp, clearReadGrant } from './mcp/connect-read.js';
export { checkModelHere, unregisteredWork } from './connections/native.js';
export { WORK_SERVICES, workService, workApp, type WorkService } from './connections/catalog.js';
export { catalogSummary, WorkConsent, WORK_CALLBACK, workPage } from './connections/consent.js';
export { clientFor, renewWork, type WorkGrant } from './connections/oauth.js';
export { APP_CONNECTIONS, READ_CONNECTIONS, ATLASSIAN_V2, readConnection, checkReadConnection } from './mcp/directory.js';
export { McpClient, describeMcpServer } from './mcp/client.js';
export {
  McpOAuthProvider, connectMcpWithLoopbackOAuth, FileMcpOAuthStore, fileOAuthProvider,
  beginMcpOAuth, completeMcpOAuth, discoverMcpAuthServer, refreshMcpToken,
} from './mcp/oauth.js';
export type { McpOAuthStore, McpOAuthState, OAuthTokens, OAuthClientInformationMixed } from './mcp/oauth.js';
export { discoverMcpTools } from './mcp/discover.js';
export {
  mcpToolName, mcpServerPrefix, isMcpToolName, MCP_TOOL_PREFIX,
  uniqueMcpServerName, disambiguateMcpServerNames, removeMcpServerDenials,
} from './tools/tool-name.js';
export type { McpServerRename } from './tools/tool-name.js';
export { CurrentPageTool, MAX_PAGE_TEXT_CHARS } from './tools/current-page.js';
export { BrowserControlTool } from './tools/browser-control.js';
export { onOpenWebSearch, type OpenWebSummary } from './tools/open-web/index.js';
export type { BrowserController, BrowserAction, BrowserActionOutcome } from './tools/browser-control.js';
export { AskUserTool } from './tools/ask-user.js';
export type {
  ClarificationQuestion,
  ClarificationAnswer,
  ClarificationResult,
  ClarificationOutcome,
} from './tools/ask-user.js';
// The remote-browser surface, for hosts with no browser of their own.
export { ALLOWANCE_UNAVAILABLE, RemoteBrowserController } from './browser/remote/controller.js';
export type { BrowserFrame, BrowserInput, BrowserControlState, BrowserBusyInfo, BrowserAllowance } from './browser/remote/controller.js';
export { GenericCdpProvider, isCdpEndpoint } from './browser/remote/generic-cdp.js';
export { SteelProvider, isHostedSteel, isUsableSteelBase, isUsableSteelKey } from './browser/remote/steel.js';
export { buildLeaderboard, withSnapshot, publishedBenchmark, LEADERBOARD_TASKS, MIN_RANKED_RUNS, INACTIVE_AFTER_DAYS, type Leaderboard, type LeaderboardRow, type LeaderboardHistory, type PoolStat } from './core/router/leaderboard.js';
export { RelayBrowserProvider } from './browser/remote/relay-provider.js';
export { TabbedBrowserController, SAME_SITE_TABS, type RunBrowserControl } from './browser/remote/tabbed-controller.js';
export { MAX_RUN_TABS, DEFAULT_RUN_TABS } from './browser/relay/device.js';
export { BrowserLease } from './browser/lease.js';
export type { RemoteBrowserProvider, RemoteBrowserSession, RemoteBrowserConfig } from './browser/remote/provider.js';
// The browser relay: a user's own browser, on their own device, serving a run on
// the server. These are the server's pieces and the device client. See
// docs/design/byo-browser-and-routing-data.md.
export { createRelayHub, authenticateControl, RelayRefused, HUB_PROTOCOL } from './browser/relay/hub.js';
export type { RelayHub, RelayedBrowser, RunRequest as RelayRunRequest } from './browser/relay/hub.js';
export {
  generateStoredKey as generateRelayKey, identityFromPrivateKey as relayIdentityFromPrivateKey,
  publicKeyFromText as relayPublicKeyFromText, publicKeyToText as relayPublicKeyToText,
  StoreUnavailable as RelayStoreUnavailable, StoreOutcomeUnknown as RelayStoreOutcomeUnknown,
  MAX_LIFETIME_MS as RELAY_MAX_LIFETIME_MS,
} from './browser/relay/capability.js';
export type { NonceStore as RelayNonceStore, Identity as RelayIdentity } from './browser/relay/capability.js';
// A folder on the user's machine as a cloud run's workspace (docs/design/workspace-env.md).
export {
  WORKSPACE_FAMILY, WORKSPACE_TOOLS, READ_TOOLS as WORKSPACE_READ_TOOLS, isWorkspaceTool,
} from './workspace/protocol.js';
export type { WorkspaceScope, WorkspaceTool } from './workspace/protocol.js';
export { connectWorkspaceDevice, serveWorkspaceDevice } from './workspace/device.js';
export type { WorkspaceConsent, WorkspaceDeviceClient, WorkspaceDeviceOptions, WorkspaceRunInfo, PairedWorkspaceKey } from './workspace/device.js';
export { createWorkspaceExecutor } from './workspace/executor.js';
export { Checkpoints } from './core/checkpoints.js';
export { PrivacyPaths } from './core/privacy/paths.js';
export type { WorkspaceExecutor, WorkspaceExecutorOptions, WorkspaceQuestion, WorkspaceCheckpoints, WorkspaceRegistry } from './workspace/executor.js';
export { openRemoteWorkspace, WorkspaceUnavailable, workerId as workspaceWorkerId } from './workspace/remote.js';
export type { RemoteWorkspace, WorkspaceSocket } from './workspace/remote.js';
export { remoteWorkspaceMedia } from './workspace/remote-media.js';
export { SandboxRunError, openPageSandbox, sandboxGuidance, sandboxSocket } from './workspace/page-sandbox.js';
export type { SandboxPlace, SandboxRuntime, SandboxTransport } from './workspace/page-sandbox.js';
export { connectDeviceClient } from './browser/relay/device.js';
// The private-network rule, for a server deciding whether it may dial an address a user gave.
export { isPrivateHost as isPrivateNetworkHost, bareHost } from './browser/relay/egress-rules.js';
export type { DeviceClient, DeviceClientOptions, LeasedBrowser, UserConsent } from './browser/relay/device.js';
export { startDedicatedBrowser } from './browser/relay/dedicated-browser.js';
// For a device that isn't the CLI: the desktop app polices its own run sessions with
// the same proxy, consent and request rules, and stays connected with the same loop.
export { serveDevice, relayEndpoints } from './browser/relay/serve.js';
export type { ServeOptions as RelayServeOptions, PairedDeviceKey as RelayPairedDeviceKey } from './browser/relay/serve.js';
export { startEgressProxy } from './browser/relay/egress-proxy.js';
export { applyProxyConfig, sameProxy, chromiumProxyConfig, upstreamProxyFor, resolveProxy, matchesNoProxy, redactProxyUrl, envProxyForDisplay, normalizeProxySettings } from './utils/proxy.js';
export type { ProxySettings, ResolvedProxy } from './utils/proxy.js';
export { ANY_PUBLIC_SITE, makeConsent, onConsentedSite, requestVerdict } from './browser/relay/egress-rules.js';
export { readRunHint } from './browser/relay/device.js';
export type { RunHint as RelayRunHint } from './browser/relay/device.js';
export type { BrowserStep } from './browser/remote/controller.js';
export type { Consent as RelayConsent } from './browser/relay/egress-rules.js';
export { parseSites as parseRelaySites } from './browser/relay/consent-input.js';
export { settlesWithin } from './browser/relay/settles.js';
export type { CdpClient as RelayCdpClient, CdpMessage as RelayCdpMessage } from './browser/relay/cdp-client.js';
export type { RequestEnforcer as RelayRequestEnforcer } from './browser/relay/request-enforcer.js';
export type { CurrentPageProvider, CurrentPageSnapshot } from './tools/current-page.js';
export type { DiscoveredMcpTool, McpDiscoveryResult } from './mcp/discover.js';
export {
  Retriever, reciprocalRankFusion, SqliteVectorStore, OpenAICompatibleEmbedder,
  embedderFromProviders, chunkText, LLMReranker, chatCompleterFromProviders,
  parseRankOrder, planRetrieval, cagCharBudget, CHARS_PER_TOKEN, chunkCode, heuristicCodeChunker,
  buildManifest, diffManifest, hashContent, WorkspaceIndex, GraphRetriever,
} from './retrieval/index.js';
export type {
  Chunk, ScoredChunk, Embedder, VectorStore, SearchOptions, DenseSearchOptions, ChunkOptions,
  RetrieverSearchOptions, OpenAIEmbedderOptions, Reranker, CompleteFn,
  RetrievalMode, RetrievalPlan, RetrievalContext, CodeChunker, CodeChunkOptions,
  FileManifest, ManifestDiff, WorkspaceIndexOptions, RefreshResult,
  GraphFactSource, GraphSearchOptions, RankedFact,
} from './retrieval/index.js';
// Document generation. The parser + OOXML renderers are deliberately part of
// the public surface: cloud/web imports the SAME module for its browser-side
// export path, so there is exactly one implementation of "model text → real
// Office binary" rather than two copies free to drift apart.
export {
  parseBlocks, parseDelimited, fileExt, chartKind, parseChartSpec, chartToTableRows,
  matchImageLine, sniffImage, bytesToBase64, stripInline, inlineRuns,
  splitSlides, parseSlide, extractCharts,
  DOCUMENT_MIME, isDocumentFormat, renderDocument, renderDocx, renderPptx, renderXlsx,
} from './core/documents/index.js';
export type {
  Block, ChartKind as DocumentChartKind, ChartSeries, ChartSpec, ImageInfo, ImageRef,
  InlineRun, LoadedImage, Slide, DocumentFormat, ImageByteLoader, RenderOptions,
} from './core/documents/index.js';
export { GenerateDocumentTool, buildDocumentTools } from './tools/generate-document.js';
export type { WorkspaceFileReader } from './tools/generate-document.js';
export { CodeSearchTool } from './tools/code-search.js';
export { GraphSearchTool } from './tools/graph-search.js';
export {
  distillSessionFacts, buildSessionTranscript, sessionWorthRemembering,
  type DistilledFact,
} from './core/knowledge/session-memory.js';
export { AuditLogger } from './audit/log.js';
export { Telemetry } from './telemetry/index.js';

export * from './types.js';
export * from './constants.js';
export { CascadeCancelledError, CascadeToolError } from './utils/retry.js';
export { nodeHttpFetch, preferIpv4Host } from './utils/net.js';

// Azure deployment → ModelInfo (deployment name is the model; carries the
// resolved base model's real context window + economics). Reused by the cloud
// to size the document context budget from the user's actual window.
export { AZURE_BASE_MODELS, azureModelForDeployment, inferAzureBaseModel } from './providers/azure.js';

// Native cloud login (CLI + desktop reuse the same client).
export { CloudClient, CloudAccountChangedError, DEFAULT_CLOUD_URL } from './cloud/client.js';
export type {
  CloudConversation, CloudMessage, CloudTurnInput, DeviceStart, NativeProvider, CloudSessionStore,
} from './cloud/client.js';
export type { CloudSession, CloudUser } from './cloud/session-store.js';
// A device run's /why, copied with it into the cloud chat.
export { cloudRunReport, cloudTurnAccounting } from './cloud/run-report.js';
export type { CloudRunReport } from './cloud/run-report.js';
// Key sync: E2E crypto (byte-compatible with the web KeyVault) + bundle helpers.
export { encryptJSON as encryptSyncBlob, decryptJSON as decryptSyncBlob } from './cloud/keysync-crypto.js';
export type { EncryptedBlob } from './cloud/keysync-crypto.js';
export { gatherSyncBundle, applySyncBundle } from './cloud/keysync.js';
export type { SyncBundle } from './cloud/keysync.js';
export { noteWorkspaceChange } from './core/knowledge/run-memory.js';
export { MEMORY_CATEGORIES, normalizeCategory, extractFromChat, reconcile, estimateBuild, estimateBuildCostUsd, chatWorthReading, similarity, type MemoryCategory, type MemoryCandidate, type MemoryEvidence, type MemoryBackend, type StoredMemory, type ChatForMemory } from './core/knowledge/memory-builder.js';
export { SKILL_LIMITS, draftSkillPrompt, refineSkillPrompt, suggestSkillsPrompt, parseSkillDraft, parseSkillSuggestions, chatDigest, estimateSuggest, SUGGEST_MAX_CHATS, type SkillDraft, type SkillSuggestion, type ChatForSkills } from './core/knowledge/skill-builder.js';
