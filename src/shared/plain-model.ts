/**
 * A model API the user can give small background jobs to, in place of each
 * thread's own agent (Settings > Tending). Off until they pick a provider and
 * tick a job, so a thread's content only goes where they said.
 */

export const PLAIN_MODEL_PROVIDERS = ['anthropic', 'openai', 'openrouter', 'ollama', 'lmstudio', 'custom'] as const;
export type PlainModelProvider = (typeof PLAIN_MODEL_PROVIDERS)[number];

/** The jobs it can do. Memory compaction and skill suggestions stay on the
 *  agent: one rewrites the whole memory, the other writes whole skills. */
export const PLAIN_MODEL_JOBS = ['commitMessages', 'branchNames', 'goals', 'memoryNotes', 'nextPrompt'] as const;
export type PlainModelJob = (typeof PLAIN_MODEL_JOBS)[number];

/** Which server to talk to. */
export interface PlainModelServer {
  /** Empty: off, and every job runs on the thread's agent. */
  provider: PlainModelProvider | '';
  /** For `custom` only: its address, up to and including /v1. */
  baseUrl: string;
}

export interface PlainModelSettings extends PlainModelServer {
  model: string;
  jobs: PlainModelJob[];
}

interface ProviderInfo {
  name: string;
  baseUrl: string;
  key: 'needed' | 'optional' | 'none';
  /** Where to make a key. */
  keyUrl?: string;
}

/** Everything but Anthropic speaks OpenAI's chat completions. */
export const PLAIN_MODEL_PROVIDER_INFO: Record<PlainModelProvider, ProviderInfo> = {
  anthropic: { name: 'Anthropic', baseUrl: 'https://api.anthropic.com/v1', key: 'needed', keyUrl: 'https://platform.claude.com/' },
  openai: { name: 'OpenAI', baseUrl: 'https://api.openai.com/v1', key: 'needed', keyUrl: 'https://platform.openai.com/api-keys' },
  openrouter: { name: 'OpenRouter', baseUrl: 'https://openrouter.ai/api/v1', key: 'needed', keyUrl: 'https://openrouter.ai/keys' },
  ollama: { name: 'Ollama', baseUrl: 'http://localhost:11434/v1', key: 'none' },
  lmstudio: { name: 'LM Studio', baseUrl: 'http://localhost:1234/v1', key: 'none' },
  custom: { name: 'Another server', baseUrl: '', key: 'optional' },
};

/** Why an address can't be used, or null when it can. */
export function baseUrlProblem(address: string): string | null {
  let url: URL;
  try {
    url = new URL(address.trim());
  } catch {
    return 'Enter a full address, such as http://localhost:8080/v1.';
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return 'The address has to start with http:// or https://.';
  if (url.username || url.password) return 'Leave the user name and password out of the address. Save a key instead.';
  if (url.search || url.hash) return 'Leave out everything from the ? or # on.';
  return null;
}

/** The server's address with no slash at its end, or null when there is none
 *  to use yet. */
export function plainModelBaseUrl({ provider, baseUrl }: PlainModelServer): string | null {
  if (!provider) return null;
  const address = provider === 'custom' ? baseUrl.trim() : PLAIN_MODEL_PROVIDER_INFO[provider].baseUrl;
  return baseUrlProblem(address) ? null : address.replace(/\/+$/, '');
}

/** What to call the server: a custom one by its host. */
export function plainModelName(server: PlainModelServer): string {
  if (!server.provider) return '';
  const base = server.provider === 'custom' ? plainModelBaseUrl(server) : null;
  return base ? new URL(base).host : PLAIN_MODEL_PROVIDER_INFO[server.provider].name;
}

/** Text sent there can be read on the way: plain http to another computer. */
export function isUnencrypted(server: PlainModelServer): boolean {
  const base = plainModelBaseUrl(server);
  if (!base) return false;
  const url = new URL(base);
  return url.protocol === 'http:' && !/^(localhost|127(\.\d+){3}|\[::1\])$/.test(url.hostname);
}

/** Whether `job` runs on the model API rather than on the thread's agent. Also
 *  while its model or address is missing: the job fails then, as sending it to
 *  the agent would send its text where the user didn't say. */
export function plainModelRuns(settings: PlainModelSettings, job: PlainModelJob): boolean {
  return settings.provider !== '' && settings.jobs.includes(job);
}
