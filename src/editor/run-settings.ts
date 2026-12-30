// ─────────────────────────────────────────────
//  Cascade AI — What an app may set for a run: `cascade` in its request
// ─────────────────────────────────────────────

import { z } from 'zod';

/** A model as `provider:model`. What stands after the provider is the provider's own name for it. */
const Model = z.union([z.literal('auto'), z.string().regex(/^[a-z][a-z-]{1,40}:\S{1,200}$/, 'as provider:model')]);

/**
 * One definition for /v1 and for `cascade editor`, so that a setting means the same in both. A name
 * that is not known is refused: nobody should believe in a limit that is not there.
 */
export const EditorSettingsSchema = z.object({
  thinking: z.enum(['auto', 'off', 'low', 'medium', 'high']),
  /** What counts most when a model is picked. For the balanced route. */
  prefer: z.enum(['balanced', 'quality', 'cost']),
  /**
   * Models of the user's own choice: who plans, who manages a section, who does the work. 'auto' is a choice as
   * well: on a computer of the user's it takes the place of a model set there. One left out changes nothing.
   */
  models: z.object({ plan: Model, manage: Model, work: Model }).partial().strict(),
  /** 'auto': the run picks a skill for each of its agents where one fits. */
  skills: z.enum(['auto', 'none']),
  max_cost_usd: z.number().min(0.05).max(25),
  /** All runs of today together, the website's too. */
  max_cost_per_day_usd: z.number().min(0.05).max(1_000),
  max_tokens_per_run: z.number().int().min(1_000).max(2_000_000),
  web_search: z.boolean(),
  /** The search service to ask, in place of the usual one. */
  web_search_service: z.object({ searxng_url: z.string().url().max(500), brave_key: z.string().min(1).max(500), tavily_key: z.string().min(1).max(500) }).partial().strict(),
  /** An input over the model's window is shortened to fit, where it would fail. */
  extended_context: z.boolean(),
  /** The app has a project open that the agents may read (app-workspace.ts). Only for a stream that carries the activity. */
  workspace: z.boolean(),
  /** Of what is set up on this computer, only these: a plan, say, and never a key that costs money. */
  use: z.array(z.string().min(1).max(40)).min(1).max(20),
}).partial().strict();

export type EditorSettings = z.infer<typeof EditorSettingsSchema>;

export const tierModels = ({ plan, manage, work }: NonNullable<EditorSettings['models']>): { t1?: string; t2?: string; t3?: string } => ({
  ...(plan ? { t1: plan } : {}), ...(manage ? { t2: manage } : {}), ...(work ? { t3: work } : {}),
});

/** The model that answers alone, if one was chosen for it. */
export const answeringModel = (models: EditorSettings['models']): { fastAnswerModel?: string } =>
  (models?.manage && models.manage !== 'auto' ? { fastAnswerModel: models.manage } : {});

/** The search service of the user's choice, and no other: an empty entry keeps the environment's (SEARXNG_URL, …) out. */
export const chosenSearch = ({ searxng_url, brave_key, tavily_key }: NonNullable<EditorSettings['web_search_service']>): { searxngUrl: string; braveApiKey: string; tavilyApiKey: string } =>
  ({ searxngUrl: searxng_url ?? '', braveApiKey: brave_key ?? '', tavilyApiKey: tavily_key ?? '' });

/** Whether a run could not start because a model of the user's choice can't be had. */
export const isModelRefusal = (message: string): boolean => /^Configured model "|, which is chosen for T[123],/.test(message);
