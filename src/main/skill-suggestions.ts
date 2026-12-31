/**
 * Skill suggestions: mine a repo's session event logs for recurring workflows
 * and propose skills that would package them.
 *
 * Two passes, in line with the memory-autosave design:
 *  1. A local heuristic pass is the gatekeeper — it clusters similar user
 *     prompts and counts repeated Bash commands across sessions, and only
 *     patterns seen in enough distinct sessions become candidates. No model
 *     call happens unless the heuristics found something.
 *  2. An optional distillation pass hands the surviving candidates to the
 *     adapter's one-shot generateText (the same offline mechanism memory
 *     extraction uses) to write a proper name/description/instruction draft.
 *     When the adapter can't generate text, heuristic drafts are used as-is.
 *     Each pattern is asked about once: what a skill covers, what the user
 *     dismissed and what the model has answered already isn't sent.
 */
import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import type { AgentEvent, SkillInfo, SkillSuggestion } from '../shared/types.js';
import { loadSkillSuggestionCache, saveSkillSuggestionCache, type SkillSuggestionCache } from './app-state.js';
import { logger } from './logger.js';
import { toolViewOf } from '../shared/tool-view.js';
import { eventsSinceAgentChange } from './agent-handoff.js';
import { isGrovePrompt } from '../shared/grove-prompts.js';
import { MAX_SKILL_DESCRIPTION_LENGTH, MAX_SKILL_NAME_LENGTH, skillNameProblem } from '../shared/skill-name.js';

// ─── Extraction from event logs ───

export interface SessionActivity {
  sessionId: string;
  /** User-authored prompts (system-injected turns filtered out). */
  prompts: string[];
  /** Normalized Bash commands the agent ran. */
  bashCommands: string[];
}

/** First line, collapsed whitespace, capped — enough to identify a command. */
export function normalizeCommand(command: string): string {
  return command.split(/\r?\n/)[0].replace(/\s+/g, ' ').trim().slice(0, 160);
}

/** Trivial commands that recur in every session and would only produce noise. */
const COMMAND_STOPLIST = /^(cd|ls|dir|pwd|cat|type|echo|git (status|diff|log|branch|add|show)\b|npm (test|install)$|node -v|npm -v)/i;

export function extractActivity(sessionId: string, events: AgentEvent[]): SessionActivity {
  const prompts: string[] = [];
  const bashCommands: string[] = [];
  for (const event of events) {
    if (event.type === 'user_message' && typeof event.text === 'string') {
      const text = event.text.trim();
      // Skip what Grove wrote (its buttons' prompts, a skill's run): it is
      // the same in every thread, and a scheduled skill would come back as a
      // suggestion to make it a skill.
      if (!text || isGrovePrompt(text)) continue;
      prompts.push(text.slice(0, 500));
    } else if (event.type === 'assistant_tool_use') {
      const view = toolViewOf(event);
      const command = view.kind === 'shell' ? view.command : undefined;
      if (typeof command === 'string' && command.trim()) {
        const normalized = normalizeCommand(command);
        if (normalized && !COMMAND_STOPLIST.test(normalized)) {
          bashCommands.push(normalized);
        }
      }
    }
  }
  return { sessionId, prompts, bashCommands };
}

// ─── Prompt clustering ───

const STOPWORDS = new Set([
  'the', 'and', 'for', 'with', 'that', 'this', 'from', 'then', 'them', 'they',
  'please', 'can', 'you', 'should', 'would', 'make', 'sure', 'into', 'when',
  'all', 'are', 'was', 'were', 'have', 'has', 'not', 'but', 'its', 'our',
  'use', 'using', 'also', 'each', 'need', 'want', 'like', 'just', 'more',
]);

/** Scripts written without spaces between words. */
const UNSPACED = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u;
const HANGUL = /\p{Script=Hangul}/u;

/** The words of a text, in any alphabet, without short and common ones.
 *  Text with no spaces between words counts by pairs of letters. */
export function tokenize(text: string): Set<string> {
  const tokens = new Set<string>();
  for (const word of text.normalize('NFKC').toLowerCase().split(/[^\p{L}\p{M}\p{N}]+/u)) {
    if (UNSPACED.test(word)) {
      const letters = [...word];
      for (let i = 0; i + 1 < letters.length; i++) tokens.add(letters[i] + letters[i + 1]);
    } else if (word.length >= (HANGUL.test(word) ? 2 : 3) && !STOPWORDS.has(word)) {
      // A Korean syllable is one letter here, so two make a word.
      tokens.add(word);
    }
  }
  return tokens;
}

export function jaccard(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let intersection = 0;
  for (const t of a) if (b.has(t)) intersection++;
  return intersection / (a.size + b.size - intersection);
}

export interface PromptSample {
  sessionId: string;
  text: string;
}

export interface PromptCluster {
  /** Representative prompt (the first one seen). */
  label: string;
  samples: PromptSample[];
  sessionCount: number;
}

/** Greedy single-pass clustering: a prompt joins the first cluster whose
 *  representative it overlaps with beyond the threshold. Cheap and stable —
 *  good enough for threshold gating, which is all this pass does. */
export function clusterPrompts(samples: PromptSample[], threshold = 0.5): PromptCluster[] {
  const clusters: Array<{ label: string; samples: PromptSample[]; tokens: Set<string> }> = [];
  for (const sample of samples) {
    const tokens = tokenize(sample.text);
    if (tokens.size < 3) continue; // too short to identify a workflow
    const match = clusters.find((c) => jaccard(c.tokens, tokens) >= threshold);
    if (match) {
      match.samples.push(sample);
    } else {
      clusters.push({ label: sample.text, samples: [sample], tokens });
    }
  }
  return clusters.map(({ tokens: _t, ...cluster }) => ({
    ...cluster,
    sessionCount: new Set(cluster.samples.map((s) => s.sessionId)).size,
  }));
}

// ─── Pattern candidates ───

/** Suggestions shown at once, which also keeps distillation one small call. */
const MAX_SUGGESTIONS = 8;

export interface PatternCandidate {
  kind: 'prompt' | 'command';
  /** Representative prompt or command. */
  label: string;
  sessionCount: number;
  occurrences: number;
  examples: string[];
}

export function findPatterns(activities: SessionActivity[], minSessions = 3): PatternCandidate[] {
  const candidates: PatternCandidate[] = [];

  // Recurring asks: similar prompts across enough distinct sessions
  const samples = activities.flatMap((a) => a.prompts.map((text) => ({ sessionId: a.sessionId, text })));
  for (const cluster of clusterPrompts(samples)) {
    if (cluster.sessionCount >= minSessions) {
      candidates.push({
        kind: 'prompt',
        label: cluster.label,
        sessionCount: cluster.sessionCount,
        occurrences: cluster.samples.length,
        examples: cluster.samples.slice(0, 3).map((s) => s.text.slice(0, 200)),
      });
    }
  }

  // Recurring commands: the same normalized command across enough sessions
  const bySessions = new Map<string, Set<string>>();
  const counts = new Map<string, number>();
  for (const activity of activities) {
    for (const command of activity.bashCommands) {
      (bySessions.get(command) ?? bySessions.set(command, new Set()).get(command)!).add(activity.sessionId);
      counts.set(command, (counts.get(command) ?? 0) + 1);
    }
  }
  for (const [command, sessions] of bySessions) {
    if (sessions.size >= minSessions) {
      candidates.push({
        kind: 'command',
        label: command,
        sessionCount: sessions.size,
        occurrences: counts.get(command) ?? sessions.size,
        examples: [command],
      });
    }
  }

  // Strongest signals first.
  return candidates.sort((a, b) => b.sessionCount - a.sessionCount || b.occurrences - a.occurrences);
}

// ─── Heuristic suggestion drafts ───

/** Stable id from the pattern label, so dismissals survive re-analysis. */
export function suggestionId(label: string): string {
  let hash = 5381;
  for (let i = 0; i < label.length; i++) {
    hash = ((hash << 5) + hash + label.charCodeAt(i)) >>> 0;
  }
  return hash.toString(16);
}

/** From its first words. A skill's name takes only a-z and digits, so a
 *  pattern in another alphabet may have none to give. */
function kebabName(candidate: PatternCandidate): string {
  const words = [...tokenize(candidate.label)].filter((word) => /^[a-z0-9]+$/.test(word)).slice(0, 3);
  const name = words.join('-').slice(0, MAX_SKILL_NAME_LENGTH).replace(/-+$/, '');
  return name || 'recurring-workflow';
}

export function suggestionFromPattern(candidate: PatternCandidate): SkillSuggestion {
  const where = `${candidate.sessionCount} threads`;
  return {
    id: suggestionId(candidate.label),
    kind: candidate.kind,
    name: kebabName(candidate),
    description: candidate.kind === 'prompt'
      ? `Use when asked to: ${candidate.label.slice(0, 140)}`
      : `Use when the workflow needs: ${candidate.label}`,
    draftInstructions: candidate.kind === 'prompt'
      ? `Recurring request across ${where}. Examples:\n${candidate.examples.map((e) => `- ${e}`).join('\n')}\n\nDocument the proven steps for this task here.`
      : `This command ran in ${where} (${candidate.occurrences} times total):\n\n\`\`\`\n${candidate.label}\n\`\`\`\n\nDocument when to run it, what to check first, and how to verify the result.`,
    rationale: candidate.kind === 'prompt'
      ? `Similar requests in ${where} (${candidate.occurrences} prompts)`
      : `Same command run in ${where} (${candidate.occurrences} times)`,
    evidence: candidate.examples,
    sessionCount: candidate.sessionCount,
  };
}

// ─── Coverage filter ───

/** A pattern as something saved remembers it: its command, or some of its
 *  prompts. */
interface KnownPattern {
  kind: 'prompt' | 'command';
  texts: string[];
}

function patternOf(s: SkillSuggestion): KnownPattern {
  // One saved before `kind` was: a prompt pattern has three examples.
  return { kind: s.kind ?? (s.evidence.length === 1 ? 'command' : 'prompt'), texts: s.evidence };
}

/** Whether a candidate is a pattern known from before. A command is the
 *  same only as the same command: `npm run build` and `npm run lint` share
 *  most of their words. Prompts are by how much they overlap, as a cluster's
 *  first prompt changes when older threads drop out of the ones read. */
function isPattern(candidate: PatternCandidate, known: KnownPattern): boolean {
  if (candidate.kind !== known.kind) return false;
  if (candidate.kind === 'command') return known.texts.includes(candidate.label);
  const tokens = tokenize(candidate.label);
  return known.texts.some((text) => jaccard(tokenize(text), tokens) >= 0.5);
}

/** Drop the patterns of suggestions the user dismissed: the same ones, or
 *  mined from much the same requests. */
export function filterDismissed(candidates: PatternCandidate[], cache: Pick<SkillSuggestionCache, 'dismissedIds' | 'dismissedEvidence'>): PatternCandidate[] {
  const evidence = cache.dismissedEvidence ?? [];
  const tokens = evidence.map(tokenize);
  return candidates.filter((c) => {
    if (cache.dismissedIds.includes(suggestionId(c.label))) return false;
    if (c.kind === 'command') return !evidence.includes(c.label);
    return !c.examples.some((example) => {
      const own = tokenize(example);
      return tokens.some((d) => jaccard(d, own) >= 0.5);
    });
  });
}

/** Whether `text` has `command` in it, whole: `npm run lint` isn't in
 *  `npm run lint:fix`. */
function hasCommand(text: string, command: string): boolean {
  const flat = text.replace(/\s+/g, ' ');
  for (let at = flat.indexOf(command); at !== -1; at = flat.indexOf(command, at + 1)) {
    if (!/[\w:-]/.test(flat[at - 1] ?? '') && !/[\w:-]/.test(flat[at + command.length] ?? '')) return true;
  }
  return false;
}

/** Drop suggestions an existing skill already covers: same name, a
 *  description that names the command, or for requests one that
 *  substantially overlaps. */
export function filterCovered(suggestions: SkillSuggestion[], existing: SkillInfo[]): SkillSuggestion[] {
  const existingNames = new Set(existing.map((s) => s.name));
  const existingTokens = existing.map((s) => tokenize(`${s.name} ${s.description}`));
  return suggestions.filter((suggestion) => {
    if (existingNames.has(suggestion.name)) return false;
    const { kind, texts } = patternOf(suggestion);
    if (kind === 'command') return !existing.some((s) => texts.some((command) => hasCommand(s.description, command)));
    const tokens = tokenize(`${suggestion.name} ${suggestion.description}`);
    return !existingTokens.some((et) => jaccard(et, tokens) >= 0.5);
  });
}

// ─── LLM distillation ───

const distilledItemSchema = z.object({
  patternIndex: z.number().int().min(0),
  // A name Add skill would take (shared/skill-name.ts).
  name: z.string().refine((name) => skillNameProblem(name) === null),
  description: z.string().min(1).max(MAX_SKILL_DESCRIPTION_LENGTH),
  instructions: z.string().min(1),
  rationale: z.string().min(1),
});

/** Pull the first JSON array out of a model reply (tolerates code fences and
 *  prose around it) and keep its well-formed items, so one bad item doesn't
 *  lose the rest. An empty array is an answer: no pattern is worth a skill.
 *  Null when no array came back, or none of its items will do. */
export function parseDistilled(text: string): z.infer<typeof distilledItemSchema>[] | null {
  const match = text.match(/\[[\s\S]*\]/);
  if (!match) return null;
  try {
    const raw: unknown = JSON.parse(match[0]);
    if (!Array.isArray(raw)) return null;
    const items = raw.slice(0, MAX_SUGGESTIONS).flatMap((item) => {
      const parsed = distilledItemSchema.safeParse(item);
      return parsed.success ? [parsed.data] : [];
    });
    return raw.length > 0 && items.length === 0 ? null : items;
  } catch {
    return null;
  }
}

const DISTILL_SYSTEM_PROMPT = [
  'You turn recurring developer-workflow patterns into agent skill proposals.',
  'You receive a JSON array of patterns mined from coding-session history: each has kind ("prompt" = similar user requests, "command" = a repeatedly run shell command), a representative label, occurrence counts, and examples.',
  'Reply with ONLY a JSON array. For each pattern genuinely worth packaging as a reusable skill, output {"patternIndex": <index into the input array>, "name": "<kebab-case skill name>", "description": "<one sentence: when the agent should invoke it>", "instructions": "<concise markdown instruction body with concrete steps/commands from the evidence>", "rationale": "<one short sentence why this recurs>"}.',
  'Skip weak patterns rather than padding the list. Never invent workflows not present in the input.',
].join('\n');

type TextGenerator = (systemPrompt: string, userMessage: string, options?: { cwd?: string }) => Promise<string>;

export async function distillSuggestions(
  generateText: TextGenerator,
  candidates: PatternCandidate[],
  cwd?: string,
): Promise<SkillSuggestion[] | null> {
  const reply = await generateText(DISTILL_SYSTEM_PROMPT, JSON.stringify(candidates, null, 2), cwd ? { cwd } : undefined);
  const parsed = parseDistilled(reply);
  if (!parsed) return null;
  const suggestions: SkillSuggestion[] = [];
  for (const item of parsed) {
    const candidate = candidates[item.patternIndex];
    if (!candidate) continue; // model pointed at a pattern that doesn't exist
    suggestions.push({
      id: suggestionId(candidate.label),
      kind: candidate.kind,
      name: item.name,
      description: item.description,
      draftInstructions: item.instructions,
      rationale: item.rationale,
      evidence: candidate.examples,
      sessionCount: candidate.sessionCount,
    });
  }
  return suggestions;
}

// ─── Orchestration ───

export interface AnalyzeOptions {
  repoPath: string;
  sessionIds: string[];
  eventsDir: string;
  existingSkills: SkillInfo[];
  /** Optional one-shot text generation (adapter.generateText). */
  generateText?: TextGenerator | null;
  /** Patterns must appear in at least this many distinct sessions. */
  minSessions?: number;
  /** Most recent sessions to read (bounded I/O). */
  maxSessions?: number;
}

/** The events of a thread's log that the analysis reads: user messages,
 *  tool calls and agent switches. Read without blocking the main process,
 *  and a line that can't be one of those isn't parsed. */
async function readEventLog(eventsDir: string, sessionId: string): Promise<AgentEvent[]> {
  let raw: string;
  try {
    raw = await fs.promises.readFile(path.join(eventsDir, `${sessionId}.jsonl`), 'utf-8');
  } catch {
    return []; // no log for this session
  }
  const events: AgentEvent[] = [];
  for (const line of raw.split('\n')) {
    if (!line.includes('"user_message"') && !line.includes('"assistant_tool_use"') && !line.includes('"agent_changed"')) continue;
    try { events.push(JSON.parse(line) as AgentEvent); } catch { /* torn write — skip line */ }
  }
  return events;
}

/** Mine the repo's session logs and refresh the cached suggestions. */
export async function analyzeRepo(opts: AnalyzeOptions): Promise<SkillSuggestion[]> {
  const minSessions = opts.minSessions ?? 3;
  const sessionIds = opts.sessionIds.slice(-1 * (opts.maxSessions ?? 30));
  const activities: SessionActivity[] = [];
  // One log at a time, so a project with long threads doesn't hold them
  // all in memory at once.
  for (const id of sessionIds) {
    // A switched conversation's turns before the switch belong to another
    // provider (agent-handoff.ts).
    const activity = extractActivity(id, eventsSinceAgentChange(await readEventLog(opts.eventsDir, id)));
    if (activity.prompts.length > 0 || activity.bashCommands.length > 0) activities.push(activity);
  }

  const cache: SkillSuggestionCache = loadSkillSuggestionCache(opts.repoPath) ?? { suggestions: [], dismissedIds: [], analyzedAt: 0 };
  // Dismissed and covered ones go before the cut and the call, so they
  // neither take the place of others nor cost anything.
  const candidates = filterDismissed(findPatterns(activities, minSessions), cache)
    .filter((c) => filterCovered([suggestionFromPattern(c)], opts.existingSkills).length > 0);

  // What the model has answered about stays as it answered. Before Grove
  // kept that, at least what it suggested is known.
  const answered: KnownPattern[] = cache.asked?.map((a) => ({ kind: a.kind, texts: [a.label] })) ?? cache.suggestions.map(patternOf);
  const settled = candidates.filter((c) => answered.some((a) => isPattern(c, a)));
  const kept = filterCovered(cache.suggestions, opts.existingSkills).filter((s) => settled.some((c) => isPattern(c, patternOf(s))));
  const fresh = candidates.filter((c) => !settled.includes(c)).slice(0, Math.max(0, MAX_SUGGESTIONS - kept.length));

  let suggestions = [...kept, ...fresh.map(suggestionFromPattern)];
  const asked = settled.map(({ kind, label }) => ({ kind, label }));
  if (fresh.length > 0 && opts.generateText) {
    try {
      const distilled = await distillSuggestions(opts.generateText, fresh, opts.repoPath);
      if (distilled) suggestions = [...kept, ...filterCovered(distilled, opts.existingSkills)];
      // Asked, also when the answer made no sense: another would cost as much.
      asked.push(...fresh.map(({ kind, label }) => ({ kind, label })));
    } catch (err) {
      logger.warn('[skill-suggestions] distillation failed — using heuristic drafts:', err);
    }
  }

  // Read again: one may have been dismissed while the model answered.
  const dismissed = loadSkillSuggestionCache(opts.repoPath)?.dismissedIds ?? cache.dismissedIds;
  suggestions = suggestions.filter((s) => !dismissed.includes(s.id));
  saveSkillSuggestionCache(opts.repoPath, {
    suggestions,
    dismissedIds: dismissed,
    ...(cache.dismissedEvidence ? { dismissedEvidence: cache.dismissedEvidence } : {}),
    asked,
    analyzedAt: Date.now(),
  });
  return suggestions;
}

export function getCachedSuggestions(repoPath: string): SkillSuggestion[] {
  return loadSkillSuggestionCache(repoPath)?.suggestions ?? [];
}

export function dismissSuggestion(repoPath: string, suggestionId: string): void {
  const cache = loadSkillSuggestionCache(repoPath) ?? { suggestions: [], dismissedIds: [], analyzedAt: 0 };
  if (!cache.dismissedIds.includes(suggestionId)) cache.dismissedIds.push(suggestionId);
  const evidence = cache.suggestions.find((s) => s.id === suggestionId)?.evidence ?? [];
  if (evidence.length > 0) {
    cache.dismissedEvidence = [...(cache.dismissedEvidence ?? []), ...evidence];
  }
  cache.suggestions = cache.suggestions.filter((s) => s.id !== suggestionId);
  saveSkillSuggestionCache(repoPath, cache);
}
