import type { AgentAdapter } from './adapters/types.js';
import type { TextSource } from './plain-model.js';
import { backgroundModelFor } from './background-tasks.js';

/**
 * One-reply background requests (branch names, commit messages, conversation
 * goals): the conversation's agent on its background model, or the model API
 * the user gave the job to (plain-model.ts), and a time limit.
 */

/** How long a background request may take before it is given up. */
export const BACKGROUND_TEXT_TIMEOUT_MS = 60_000;

type TextAgent = TextSource & { generateText: NonNullable<AgentAdapter['generateText']> };

/** Throw unless the agent can generate text. Callers run it before any slow
 *  work (reading a diff, say), so an agent without it fails fast. */
export function assertTextGeneration(adapter: TextSource): asserts adapter is TextAgent {
  if (!adapter.generateText) {
    throw new Error(`The ${adapter.displayName} agent does not support text generation`);
  }
}

/** Ask the agent for one short reply on its background model, with as little
 *  reasoning as the model allows (`brief`), giving up after `timeoutMs` (or
 *  the source's own limit, when that is longer) or when `signal` aborts. `purpose` names the request in the token log
 *  (token-usage-log.ts). `instructionFiles: false` leaves the project's
 *  instruction files out, for a reply that doesn't follow its rules. Throws
 *  when the agent can't generate text. */
export async function generateBackgroundText(
  adapter: TextSource,
  systemPrompt: string,
  userMessage: string,
  cwd: string,
  { purpose, timeoutMs = BACKGROUND_TEXT_TIMEOUT_MS, signal, instructionFiles }: { purpose: string; timeoutMs?: number; signal?: AbortSignal; instructionFiles?: boolean },
): Promise<string> {
  assertTextGeneration(adapter);
  signal?.throwIfAborted();
  const abortController = new AbortController();
  const timeout = setTimeout(() => abortController.abort(), Math.max(timeoutMs, adapter.textTimeoutMs ?? 0));
  const abort = () => abortController.abort();
  signal?.addEventListener('abort', abort, { once: true });
  try {
    return await adapter.generateText(systemPrompt, userMessage, {
      cwd,
      purpose,
      abortSignal: abortController.signal,
      model: backgroundModelFor(adapter),
      brief: true,
      ...(instructionFiles === false ? { instructionFiles } : {}),
    });
  } finally {
    clearTimeout(timeout);
    signal?.removeEventListener('abort', abort);
  }
}

/** How a model starts when it turns a job down, asks something back or talks
 *  about it, with the word after it, as "Sorry page" may well be a subject. */
const CHATTER = new RegExp(`^(?:${[
  "i(?:'m| am) (?:sorry|afraid|unable|not (?:able|sure))",
  "i (?:can't|cannot|can not|can only|couldn't|could not|won't|will not|don't|do not|need|would|apologi[sz]e)",
  "i(?:'ll|'d) ",
  'sorry\\s*(?:[,.!:]|but|i\\b)',
  'unfortunately\\b',
  'as an ai\\b',
  '(?:could|can|would) you\\b',
  'please (?:provide|share|tell|paste|give|send|clarify)\\b',
  '(?:unable|not able) to\\b',
  "there(?:'s| is| are) (?:no|not|nothing)\\b",
  "it (?:looks like|seems|appears)\\b",
].join('|')})`, 'i');

/** Whether a reply is a refusal, a question or a remark rather than the short
 *  text that was asked for. */
export function isChatter(text: string): boolean {
  return CHATTER.test(text.trimStart().replace(/[’‘]/g, "'"));
}

/** The error for a reply that isn't what was asked for (`wanted`). */
export function notWhatWasAsked(wanted: string, reply: string): Error {
  const said = reply.trim().replace(/\s+/g, ' ');
  if (!said) return new Error(`The agent returned an empty ${wanted}`);
  return new Error(`The agent didn't give a ${wanted}. It said: "${said.length > 200 ? `${said.slice(0, 200)}…` : said}"`);
}

/** The body of a reply wrapped in one ``` fence (trimmed), else the reply. */
export function unwrapFence(text: string): string {
  const fence = text.match(/^```[a-z]*\n([\s\S]*?)\n?```$/);
  return fence ? fence[1].trim() : text;
}
