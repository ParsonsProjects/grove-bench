/**
 * Short text from a model API, with no coding agent in between: the jobs the
 * user ticked under Settings > Tending (shared/plain-model.ts). One request
 * and one reply, so a commit message doesn't start an agent, and can come
 * from a model on this computer.
 *
 * A job that fails here fails. It isn't sent to the thread's agent instead,
 * as the user chose where it goes.
 */
import { net } from 'electron';
import { z } from 'zod';
import type { AgentAdapter, TextCallUsage } from './adapters/types.js';
import { canStoreApiKey, clearApiKey, getApiKey, parseApiKey, saveApiKey } from './credentials.js';
import { logger } from './logger.js';
import { getSettings } from './settings.js';
import { textCallUsageLine } from './token-usage-log.js';
import {
  PLAIN_MODEL_PROVIDERS, PLAIN_MODEL_PROVIDER_INFO, plainModelBaseUrl, plainModelName, plainModelRuns,
  type PlainModelJob, type PlainModelServer,
} from '../shared/plain-model.js';
import type { PlainModelKeyState } from '../shared/types.js';

/** What background jobs need from whoever writes the text: an agent, or the
 *  model API. */
export type TextSource = Pick<AgentAdapter, 'id' | 'displayName' | 'generateText' | 'backgroundModel'> & {
  /** How long a job may take here, when that is longer than usual. */
  textTimeoutMs?: number;
};

const LIST_TIMEOUT_MS = 15_000;
/** Long, as a local server may load the model first. */
const TEST_TIMEOUT_MS = 60_000;
/** For a server the user runs: loading a model and reading a large commit can
 *  take minutes without a fast graphics card. */
const OWN_SERVER_TIMEOUT_MS = 5 * 60_000;
const ANTHROPIC_VERSION = '2026-10-21';
/** Anthropic asks for a limit. Thinking counts towards it, so a short reply
 *  still needs room. */
const ANTHROPIC_MAX_TOKENS = 16_000;
const MAX_ERROR_CHARS = 300;

const serverSchema = z.object({ provider: z.enum(PLAIN_MODEL_PROVIDERS), baseUrl: z.string().catch('') });

/** A server the window names, checked. */
export function parsePlainModelServer(raw: unknown): PlainModelServer {
  const parsed = serverSchema.safeParse(raw);
  if (!parsed.success || !plainModelBaseUrl(parsed.data)) throw new Error('Pick a provider, and give its address, first.');
  return parsed.data;
}

function baseUrlOf(server: PlainModelServer): string {
  const base = plainModelBaseUrl(server);
  if (!base) throw new Error('The model API has no address. Set it in Settings > Tending.');
  return base;
}

/** Keys are saved per server address, so one never goes to another server
 *  when the address or the provider changes. */
const keyId = (server: PlainModelServer) => `plain-model:${new URL(baseUrlOf(server)).origin}`;

const errorBodySchema = z.object({
  error: z.union([z.string(), z.object({ message: z.string() }).transform((e) => e.message)]),
});

/** What a server says went wrong, cut short, or '' when it doesn't. */
function errorText(body: unknown): string {
  const parsed = errorBodySchema.safeParse(body);
  if (!parsed.success) return '';
  const text = parsed.data.error.trim();
  return text.length > MAX_ERROR_CHARS ? `${text.slice(0, MAX_ERROR_CHARS)}…` : text;
}

/** The server turned the key down. */
class KeyRefusedError extends Error {}

/** One request to the server, and the JSON it answers with. Goes through
 *  Electron's network stack, which follows the system's proxy settings.
 *  Throws a message for the user when there is no usable answer. */
async function request(
  server: PlainModelServer,
  path: string,
  { key, body, signal }: { key: string | null; body?: unknown; signal: AbortSignal },
): Promise<unknown> {
  const name = plainModelName(server);
  const base = baseUrlOf(server);
  const headers: Record<string, string> = {
    ...(body === undefined ? {} : { 'content-type': 'application/json' }),
    ...(server.provider === 'anthropic' ? { 'anthropic-version': ANTHROPIC_VERSION } : {}),
    ...(!key ? {} : server.provider === 'anthropic' ? { 'x-api-key': key } : { Authorization: `Bearer ${key}` }),
  };
  let res: Response;
  let text: string;
  try {
    res = await net.fetch(`${base}${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal,
      // The key and the text go to the address the user gave and no further.
      redirect: 'error',
    });
    text = await res.text();
  } catch (err) {
    if (signal.aborted) throw new Error(`${name} didn't answer in time.`, { cause: err });
    logger.debug(`[plain-model] ${base}${path} failed:`, err);
    throw new Error(`Couldn't reach ${name} at ${new URL(base).origin}.`, { cause: err });
  }
  let json: unknown = null;
  try {
    json = JSON.parse(text);
  } catch { /* an HTML error page, or nothing: said below */ }
  if (res.status === 401) {
    throw key ? new KeyRefusedError(`${name} refused the saved API key.`) : new Error(`${name} needs an API key. Save one in Settings > Tending.`);
  }
  if (!res.ok) throw new Error(`${name} answered with an error (${res.status})${errorText(json) ? `: ${errorText(json)}` : '.'}`);
  if (json === null) throw new Error(`${name} didn't answer with JSON. Check the address: it usually ends in /v1.`);
  return json;
}

interface Reply {
  text: string;
  usage: TextCallUsage | null;
}

const tokens = z.number().catch(0);

const anthropicReplySchema = z.object({
  content: z.array(z.object({ type: z.string(), text: z.string().optional() })),
  stop_reason: z.string().nullish(),
  model: z.string().optional(),
  usage: z.object({
    input_tokens: tokens, output_tokens: tokens, cache_read_input_tokens: tokens, cache_creation_input_tokens: tokens,
  }).nullish().catch(null),
});

const chatReplySchema = z.object({
  choices: z.array(z.object({
    message: z.object({ content: z.string().nullish(), refusal: z.string().nullish() }),
    finish_reason: z.string().nullish(),
    error: z.unknown().optional(),
  })).min(1),
  model: z.string().optional(),
  usage: z.object({ prompt_tokens: tokens, completion_tokens: tokens }).nullish().catch(null),
});

/** Some local servers leave a model's thinking in front of its reply. Its
 *  opening tag can be missing, as some models' prompts already hold it: then
 *  only a closing tag that ends its line counts, so a reply that merely
 *  mentions one is kept whole. */
function withoutThinking(text: string): string {
  return text.replace(/^(?:\s*<think>[\s\S]*?<\/think>|[\s\S]*?<\/think>[ \t]*\r?\n)/, '');
}

/** Ask the model once. */
async function ask(server: PlainModelServer, model: string, system: string, user: string, signal: AbortSignal): Promise<Reply> {
  const name = plainModelName(server);
  const key = getApiKey(keyId(server));
  const cutOff = () => new Error(`${name}'s reply was cut off, so it wasn't used. The model may need a larger context.`);
  const unreadable = () => new Error(`${name} answered in a form Grove Bench can't read.`);

  if (server.provider === 'anthropic') {
    const parsed = anthropicReplySchema.safeParse(await request(server, '/messages', {
      key, signal, body: { model, max_tokens: ANTHROPIC_MAX_TOKENS, system, messages: [{ role: 'user', content: user }] },
    }));
    if (!parsed.success) throw unreadable();
    const { content, stop_reason, usage } = parsed.data;
    if (stop_reason === 'refusal') throw new Error(`${name} declined to answer.`);
    if (stop_reason === 'max_tokens' || stop_reason === 'model_context_window_exceeded') throw cutOff();
    return {
      text: content.flatMap((b) => (b.type === 'text' && b.text ? [b.text] : [])).join(''),
      usage: usage ? {
        models: [parsed.data.model ?? model], input: usage.input_tokens, output: usage.output_tokens,
        cacheRead: usage.cache_read_input_tokens, cacheWrite: usage.cache_creation_input_tokens,
      } : null,
    };
  }

  // No token limit or reasoning setting: which ones a model takes differs.
  const json = await request(server, '/chat/completions', {
    key, signal, body: { model, stream: false, messages: [{ role: 'system', content: system }, { role: 'user', content: user }] },
  });
  const parsed = chatReplySchema.safeParse(json);
  if (!parsed.success) {
    // OpenRouter can answer 200 and still say the model failed.
    const said = errorText(json);
    throw said ? new Error(`${name} answered with an error: ${said}`) : unreadable();
  }
  const { message, finish_reason, error } = parsed.data.choices[0];
  // The model behind the server failed part way: what it wrote isn't whole.
  if (error || finish_reason === 'error') {
    const said = errorText({ error });
    throw new Error(`${name} answered with an error${said ? `: ${said}` : '.'}`);
  }
  if (message.refusal || finish_reason === 'content_filter') throw new Error(`${name} declined to answer.`);
  if (finish_reason === 'length') throw cutOff();
  const usage = parsed.data.usage;
  return {
    text: withoutThinking(message.content ?? ''),
    usage: usage ? {
      models: [parsed.data.model ?? model], input: usage.prompt_tokens, output: usage.completion_tokens,
      cacheRead: 0, cacheWrite: 0, noCacheSplit: true,
    } : null,
  };
}

/** The model API, when the user gave it `job`; null when the thread's agent
 *  does it. */
export function plainModelFor(job: PlainModelJob): TextSource | null {
  const settings = getSettings().plainModel;
  if (!plainModelRuns(settings, job)) return null;
  const model = settings.model.trim();
  const ownServer = PLAIN_MODEL_PROVIDER_INFO[settings.provider || 'custom'].key !== 'needed';
  return {
    id: 'plain-model',
    displayName: plainModelName(settings),
    ...(ownServer ? { textTimeoutMs: OWN_SERVER_TIMEOUT_MS } : {}),
    generateText: async (system, user, options = {}) => {
      const start = performance.now();
      const purpose = options.purpose ?? 'text';
      const chars = system.length + user.length;
      try {
        if (!model) throw new Error('The model API has no model. Pick one in Settings > Tending.');
        const { text, usage } = await ask(settings, model, system, user, options.abortSignal ?? AbortSignal.timeout(TEST_TIMEOUT_MS));
        logger.info(textCallUsageLine(purpose, chars, usage && { ...usage, durationMs: performance.now() - start }));
        return text.trim();
      } catch (err) {
        logger.info(textCallUsageLine(purpose, chars, null, err instanceof Error ? err.message : String(err)));
        throw err;
      }
    },
  };
}

/** Goes up when the model API is found to work, or gets another key. */
let fixes = 0;

/** What does `job` now, for counting its failures (job-attempts.ts): '' for
 *  the thread's agent, and another key for each server and model, and once
 *  the user has fixed one that failed. */
export function plainModelAttemptKey(job: PlainModelJob): string {
  const settings = getSettings().plainModel;
  if (!plainModelRuns(settings, job)) return '';
  return JSON.stringify([plainModelBaseUrl(settings), settings.model.trim(), fixes]);
}

// ─── Settings ───

const modelListSchema = z.object({ data: z.array(z.object({ id: z.string() })) });

async function listWithKey(server: PlainModelServer, key: string | null): Promise<string[]> {
  // Anthropic gives 20 at a time unless asked for more.
  const path = server.provider === 'anthropic' ? '/models?limit=1000' : '/models';
  const parsed = modelListSchema.safeParse(await request(server, path, { key, signal: AbortSignal.timeout(LIST_TIMEOUT_MS) }));
  if (!parsed.success) throw new Error(`${plainModelName(server)} didn't give a list of models. You can still type a model's name.`);
  // A server in front of several can name a model more than once.
  return [...new Set(parsed.data.data.map((m) => m.id))].sort((a, b) => a.localeCompare(b));
}

/** The models the server offers. */
export function listPlainModels(server: PlainModelServer): Promise<string[]> {
  return listWithKey(server, getApiKey(keyId(server)));
}

/** Ask the model for one word. Resolves to how long it took, in ms. */
export async function testPlainModel(server: PlainModelServer, model: unknown): Promise<number> {
  if (typeof model !== 'string' || !model.trim()) throw new Error('Pick a model first.');
  const start = performance.now();
  const { text } = await ask(server, model.trim(), 'You are being checked. Reply with one word.', 'Reply with the word OK.', AbortSignal.timeout(TEST_TIMEOUT_MS));
  if (!text.trim()) throw new Error(`${plainModelName(server)} answered with no text. Try another model.`);
  fixes++;
  return Math.round(performance.now() - start);
}

export function plainModelKeyState(server: PlainModelServer): PlainModelKeyState {
  return { saved: getApiKey(keyId(server)) !== null, canStore: canStoreApiKey() };
}

/** Save a key, unless the server refuses it. One that can't be checked is
 *  saved: the server may be off, or the key not allowed to list models. */
export async function savePlainModelKey(server: PlainModelServer, rawKey: unknown): Promise<PlainModelKeyState> {
  const key = parseApiKey(rawKey);
  const signal = AbortSignal.timeout(LIST_TIMEOUT_MS);
  // OpenRouter lists its models with any key, or none.
  const path = server.provider === 'openrouter' ? '/key' : '/models';
  await request(server, path, { key, signal }).catch((err: unknown) => {
    if (err instanceof KeyRefusedError) {
      throw new Error('That key was refused. Check you copied all of it, or create a new one.', { cause: err });
    }
  });
  saveApiKey(keyId(server), key);
  fixes++;
  return plainModelKeyState(server);
}

export function clearPlainModelKey(server: PlainModelServer): PlainModelKeyState {
  clearApiKey(keyId(server));
  return plainModelKeyState(server);
}
