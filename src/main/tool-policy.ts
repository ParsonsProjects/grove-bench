/**
 * What Grove decides about a tool call before the user is asked, the same way
 * for every agent. The Claude Code adapter runs it from the SDK's canUseTool,
 * the ACP adapter on each permission request (and to warn about calls the
 * agent made without asking). Anything left as 'ask' goes to the session's
 * permission handler (session-permissions.ts), where Read-safe mode can still
 * approve read-only calls.
 *
 * The order: the thread's allowed tools, the user's deny and allow rules,
 * reads of the files the user attached, Grove's own tools, commands a deny
 * rule can't be checked against (asked about), then the agent's own checks
 * (`guard`, Claude's sandbox), "always allow", and edits inside the worktree
 * (but not its git files or the agents' settings) in Edit and Read-safe modes.
 */
import fs from 'node:fs';
import path from 'node:path';
import type { ToolCategory, ToolRule } from '../shared/types.js';
import type { ToolView } from '../shared/tool-view.js';
import { checkToolRules, denyMightHide, isPathInside, type ShellSyntax } from './agent-utils.js';
import { isAutoAllowedGroveTool } from './adapters/grove-tools.js';
import type { GroveServerName } from '../shared/grove-tools.js';
import type { AdapterConfig } from './adapters/types.js';

/** A tool call as the policy sees it. Each adapter builds it its own way. */
export interface PolicyCall {
  /** The name Grove keys the call by (allowed tools, always-allow, rules). */
  toolName: string;
  category: ToolCategory;
  view: ToolView;
  /** What a rule's glob is matched against: the command, path, URL, ... */
  specifier: string;
  /** Shells a command may be read as. A deny under any of them denies; an
   *  allow needs all of them. Default: bash. */
  shells?: readonly ShellSyntax[];
}

export interface PolicyContext {
  cwd: string;
  /** The folder the user's attached files are saved in: reading there needs no prompt. */
  attachmentsDir?: string | null;
  /** The only tools this thread may use, when set. */
  allowedTools?: ReadonlySet<string> | null;
  toolAllowRules: readonly ToolRule[];
  toolDenyRules: readonly ToolRule[];
  /** Tools the user said to always allow in this thread. */
  alwaysAllowedTools: ReadonlySet<string>;
  /** Grove's own MCP servers this agent was given (groveServersOf): their
   *  memory, follow-up and Preview looking tools run without a prompt. */
  groveServers?: ReadonlySet<GroveServerName>;
  /** Approve edits whose every path is inside `cwd`, or inside one of
   *  `linkedWorktrees` (editsInsideWorktree): Edit and Read-safe modes. */
  approveEditsInWorktree?: boolean;
  /** The thread's linked projects' worktrees (AdapterConfig.linkedWorktrees),
   *  and for Claude Code the other folders it may work in. */
  linkedWorktrees?: readonly string[] | null;
  /** Linked projects' own folders (AdapterConfig.protectedEditRoots): an
   *  edit there is refused, whatever the rules say. */
  protectedEditRoots?: readonly string[] | null;
  /** The agent's own checks, run after the rules and before standing
   *  approvals, so "always allow" can't get past them (Claude's sandbox). */
  guard?: () => PolicyDecision | null;
}

export type PolicyDecision =
  | { behavior: 'allow' }
  | { behavior: 'deny'; message: string; reason: 'not-allowed' | 'rule' | 'guard' }
  | { behavior: 'ask' };

export function decideToolCall(call: PolicyCall, ctx: PolicyContext): PolicyDecision {
  if (ctx.allowedTools && !ctx.allowedTools.has(call.toolName)) {
    return { behavior: 'deny', reason: 'not-allowed', message: `Tool "${call.toolName}" is not allowed in this session` };
  }

  const refused = refusedToolCall(call, ctx);
  if (refused) return refused;
  if (ruleVerdict(call, ctx)?.behavior === 'allow') return { behavior: 'allow' };

  // The files the user attached are saved outside the checkout, and the
  // message gives the agent their paths: reading them needs no prompt.
  if (readsAttachedFiles(call.view, ctx.cwd, ctx.attachmentsDir)) return { behavior: 'allow' };

  if (ctx.groveServers && isAutoAllowedGroveTool(call.toolName, ctx.groveServers)) return { behavior: 'allow' };

  if (hidesFromDenyRules(call, ctx)) return { behavior: 'ask' };

  const guarded = ctx.guard?.();
  if (guarded) return guarded;

  if (ctx.alwaysAllowedTools.has(call.toolName)) return { behavior: 'allow' };

  if (ctx.approveEditsInWorktree && call.category === 'edit' && editsInsideWorktree(call.view, ctx.cwd, ctx.linkedWorktrees ?? [])) {
    return { behavior: 'allow' };
  }
  return { behavior: 'ask' };
}

/** What no mode or approval lets through: edits in a linked project's own
 *  folder, and what the user's deny rules name. Claude Code also asks this
 *  about the calls it would run without asking (its PreToolUse hook). */
export function refusedToolCall(
  call: PolicyCall,
  ctx: Pick<PolicyContext, 'cwd' | 'protectedEditRoots' | 'toolAllowRules' | 'toolDenyRules'>,
): Extract<PolicyDecision, { behavior: 'deny' }> | null {
  // A linked project's own folder: the thread works there through its worktree.
  const protectedRoot = call.category === 'edit' ? editedProtectedRoot(call.view, ctx.cwd, ctx.protectedEditRoots) : null;
  if (protectedRoot) {
    return {
      behavior: 'deny',
      reason: 'guard',
      message: `${protectedRoot} is a linked project's own folder, which this thread doesn't edit. Make the change in that project's worktree for this thread instead.`,
    };
  }
  const rule = ruleVerdict(call, ctx);
  return rule?.behavior === 'deny' ? { behavior: 'deny', reason: 'rule', message: `Denied by settings rule: ${rule.pattern}` } : null;
}

/** Whether a deny rule for shell commands could apply to a part of this one
 *  that can't be told apart, such as inside `$(...)`: the user is asked,
 *  each time, whatever else would let it through. */
export function hidesFromDenyRules(call: PolicyCall, ctx: Pick<PolicyContext, 'toolDenyRules'>): boolean {
  return call.category === 'bash' && shellsOf(call).some((shell) => denyMightHide(ctx.toolDenyRules, call.toolName, call.specifier, shell));
}

const shellsOf = (call: PolicyCall): readonly ShellSyntax[] => (call.shells?.length ? call.shells : ['bash']);

/** The Grove servers an agent is given for a session: memory and
 *  follow-ups when the session has their operations, Preview when the user
 *  left the agent's browser tools on. */
export function groveServersOf(config: Pick<AdapterConfig, 'memoryOperations' | 'previewOperations' | 'followUpOperations'>): ReadonlySet<GroveServerName> {
  const servers = new Set<GroveServerName>();
  if (config.memoryOperations) servers.add('grove-memory');
  if (config.previewOperations) servers.add('grove-preview');
  if (config.followUpOperations) servers.add('grove-followups');
  return servers;
}

type RuleVerdict = { behavior: 'deny'; pattern: string } | { behavior: 'allow' } | null;

/** The user's rules. Chained shell commands are split first (checkToolRules),
 *  so an allow has to match every command in the chain, and every file of a
 *  call that names several. */
function ruleVerdict(call: PolicyCall, ctx: Pick<PolicyContext, 'cwd' | 'toolAllowRules' | 'toolDenyRules'>): RuleVerdict {
  const { toolAllowRules, toolDenyRules } = ctx;
  const check = (specifier: string, shell?: ShellSyntax) =>
    checkToolRules(toolAllowRules, toolDenyRules, call.toolName, specifier, call.category, shell);
  let verdicts: RuleVerdict[];
  if (call.category === 'bash') {
    verdicts = shellsOf(call).map((shell) => check(call.specifier, shell));
  } else {
    const paths = call.category === 'edit' || call.category === 'read' ? pathsOf(call.view) : [];
    if (paths.length === 0) return check(call.specifier);
    verdicts = paths.map((p) => {
      const spelled = pathSpellings(ctx.cwd, path.resolve(ctx.cwd, p)).map((s) => check(s));
      // A link in the worktree: what it leads to is denied, but not allowed,
      // by a rule that names it.
      const linked = linkTarget(ctx.cwd, p);
      const target = linked ? pathSpellings(realTarget(ctx.cwd), linked).map((s) => check(s)) : [];
      return [...spelled, ...target].find((v) => v?.behavior === 'deny') ?? spelled.find((v) => v?.behavior === 'allow') ?? null;
    });
  }
  const denied = verdicts.find((v) => v?.behavior === 'deny');
  if (denied) return denied;
  return verdicts.every((v) => v?.behavior === 'allow') ? { behavior: 'allow' } : null;
}

/** The ways a rule may write a file's path: from the worktree (`src/a.ts`)
 *  or in full, with this system's slashes or `/`. Agents send either. */
function pathSpellings(cwd: string, file: string): string[] {
  const spellings = [path.relative(cwd, file) || '.', file];
  return [...new Set(spellings.flatMap((s) => [s, s.split(path.sep).join('/')]))];
}

/** Where a path in the worktree really leads, when links take it elsewhere.
 *  Only in the worktree: looking up any other path could reach out to
 *  another computer. */
function linkTarget(cwd: string, p: string): string | null {
  const file = path.resolve(cwd, p);
  if (!isPathInside(cwd, file)) return null;
  const target = realTarget(file);
  return path.relative(realTarget(cwd), target) === path.relative(cwd, file) ? null : target;
}

/** The paths a view names. */
function pathsOf(view: ToolView): string[] {
  return [view.path, ...(view.morePaths ?? [])].filter((p): p is string => typeof p === 'string' && p !== '');
}

/** Whether a call only reads, and only inside the attachments folder. Only
 *  reads: the folder isn't a working directory, so the saved copies can't be
 *  edited without asking. */
export function readsAttachedFiles(view: ToolView, cwd: string, attachmentsDir: string | null | undefined): boolean {
  if (!attachmentsDir || (view.kind !== 'read' && view.kind !== 'search')) return false;
  const paths = pathsOf(view);
  return paths.length > 0 && paths.every((p) => isPathInside(attachmentsDir, path.resolve(cwd, p)));
}

/** A path in the worktree as Windows opens it: other case, a trailing dot or
 *  space and a stream (`.git::$INDEX_ALLOCATION`) name the same file. */
const plainPath = (rel: string) =>
  rel.split(/[\\/]/).map((name) => name.split(':')[0].replace(/[. ]+$/, '').toLowerCase()).join('/');

/** git's folder (or a worktree's file), also by its short name on Windows. */
const GIT_FOLDER = /(?:^|\/)(?:\.git|git~\d+)(?:\/|$)/;

/** Files the agents read settings from that can name programs to run (MCP
 *  servers, hooks, plugins): Claude Code's, Gemini CLI's, OpenCode's, and
 *  the ones Copilot CLI has besides Claude Code's. */
const AGENT_SETTINGS = new RegExp('(?:^|/)(?:'
  + '\\.(?:claude|gemini|opencode|vscode)(?:/|$)'
  + '|\\.mcp\\.json$|opencode\\.jsonc?$'
  + '|\\.github/(?:copilot|hooks|extensions|agents)(?:/|$)|\\.github/(?:mcp|lsp)\\.json$'
  + ')');

/** Where a write to `file` lands, links followed. The file may not exist
 *  yet, nor what a link points at. */
function realTarget(file: string, links = 0): string {
  try {
    return fs.realpathSync.native(file);
  } catch { /* not there: go by its folder, or by where its link points */ }
  const parent = path.dirname(file);
  if (parent === file || links > 40) return file;
  const here = path.join(realTarget(parent, links), path.basename(file));
  try {
    return realTarget(path.resolve(path.dirname(here), fs.readlinkSync(here)), links + 1);
  } catch {
    return here;
  }
}

/** Whether a path in `root` is git's own: `.git` itself or anything under
 *  one, by name or through a link. Its config and hooks hold commands that
 *  git runs, Grove's own `git status` included. */
export function isGitInternal(root: string, file: string): boolean {
  return [path.relative(root, file), path.relative(realTarget(root), realTarget(file))]
    .some((rel) => GIT_FOLDER.test(plainPath(rel)));
}

/** Whether every path an edit names is inside the worktree, or one of the
 *  thread's linked worktrees, links followed, and none is git's own or an
 *  agent's settings (none named, or not all of them: no). Claude Code asks about those itself;
 *  for other agents Grove has to. */
export function editsInsideWorktree(view: ToolView, cwd: string, linkedWorktrees: readonly string[] = []): boolean {
  const paths = pathsOf(view);
  return view.kind === 'edit' && paths.length > 0 && paths.every((p) => {
    const resolved = path.resolve(cwd, p);
    const root = [cwd, ...linkedWorktrees].find((w) => isPathInside(w, resolved));
    if (root === undefined || isGitInternal(root, resolved)) return false;
    const [realRoot, target] = [realTarget(root), realTarget(resolved)];
    return isPathInside(realRoot, target)
      && ![path.relative(root, resolved), path.relative(realRoot, target)].some((rel) => AGENT_SETTINGS.test(plainPath(rel)));
  });
}

/** The protected folder an edit names a path in, if any. */
function editedProtectedRoot(view: ToolView, cwd: string, roots: readonly string[] | null | undefined): string | null {
  if (!roots?.length) return null;
  for (const p of pathsOf(view)) {
    const linked = linkTarget(cwd, p);
    const root = roots.find((r) => isPathInside(r, path.resolve(cwd, p)) || (linked !== null && isPathInside(realTarget(r), linked)));
    if (root) return root;
  }
  return null;
}
