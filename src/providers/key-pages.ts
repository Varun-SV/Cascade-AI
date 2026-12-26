/**
 * Where each provider gives out its keys, for the web app, the desktop app and the CLI: a person
 * new to this has no key yet, and "paste your API key" doesn't say where one comes from.
 */
export interface KeyPage {
  /** The page to open. */
  url: string;
  /** What to do there. */
  how: string;
}

export const KEY_PAGES: Readonly<Partial<Record<string, KeyPage>>> = {
  openai: { url: 'https://platform.openai.com/api-keys', how: 'Sign in, create a new secret key and copy it.' },
  anthropic: { url: 'https://platform.claude.com/settings/keys', how: 'Sign in, create a key and copy it.' },
  gemini: { url: 'https://aistudio.google.com/apikey', how: 'Sign in with Google, create an API key and copy it.' },
  azure: { url: 'https://portal.azure.com/', how: 'Open your Azure OpenAI resource. The key and the endpoint are under Keys and Endpoint.' },
  openrouter: { url: 'https://openrouter.ai/settings/keys', how: 'Sign in, create an API key and copy it.' },
  groq: { url: 'https://console.groq.com/keys', how: 'Sign in, create an API key and copy it.' },
};

const PREFIXES: ReadonlyArray<readonly [prefix: string, type: string, name: string]> = [
  ['sk-ant-', 'anthropic', 'Anthropic'],
  ['sk-or-', 'openrouter', 'OpenRouter'],
  ['sk-proj-', 'openai', 'OpenAI'],
  ['AIza', 'gemini', 'Google Gemini'],
  ['gsk_', 'groq', 'Groq'],
];

/** Whose key this plainly is, by how it begins; undefined when it doesn't say. */
export function keyBelongsTo(key: string): { type: string; name: string } | undefined {
  const found = PREFIXES.find(([prefix]) => key.trim().startsWith(prefix));
  return found && { type: found[1], name: found[2] };
}
