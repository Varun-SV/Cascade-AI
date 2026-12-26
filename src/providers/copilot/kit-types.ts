// The part of `@microsoft/copilot-sdk` that Cascade uses. The kit is fetched when it is first
// needed (see kit.ts), so its own types are not there to build with. Checked against version 2.0.16.

export interface CopilotKit {
  CopilotClient: new (options: CopilotClientOptions) => CopilotClient;
  RuntimeConnection: { forSpawnedStdio(options: { baseDirectory: string; workingDirectory: string; env: Record<string, string | undefined>; sessionIdleTimeoutSeconds?: number }): unknown };
}
export interface CopilotClientOptions {
  mode: 'empty';
  runtime: unknown;
  github: { useLoggedInUser: false; token?: string };
  observability?: { logLevel: 'none' | 'error' };
}
export interface CopilotClient {
  start(): Promise<void>;
  ping(): Promise<unknown>;
  stop(): Promise<unknown>;
  forceStop(): Promise<void>;
  createSession(options: CopilotSessionOptions): Promise<CopilotSession>;
  deleteSession(id: string): Promise<void>;
  rpc: {
    models: { list(params: { gitHubToken: string }): Promise<{ models: CopilotModel[] }> };
    account: { getQuota(params: { gitHubToken: string }): Promise<{ quotaSnapshots: Record<string, CopilotQuota> }> };
  };
}
export interface CopilotQuota {
  isUnlimitedEntitlement: boolean;
  entitlementRequests: number;
  usedRequests: number;
  remainingPercentage: number;
  /** Whether requests go on, and are billed by GitHub, once the plan's own are used up. */
  overageAllowedWithExhaustedQuota: boolean;
  resetDate?: string;
}
export interface CopilotModel {
  id: string;
  name?: string;
  capabilities?: {
    supports?: { vision?: boolean; toolCalls?: boolean; reasoningEffort?: boolean };
    limits?: { max_prompt_tokens?: number; max_output_tokens?: number; max_context_window_tokens?: number };
  };
  policy?: { state?: string };
  billing?: { multiplier?: number };
  supportedReasoningEfforts?: string[];
}
export interface CopilotToken { kind: 'token'; accessToken: string; expiresIn: number }
export interface CopilotSessionOptions {
  model: string;
  github: { telemetryEnabled: false; tokenProvider?: () => Promise<CopilotToken>; capi?: { enabled: boolean } };
  systemMessage: { mode: 'replace'; content: string };
  tools: { availableTools: string[]; definitions: Array<{ name: string; description: string; parameters: Record<string, unknown>; skipPermission: true; overridesBuiltInTool: true }> };
  state: { infiniteSessions: { enabled: false } };
  inference?: { reasoningEffort?: string; [more: string]: unknown };
  streaming: true;
}
export type HandedOver =
  | { type: 'user.message'; data: { content: string; attachments?: Array<{ type: 'blob'; mimeType: string; displayName: string; data: string }> } }
  | { type: 'assistant.message'; data: { messageId: string; content: string; toolRequests?: Array<{ name: string; toolCallId: string; arguments?: unknown }> } }
  | { type: 'tool.execution_start'; data: { toolCallId: string; toolName: string; arguments?: unknown } }
  | { type: 'tool.execution_complete'; data: { toolCallId: string; success: true; result: { content: string } } };
export interface CopilotEvent { type: string; agentId?: string; data: Record<string, unknown> }
export interface CopilotSession {
  readonly sessionId: string;
  send(options: { prompt: string; attachments?: Array<{ type: 'blob'; mimeType: string; displayName: string; data: string }> }): Promise<string>;
  on(handler: (event: CopilotEvent) => void): () => void;
  abort(): Promise<void>;
  disconnect(): Promise<void>;
  rpc: {
    history: { importConversation(params: { events: HandedOver[] }): Promise<void> };
    tools: { handlePendingToolCall(params: { requestId: string; result?: string; error?: string }): Promise<unknown> };
  };
}
