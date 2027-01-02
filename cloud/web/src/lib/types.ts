export type ProviderType = 'anthropic' | 'openai' | 'gemini' | 'azure' | 'openai-compatible' | 'openrouter' | 'ollama'
  /** The person's own GitHub Copilot plan. Never stored with the keys: it is put in when a run is sent (lib/copilot.ts). */
  | 'copilot' | 'huggingface';

export interface ProviderConfig {
  type: ProviderType;
  label?: string;
  apiKey?: string;
  baseUrl?: string;
  deploymentName?: string;
  apiVersion?: string;
  model?: string;
}

/** Browser-held web-search backend. Whichever is set is used (SearXNG → Brave
 *  → Tavily priority); empty → the keyless Open Web fallback (src/tools/open-web). */
export interface WebSearchSettings {
  backend: 'brave' | 'tavily' | 'searxng';
  braveApiKey?: string;
  tavilyApiKey?: string;
  searxngUrl?: string;
}

export interface CloudUser {
  id: string;
  provider: 'github' | 'google' | 'dev';
  providerId: string;
  email: string | null;
  name: string | null;
  avatar: string | null;
  plan: string;
  createdAt: number;
}

export interface CloudConversation {
  id: string;
  userId: string;
  title: string | null;
  /** The project it is in, if any. */
  projectId?: string | null;
  /** A run ended here, and nobody has looked since; `failed`: it stopped with a problem. */
  unseen?: boolean;
  failed?: boolean;
  /** How its new answer begins. */
  said?: string;
  /** The last message in it. */
  activeLeafId?: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface MessageAttachment {
  id: string;
  mime: string;
  kind: string;
}

export interface CloudMessage {
  id: string;
  conversationId: string;
  /** Branching: the message this replies to (null = a root turn). */
  parentId: string | null;
  role: string;
  content: string;
  model: string | null;
  tier: string | null;
  /** JSON-encoded WhyReport, or null. Parsed client-side on transcript load. */
  why: string | null;
  costUsd: number | null;
  createdAt: number;
  attachments?: MessageAttachment[];
  /** Branching: ids of this message and its siblings, oldest first (for < n/m >). */
  siblingIds?: string[];
  /** What the user said to the run while it was writing this reply, and what came of it. */
  steered?: import('../chat/useSaid.js').Said[];
}

export interface Skill {
  id: string;
  name: string;
  description: string;
  /** True for a user-created skill (editable); false for a built-in preset. */
  custom: boolean;
  /** Runs that have used this skill (0 for built-ins). */
  usageCount: number;
  /** Present only for the owner's custom skills — built-in prompts stay server-side. */
  systemPrompt?: string;
}

export type MemoryDurability = 'permanent' | 'volatile';

export interface Memory {
  id: string;
  userId: string;
  content: string;
  category: string | null;
  /**
   * 'permanent' — holds across every chat (who they are, what they prefer).
   * 'volatile'  — true right now and expected to change (the current project).
   * The model is told to prefer what the user says now over a volatile fact.
   */
  durability: MemoryDurability;
  createdAt: number;
  updatedAt: number;
  /** The person's own words it rests on, when it was built from their chats. */
  evidence?: MemoryEvidence[];
  /** 'manual' | 'session' | 'chats' | 'import'. */
  source?: string;
  /** Earlier wordings, oldest first. */
  revisions?: Array<{ content: string; at: number }>;
}

export interface MemoryEvidence { conversationId: string; quote: string; at: number }

/** A chat in the build picker: its title and size, never what was said. */
export interface MemoryBuildChat { id: string; title: string | null; updatedAt: number; turns: number; worth: boolean }

export interface MemoryBuildEstimate { chats: number; inputTokens: number; outputTokens: number; model: string | null; costUsd: number | null }

export interface MemoryCandidate {
  category: string;
  content: string;
  durability: MemoryDurability;
  evidence: MemoryEvidence[];
  status: 'new' | 'known' | 'revision';
  matches?: { id: string; content: string };
}

/** Run-explorer report: the decision trail + router economics of one run. */
export interface WhyReport {
  tier: string | null;
  model: string | null;
  decisions: Array<{ at: string; kind: string; detail: string }>;
  savedUsd: number;
  savedPct: number;
  totalCostUsd: number;
  totalTokens: number;
  durationMs: number;
  costByTier: Record<string, number>;
  tokensByTier: Record<string, number>;
  models: Record<string, string>;
  /** The agents that worked the run, as they last reported. Absent from older reports. */
  trace?: TraceNode[];
}

/** One agent in a finished run's tree: its tier, what it worked on, and how it ended. */
export interface TraceNode {
  id: string;
  role: string;
  label?: string;
  model?: string;
  status: string;
  /** The skill it worked by, when it had one. */
  skill?: string;
  /** What the agent's model thought. Absent when it didn't, and from older reports. */
  thinking?: string;
}
