/**
 * What Grove decides about a tool call before the user is asked, the same way
 * for every agent. The Claude Code adapter runs it from the SDK's canUseTool,
 * the ACP adapter on each permission request (and to warn about calls the
 * agent made without asking). Anything left as 'ask' goes to the session's
 * permission handler (session-permissions.ts), where Read-safe mode can still
 * approve read-only calls.
 *
 * The order: the thread's allowed tools, the user's deny and allow rules,
 * reads of the files the user attached, Grove's own tools, then the agent's
 * own checks (`guard`, Claude's sandbox), "always allow", and edits inside the
 * worktree in Edit and Read-safe modes for agents whose edits Grove approves.
 */
import path from 'node:path';
import type { ToolCategory, ToolRule } from '../shared/types.js';
import type { ToolView } from '../shared/tool-view.js';
import { checkToolRules, isPathInside, type ShellSyntax } from './agent-utils.js';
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
   *  `linkedWorktrees`: Edit and Read-safe modes, for agents whose modes
   *  Grove applies itself (ACP). Claude Code applies its own. */
  approveEditsInWorktree?: boolean;
  /** The thread's linked projects' worktrees (AdapterConfig.linkedWorktrees). */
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
  if (rule?.behavior === 'deny') return { behavior: 'deny', reason: 'rule', message: `Denied by settings rule: ${rule.pattern}` };
  if (rule?.behavior === 'allow') return { behavior: 'allow' };

  // The files the user attached are saved outside the checkout, and the
  // message gives the agent their paths: reading them needs no prompt.
  if (readsAttachedFiles(call.view, ctx.cwd, ctx.attachmentsDir)) return { behavior: 'allow' };

  if (ctx.groveServers && isAutoAllowedGroveTool(call.toolName, ctx.groveServers)) return { behavior: 'allow' };

  const guarded = ctx.guard?.();
  if (guarded) return guarded;

  if (ctx.alwaysAllowedTools.has(call.toolName)) return { behavior: 'allow' };

  if (ctx.approveEditsInWorktree && call.category === 'edit' && editsInsideWorktree(call.view, ctx.cwd, ctx.linkedWorktrees ?? [])) {
    return { behavior: 'allow' };
  }
  return { behavior: 'ask' };
}

/** The Grove servers an agent is given for a session: memory and
 *  follow-ups when the session has their operations, Preview and threads
 *  when the user left those tools on. */
export function groveServersOf(config: Pick<AdapterConfig, 'memoryOperations' | 'previewOperations' | 'followUpOperations' | 'threadOperations'>): ReadonlySet<GroveServerName> {
  const servers = new Set<GroveServerName>();
  if (config.memoryOperations) servers.add('grove-memory');
  if (config.previewOperations) servers.add('grove-preview');
  if (config.followUpOperations) servers.add('grove-followups');
  if (config.threadOperations) servers.add('grove-threads');
  return servers;
}

/** The user's rules. Chained shell commands are split first (checkToolRules),
 *  so an allow has to match every command in the chain. */
function ruleVerdict(call: PolicyCall, ctx: PolicyContext): { behavior: 'deny'; pattern: string } | { behavior: 'allow' } | null {
  const { toolAllowRules, toolDenyRules } = ctx;
  const check = (shell?: ShellSyntax) =>
    checkToolRules(toolAllowRules, toolDenyRules, call.toolName, call.specifier, call.category, shell);
  if (call.category !== 'bash') return check();
  const verdicts = (call.shells?.length ? call.shells : (['bash'] as const)).map((shell) => check(shell));
  const denied = verdicts.find((v) => v?.behavior === 'deny');
  if (denied) return denied;
  return verdicts.every((v) => v?.behavior === 'allow') ? { behavior: 'allow' } : null;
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

/** Whether every path an edit names is inside the worktree, or one of the
 *  thread's linked worktrees (none named: no). */
export function editsInsideWorktree(view: ToolView, cwd: string, linkedWorktrees: readonly string[] = []): boolean {
  const paths = pathsOf(view);
  return paths.length > 0 && paths.every((p) => {
    const resolved = path.resolve(cwd, p);
    return isPathInside(cwd, resolved) || linkedWorktrees.some((w) => isPathInside(w, resolved));
  });
}

/** The protected folder an edit names a path in, if any. */
function editedProtectedRoot(view: ToolView, cwd: string, roots: readonly string[] | null | undefined): string | null {
  if (!roots?.length) return null;
  for (const p of pathsOf(view)) {
    const resolved = path.resolve(cwd, p);
    const root = roots.find((r) => isPathInside(r, resolved));
    if (root) return root;
  }
  return null;
}
