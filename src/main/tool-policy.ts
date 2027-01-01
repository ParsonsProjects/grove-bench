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
 * rule can't be checked against (asked about; before the allow rules when the
 * agent doesn't say what the command or address is), then the agent's own checks
 * (`guard`, Claude's sandbox), "always allow", and edits inside the worktree
 * (but not its git files or the agents' settings) in Edit and Read-safe modes.
 */
import fs from 'node:fs';
import path from 'node:path';
import type { ToolCategory, ToolRule } from '../shared/types.js';
import type { ToolView } from '../shared/tool-view.js';
import { checkToolRules, coversEveryCall, denyMightHide, isPathInside, ruleNamesTool, type ShellSyntax } from './agent-utils.js';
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
   *  `linkedWorktrees` or `workingFolders` (editsInsideWorktree): Edit and
   *  Read-safe modes. */
  approveEditsInWorktree?: boolean;
  /** The thread's linked projects' worktrees (AdapterConfig.linkedWorktrees).
   *  Deny rules hold in them as in `cwd`. */
  linkedWorktrees?: readonly string[] | null;
  /** The other folders the agent may work in, for Claude Code. */
  workingFolders?: readonly string[] | null;
  /** The agent has checked the edit is inside the folders it may work in,
   *  links followed: Claude Code, which has some Grove doesn't know of (a
   *  subagent's worktree, folders from the user's Claude settings). */
  agentCheckedFolders?: boolean;
  /** The agent wants this edit asked about whatever Grove's allow rules say:
   *  Plan mode, an ask rule or a hook. */
  editMustAsk?: boolean;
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
  if (unseenByDenyRules(call, ctx)) return { behavior: 'ask' };
  const mustAsk = call.category === 'edit' && ctx.editMustAsk;
  if (!mustAsk && ruleVerdict(call, ctx)?.behavior === 'allow') return { behavior: 'allow' };

  // The files the user attached are saved outside the checkout, and the
  // message gives the agent their paths: reading them needs no prompt.
  if (readsAttachedFiles(call.view, ctx.cwd, ctx.attachmentsDir)) return { behavior: 'allow' };

  if (ctx.groveServers && isAutoAllowedGroveTool(call.toolName, ctx.groveServers)) return { behavior: 'allow' };

  if (hidesFromDenyRules(call, ctx)) return { behavior: 'ask' };

  const guarded = ctx.guard?.();
  if (guarded) return guarded;

  if (ctx.alwaysAllowedTools.has(call.toolName)) return { behavior: 'allow' };

  if (ctx.approveEditsInWorktree && call.category === 'edit' && editsInsideWorktree(call.view, ctx.cwd, [...(ctx.linkedWorktrees ?? []), ...(ctx.workingFolders ?? [])], ctx.agentCheckedFolders)) {
    return { behavior: 'allow' };
  }
  return { behavior: 'ask' };
}

/** What no mode or approval lets through: edits in a linked project's own
 *  folder, and what the user's deny rules name. Claude Code also asks this
 *  about the calls it would run without asking (its PreToolUse hook). */
export function refusedToolCall(
  call: PolicyCall,
  ctx: Pick<PolicyContext, 'cwd' | 'linkedWorktrees' | 'protectedEditRoots' | 'toolAllowRules' | 'toolDenyRules'>,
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

/** Whether the agent didn't say what a command or a fetch is for, only that it
 *  is one, while a deny rule names some: nothing says it isn't one of those. */
function unseenByDenyRules({ toolName, category, specifier }: PolicyCall, ctx: Pick<PolicyContext, 'toolDenyRules'>): boolean {
  return (category === 'bash' || category === 'web_fetch') && !specifier && ctx.toolDenyRules.some((rule) => ruleNamesTool(rule, toolName, category));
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
 *  left the agent's browser tools on, the thread's earlier messages when
 *  they switched it to this agent with its transcript, and linking other
 *  projects when it can. */
export function groveServersOf(config: Pick<AdapterConfig, 'memoryOperations' | 'previewOperations' | 'followUpOperations' | 'threadOperations' | 'projectOperations'>): ReadonlySet<GroveServerName> {
  const servers = new Set<GroveServerName>();
  if (config.memoryOperations) servers.add('grove-memory');
  if (config.previewOperations) servers.add('grove-preview');
  if (config.followUpOperations) servers.add('grove-followups');
  if (config.threadOperations) servers.add('grove-thread');
  if (config.projectOperations) servers.add('grove-projects');
  return servers;
}

type RuleVerdict = { behavior: 'deny'; pattern: string } | { behavior: 'allow' } | null;

/** The user's rules. Chained shell commands are split first (checkToolRules),
 *  so an allow has to match every command in the chain, and every file of a
 *  call that names several. A command in another folder may do something else
 *  there: an allow rule that names it says nothing, one for every command does. */
function ruleVerdict(call: PolicyCall, ctx: Pick<PolicyContext, 'cwd' | 'linkedWorktrees' | 'toolAllowRules' | 'toolDenyRules'>): RuleVerdict {
  const { toolDenyRules } = ctx;
  const toolAllowRules = call.view.otherFolder === undefined ? ctx.toolAllowRules : ctx.toolAllowRules.filter(coversEveryCall);
  const check = (specifier: string, shell?: ShellSyntax) =>
    checkToolRules(toolAllowRules, toolDenyRules, call.toolName, specifier, call.category, shell);
  let verdicts: RuleVerdict[];
  if (call.category === 'bash') {
    verdicts = shellsOf(call).map((shell) => check(call.specifier, shell));
  } else {
    const paths = call.category === 'edit' || call.category === 'read' ? pathsOf(call.view) : [];
    if (paths.length === 0) return check(call.specifier);
    verdicts = paths.map((p) => {
      const file = path.resolve(ctx.cwd, p);
      const spelled = pathSpellings(ctx.cwd, file).map((s) => check(s));
      const denied = [
        ...spelled,
        ...(toolDenyRules.length > 0 ? [file, ...otherNames(file, ctx)].flatMap((name) => deniedSpellings(name, ctx)).map((s) => check(s)) : []),
      ].find((v) => v?.behavior === 'deny');
      if (denied) return denied;
      if (!spelled.some((v) => v?.behavior === 'allow')) return null;
      // An edit also needs a rule for where its links lead.
      const allows = (s: string) => check(s)?.behavior === 'allow';
      return call.category !== 'edit' || realNames(file, ctx).some(allows) ? { behavior: 'allow' } : null;
    });
  }
  const denied = verdicts.find((v) => v?.behavior === 'deny');
  if (denied) return denied;
  return verdicts.every((v) => v?.behavior === 'allow') ? { behavior: 'allow' } : null;
}

/** The names an allow rule may give the file a path really leads to, links
 *  followed: its own, and those it has under the worktree or a folder a rule
 *  names, when that folder is itself reached through a link. */
function realNames(file: string, { cwd, toolAllowRules }: Pick<PolicyContext, 'cwd' | 'toolAllowRules'>): string[] {
  const target = realTarget(file);
  // `edit(D:/notes/*.md)`: D:/notes
  const named = toolAllowRules.map((rule) => /\(([^*?]*)[\\/]/.exec(rule.pattern)?.[1] ?? '').filter((dir) => path.isAbsolute(dir));
  const under = [cwd, ...named]
    .map((dir) => [dir, realTarget(dir)])
    .filter(([, real]) => isPathInside(real, target))
    .map(([dir, real]) => path.join(dir, path.relative(real, target)));
  return [target, ...under].flatMap((name) => pathSpellings(cwd, name));
}

/** The ways a rule may write a file's path: from the worktree (`src/a.ts`)
 *  or in full, with this system's slashes or `/`. Agents send either. */
function pathSpellings(cwd: string, file: string): string[] {
  const spellings = [path.relative(cwd, file) || '.', file];
  return [...new Set(spellings.flatMap((s) => [s, s.split(path.sep).join('/')]))];
}

/** What else a deny rule may call a file: where a link in the worktree leads,
 *  and in an agent's own worktree or a linked project's its name from there. */
function deniedSpellings(file: string, ctx: Pick<PolicyContext, 'cwd' | 'linkedWorktrees'>): string[] {
  const target = linkTarget(ctx.cwd, file);
  const copy = AGENT_WORKTREE.exec(file.split(path.sep).join('/'));
  return [
    ...pathSpellings(ctx.cwd, file),
    ...(target ? pathSpellings(realTarget(ctx.cwd), target) : []),
    ...(copy ? pathSpellings(file.slice(0, copy[0].length), file) : []),
    ...linkedSpellings(file, ctx),
  ];
}

/** The names in the thread's own folders of a file named by another path to
 *  one of them. None for a path on another computer: only looking there
 *  signs in to it. */
function otherNames(file: string, { cwd, linkedWorktrees }: Pick<PolicyContext, 'cwd' | 'linkedWorktrees'>): string[] {
  const roots = [cwd, ...(linkedWorktrees ?? [])];
  if (ON_ANOTHER_COMPUTER.test(file) || roots.some((root) => isPathInside(root, file))) return [];
  const target = realTarget(file);
  return roots.flatMap((root) => {
    const real = realTarget(root);
    return isPathInside(real, target) ? [path.join(root, path.relative(real, target))] : [];
  });
}

/** `\\server\share`, but not a drive written in full (`\\?\C:\`). */
const ON_ANOTHER_COMPUTER = /^[\\/]{2}(?![?.][\\/][a-z]:)/i;

/** The names a file has in the linked projects' worktrees, so a rule for
 *  `src/**` means each one's own: of the file, and of where a link in one of
 *  the thread's worktrees leads. */
function linkedSpellings(file: string, { cwd, linkedWorktrees }: Pick<PolicyContext, 'cwd' | 'linkedWorktrees'>): string[] {
  if (!linkedWorktrees?.length) return [];
  const targets = [cwd, ...linkedWorktrees].flatMap((root) => linkTarget(root, file) ?? []);
  return [...linkedWorktrees, cwd].flatMap((root) => {
    const real = realTarget(root);
    return [
      ...(isPathInside(root, file) ? pathSpellings(root, file) : []),
      ...targets.filter((target) => isPathInside(real, target)).flatMap((target) => pathSpellings(real, target)),
    ];
  }).concat(targets.flatMap((target) => pathSpellings(target, target)));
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

/** The files an edit names, in full, when it should be looked at for another
 *  project's folder (AdapterConfig.beforeProjectEdit): where a link in the
 *  thread's folders leads, not the link. None for other calls, nor for an
 *  edit in a folder one of the user's allow rules names: they have said yes
 *  to that. A rule that names only files (`edit(*.md)`) says nothing of where. */
export function filesToEdit(call: PolicyCall, ctx: Pick<PolicyContext, 'cwd' | 'toolAllowRules' | 'toolDenyRules' | 'linkedWorktrees'>): string[] {
  if (call.category !== 'edit') return [];
  const own = [ctx.cwd, ...(ctx.linkedWorktrees ?? [])];
  const files = pathsOf(call.view).flatMap((p) => {
    const file = path.resolve(ctx.cwd, p);
    const dir = own.find((d) => isPathInside(d, file));
    if (!dir) return [file];
    const target = linkTarget(dir, file);
    return target && !own.some((d) => isPathInside(realTarget(d), target)) ? [target] : [];
  });
  if (files.length === 0) return [];
  const named = ruleVerdict({ ...call, view: { ...call.view, path: files[0], morePaths: files.slice(1) } }, { ...ctx, toolAllowRules: ctx.toolAllowRules.filter((rule) => namesOutsideFolder(rule.pattern)) });
  return named?.behavior === 'allow' ? [] : files;
}

/** Whether a rule says which folder outside the worktree it is for:
 *  `edit(D:/notes/*.md)`, `edit(../api/**)`. */
function namesOutsideFolder(pattern: string): boolean {
  const dir = /\(([^*?]*)[\\/]/.exec(pattern)?.[1] ?? '';
  return path.isAbsolute(dir) || /^\.\.(?:[\\/]|$)/.test(dir);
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
 *  servers, hooks, plugins): Claude Code's, Gemini CLI's, OpenCode's, Kiro's,
 *  Antigravity's (`.agents`, whose skills every agent shares and may edit),
 *  and the ones Copilot CLI has besides Claude Code's. */
const AGENT_SETTINGS = new RegExp('(?:^|/)(?:'
  + '\\.(?:claude|gemini|opencode|kiro|vscode)(?:/|$)'
  + '|\\.agents(?:$|/(?!skills(?:/|$)))'
  + '|\\.mcp\\.json$|opencode\\.jsonc?$'
  + '|\\.github/(?:copilot|hooks|extensions|agents)(?:/|$)|\\.github/(?:mcp|lsp)\\.json$'
  + ')');

/** A worktree Claude Code made for a subagent or for itself (EnterWorktree),
 *  in its project's folder: `.claude/` by name, but a checkout like any. */
const AGENT_WORKTREE = /^.*?\/\.claude\/worktrees\/[^/]+(?=\/)/;
const AGENT_WORKTREES = /(^|\/)\.claude\/worktrees\/[^/]+\//g;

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
 *  thread's linked worktrees, links followed (`agentChecked`: the agent has
 *  made sure of that, for all its folders), and none is git's own or an
 *  agent's settings (none named, or not all of them: no). Claude Code asks
 *  about most of those itself; for other agents Grove has to. */
export function editsInsideWorktree(view: ToolView, cwd: string, linkedWorktrees: readonly string[] = [], agentChecked = false): boolean {
  const paths = pathsOf(view);
  return view.kind === 'edit' && paths.length > 0 && paths.every((p) => {
    const resolved = path.resolve(cwd, p);
    // Without a folder Grove knows, the whole path is looked at.
    const root = [cwd, ...linkedWorktrees].find((w) => isPathInside(w, resolved)) ?? (agentChecked ? path.parse(resolved).root : undefined);
    if (root === undefined || isGitInternal(root, resolved)) return false;
    const [realRoot, target] = [realTarget(root), realTarget(resolved)];
    return (agentChecked || isPathInside(realRoot, target))
      && ![path.relative(root, resolved), path.relative(realRoot, target)]
        .some((rel) => AGENT_SETTINGS.test(plainPath(rel).replace(AGENT_WORKTREES, '$1')));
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
