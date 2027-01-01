/**
 * How a conversation's agent is configured: starting mode and controls, the
 * system prompt Grove adds, model ids, and the read-safe sandbox.
 */
import path from 'node:path';
import type { AgentEvent, PermissionMode } from '../shared/types.js';
import { CONTROL_IDS } from '../shared/types.js';
import { drawnLine } from '../shared/drawn-text.js';
import type { AgentAdapter } from './adapters/types.js';
import * as memory from './memory.js';
import * as followUps from './follow-ups.js';
import { getCavemanPrompt } from './caveman.js';

/**
 * Sandbox settings for Read-safe-mode queries: OS-level enforcement layered
 * under the read-only classifier (see read-only-tools.ts). Writes are confined
 * to the worktree, Bash approval stays with the classifier (no blanket
 * auto-allow), and the model cannot opt commands out of the sandbox. Degrades
 * gracefully — with a warning, running unsandboxed — on machines where
 * sandbox dependencies are unavailable; the classifier remains the approval
 * gate either way.
 *
 * The provider's native 'auto' mode gets no Grove-imposed sandbox: its
 * classifier is the approval layer, and any sandbox the user configured in
 * their own Claude settings still applies.
 */
export function readSafeSandbox(worktreePaths: readonly string[]): Record<string, unknown> {
  return {
    enabled: true,
    failIfUnavailable: false,
    autoAllowBashIfSandboxed: false,
    allowUnsandboxedCommands: false,
    // The thread's worktree, and its linked projects' worktrees.
    filesystem: { allowWrite: [...worktreePaths] },
  };
}

/** Shown the first time a conversation runs in read-safe mode. The sandbox
 *  is requested with failIfUnavailable: false, so where it can't start the
 *  agent's commands run unsandboxed (the SDK only logs a warning). */
export const READ_SAFE_SANDBOX_WARNING =
  'Read-safe mode asks for an OS sandbox, but runs without one if it can\'t start on this machine ' +
  '(on Windows the sandbox has to be set up first). Without it, commands the read-only check lets ' +
  'through run unsandboxed, so treat that check as a convenience, not protection.';

/** Shown instead for agents Grove can't give a sandbox (capabilities.sandbox
 *  is false, as for every ACP agent). */
export const READ_SAFE_NO_SANDBOX_WARNING =
  'Read-safe mode has no OS sandbox with this agent: commands the read-only check lets through run ' +
  'without one, so treat that check as a convenience, not protection.';

/** The read-safe warning that is true for this agent. */
export function readSafeWarning(hasSandbox: boolean): string {
  return hasSandbox ? READ_SAFE_SANDBOX_WARNING : READ_SAFE_NO_SANDBOX_WARNING;
}

/** Whether a conversation has already shown a read-safe sandbox warning. */
export function hasSandboxWarning(history: readonly AgentEvent[]): boolean {
  return history.some((e) => e.type === 'status'
    && (e.message === READ_SAFE_SANDBOX_WARNING || e.message === READ_SAFE_NO_SANDBOX_WARNING));
}

/**
 * The permission mode a new conversation starts in: the one asked for, else
 * the saved default for this agent, else 'default'. One the adapter does not
 * offer on this model (e.g. native auto mode on Haiku) falls back to the
 * adapter's default mode.
 */
export function startingPermissionMode(
  adapter: Pick<AgentAdapter, 'getControls'>,
  model: string | null,
  requested: string | undefined,
  savedDefault: string | undefined,
): PermissionMode {
  const descriptor = adapter.getControls(model).find((d) => d.id === CONTROL_IDS.permissionMode);
  const mode = requested || savedDefault || 'default';
  return (descriptor && !descriptor.options.some((o) => o.value === mode)
    ? descriptor.default
    : mode) as PermissionMode;
}

/** The saved mode a thread comes back in, on a restart or with another
 *  agent. Auto asks about almost nothing, so it only comes back when it is
 *  also what the agent's new threads start in (else: that default). */
export function restoredPermissionMode(saved: PermissionMode | undefined, savedDefault: string | undefined): PermissionMode | undefined {
  return saved === 'auto' && savedDefault !== 'auto' ? undefined : saved;
}

/**
 * Initial control values for a new session: each of the adapter's declared
 * controls (except permissionMode, which has its own session field) starts
 * at the descriptor default, overlaid with the user's saved default for that
 * adapter, then with the value chosen for this conversation. Each layer only
 * applies when the descriptor offers that value, so an unoffered choice
 * falls back to the saved default rather than past it.
 */
export function initialControls(
  adapter: Pick<AgentAdapter, 'getControls'>,
  model: string | null,
  adapterDefaults: Record<string, string> | undefined,
  chosen?: Record<string, string> | null,
): Record<string, string> {
  const values: Record<string, string> = {};
  for (const d of adapter.getControls(model)) {
    if (d.id === CONTROL_IDS.permissionMode) continue;
    const offered = (v: string | undefined): v is string => !!v && d.options.some((o) => o.value === v);
    values[d.id] = d.default;
    const saved = adapterDefaults?.[d.id];
    if (offered(saved)) values[d.id] = saved;
    const pick = chosen?.[d.id];
    if (offered(pick)) values[d.id] = pick;
  }
  return values;
}

/**
 * Normalise a provider-reported model string back to a known picker id.
 * The SDK reports resolved/dated aliases (e.g. "claude-opus-4-8-20260101");
 * we map those back to the short id the picker and settings use. Returns
 * null when unrecognised so callers can keep the existing value.
 */
export function normalizeModelId(raw: string | undefined, adapter: Pick<AgentAdapter, 'getModels'>): string | null {
  if (!raw) return null;
  const models = adapter.getModels();
  const exact = models.find((m) => m.id === raw);
  if (exact) return exact.id;
  // Longest prefix wins: "claude-opus-5-5-<date>" also starts with
  // "claude-opus-5", so list order alone can't be trusted here.
  const prefixed = models
    .filter((m) => raw.startsWith(m.id))
    .sort((a, b) => b.id.length - a.id.length)[0];
  return prefixed?.id ?? null;
}

/** What Grove's addition to the system prompt is built from. */
export interface AppendedPromptOptions {
  /** The thread's id, which names its plan file in memory. */
  threadId: string;
  cwd: string;
  repoPath: string;
  userAppend: string | null;
  cavemanMode: Parameters<typeof getCavemanPrompt>[0];
  /** The thread's linked projects (docs/linked-projects-plan.md). */
  linked?: readonly LinkedProjectNote[];
  /** The user's other git projects, by path: those the thread doesn't work
   *  in. None given for a thread that can't link any repository. */
  otherProjects?: readonly string[] | null;
}

/** One named part of Grove's addition to the system prompt. */
export interface AppendedPromptPart {
  name: string;
  text: string;
}

/** The text Grove appends to the agent's system prompt, from its parts
 *  (appendedSystemPromptParts). Null when there is nothing to add. */
export function joinAppendedPrompt(parts: readonly AppendedPromptPart[]): string | null {
  return parts.map((p) => p.text).join('\n\n') || null;
}

/**
 * The parts of the text Grove appends to the agent's system prompt: path
 * rules, linked projects, the user's other projects, project memory, follow-ups, caveman mode and the
 * user's own addition, in that order, leaving out empty ones. Each is named
 * for the token log (token-usage-log.ts).
 */
export function appendedSystemPromptParts(opts: AppendedPromptOptions): AppendedPromptPart[] {
  const others = (opts.linked?.length ?? 0) > 0;
  const builtInPrompt = [
    'IMPORTANT PATH RULES — you are already in your project directory. Follow these strictly:',
    // Every agent gets these, so they name no agent's tools.
    '- Use RELATIVE paths (e.g. "src/foo.ts") for ALL file operations: reading, editing, writing and searching files. NEVER use absolute paths like "' + opts.cwd.replace(/\\/g, '/').slice(0, 30) + '...". Just use paths relative to the project root.'
      + (others ? ' Files in the other projects listed below are the exception: use absolute paths there.' : ''),
    '- Files the user attaches to a message are the one exception: they are saved outside the project, so open them by the absolute path given.',
    '- When running shell commands, use short command names (npm, npx, node, git) not absolute paths to binaries.',
    '- Do NOT use `cd` to navigate to your current working directory before running commands — you are already there.',
    '- If you see an absolute path in tool output or environment info, do NOT repeat it back in your tool calls. Convert it to a relative path from the project root.'
      + (others ? ' Paths in the other projects listed below stay absolute.' : ''),
  ].join('\n');
  const linkedPrompt = others ? linkedProjectsPrompt(opts.linked!) : null;
  const memoryPrompt = memory.getMemoryForSystemPrompt(opts.repoPath, opts.threadId);
  const followUpsPrompt = followUps.followUpsForSystemPrompt(opts.repoPath);
  const cavemanPrompt = getCavemanPrompt(opts.cavemanMode);
  const parts: Array<{ name: string; text: string | null }> = [
    { name: 'path rules', text: builtInPrompt },
    { name: 'linked projects', text: linkedPrompt },
    { name: 'other projects', text: opts.otherProjects ? otherProjectsPrompt(opts.otherProjects) : null },
    { name: 'project memory', text: memoryPrompt },
    { name: 'follow-ups', text: followUpsPrompt },
    { name: 'caveman mode', text: cavemanPrompt },
    { name: 'your own addition', text: opts.userAppend },
  ];
  return parts.filter((p): p is AppendedPromptPart => !!p.text);
}

/** A linked project as the agent is told about it. */
export interface LinkedProjectNote {
  /** The project's name (its folder's). */
  name: string;
  /** The thread's worktree of it, where the agent works. */
  path: string;
  /** The project's own folder, which the agent must leave alone. */
  repoPath: string;
  /** Instruction files in the worktree the agent should read itself, as
   *  names (AGENTS.md): those its agent doesn't load on its own. */
  instructions: string[];
}

/**
 * What the agent is told, ahead of its next message, when a project is
 * linked or unlinked part way through the thread
 * (docs/linked-projects-plan.md). The system prompt says it too from the
 * restart on, but an ACP agent gets Grove's instructions only with a new
 * session, and a resumed one carries its first.
 */
export function linkChangeNote(change: { linked: LinkedProjectNote; warning?: string } | { unlinked: { name: string; path: string } }): string {
  if ('unlinked' in change) {
    const { name, path: wt } = change.unlinked;
    return `Note from Grove Bench: this thread no longer works in ${name}. Its worktree at ${wt} was removed, so don't read or edit files there.\n`;
  }
  const l = change.linked;
  return [
    `Note from Grove Bench: this thread now also works in ${l.name}, through a git worktree made for it at ${l.path}, on the same branch name as this project.`,
    ...linkedWorktreeRules(l),
    ...(change.warning ? [`Setting it up didn't all work: ${clipOutput(change.warning)}`] : []),
    '',
  ].join('\n');
}

/** What the agent is told, ahead of its first message, when setting up the
 *  thread's worktree didn't all work. */
export const setupNote = (warnings: string[]): string =>
  `Note from Grove Bench: setting up this thread didn't all work. The user was shown this:\n${warnings.map(clipOutput).join('\n\n')}\nThat is the end of the note.\n\n`;

/** An error with a command's output, cut in its middle: how it begins says
 *  what failed, and the end of the output why. */
const clipOutput = (text: string): string => (text.length > 4_000 ? `${text.slice(0, 500)}\n[…]\n${text.slice(-3_500)}` : text);

/** How the agent works in a linked project, when told of it part way. */
export function linkedWorktreeRules(l: LinkedProjectNote): string[] {
  return [
    `Make every change to ${l.name} in that worktree, never in the project's own folder (${l.repoPath}). Use absolute paths inside it, and run git for it with \`git -C "${l.path}"\`.`,
    ...l.instructions.map((file) => `Before working in ${l.name}, read ${path.join(l.path, file)}: it says how to work in that project.`),
  ];
}

/** The most of the user's other projects the prompt lists. */
const OTHER_PROJECTS_MAX = 20;

/** The part of the prompt about work outside the thread's own project: the
 *  user's other projects, so the agent finds one by its name, and to link
 *  any git repository (project_link) before changing it. */
function otherProjectsPrompt(projects: readonly string[]): string {
  const shown = projects.slice(0, OTHER_PROJECTS_MAX);
  return [
    ...(shown.length > 0
      ? ["THE USER'S OTHER PROJECTS: the user also has these projects in Grove Bench, which this thread doesn't work in:"]
      : ['OTHER GIT REPOSITORIES:']),
    ...shown.map((p) => `- ${drawnLine(path.basename(p))}: ${drawnLine(p)}`),
    ...(projects.length > shown.length ? [`(${projects.length - shown.length} more not listed.)`] : []),
    `- When what the user asked for needs a change in ${shown.length > 0 ? 'one of them, or in any other git repository outside this project' : 'a git repository outside this project'}, call project_link (grove-projects) with its ${shown.length > 0 ? 'name (the full path of one not listed)' : 'full path'} and your reason before you change anything there. `
      + "The user is asked, once for each, and you get a worktree of it to work in. Never change files in its own folder, with a shell command either.",
    "- Reading files there needs no link. For work there that the user didn't ask for, add a follow-up instead of linking the project.",
  ].join('\n');
}

/** The part of the prompt about the thread's linked projects: where each
 *  worktree is, that the project's own folder isn't to be edited, and which
 *  instruction files to read there. */
export function linkedProjectsPrompt(links: readonly LinkedProjectNote[]): string {
  return [
    'OTHER PROJECTS: this thread also works in these projects. Each is a git worktree made for this thread, on the same branch name as this project:',
    ...links.map((l) => `- ${l.name}: ${l.path} (the project's own folder, ${l.repoPath}, is not yours to edit)`),
    '- Make every change to these projects in their worktree above, never in the project\'s own folder. Use absolute paths inside the worktree.',
    '- Run git for one of them with `git -C "<its worktree>"`, so it works on that worktree\'s branch.',
    ...links.flatMap((l) => l.instructions.map((file) => `- Before working in ${l.name}, read ${path.join(l.path, file)}: it says how to work in that project.`)),
  ].join('\n');
}
