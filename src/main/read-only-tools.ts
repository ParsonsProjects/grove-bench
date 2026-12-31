/**
 * Read-only tool-call classifier for Read-safe permission mode.
 *
 * Read-safe mode auto-approves tool calls that only READ, and falls back to a
 * normal permission prompt for anything that mutates state or that this
 * classifier does not recognize. The classifier is deliberately conservative:
 * it is an allowlist, so an unknown command is never auto-approved, it just
 * prompts. A false negative costs one extra click.
 *
 * Hardening notes (each closes a verified bypass):
 * - Commands are read as the shell reads them (shellWords): quotes and
 *   backslashes are taken off before a word is checked, so `"-delete"` is the
 *   flag it is, and anything the shell would replace or run (`$HOME`, `<(cmd)`,
 *   `{a,b}`) prompts.
 * - No network-fetch tools are auto-approved (WebFetch/WebSearch prompt):
 *   read-anything + fetch-any-URL is an exfiltration channel. npm's commands
 *   prompt for the same reason, `npm ls` too: a project's .npmrc names the
 *   registry, which npm calls to look for its own updates.
 * - Reads are scoped to the worktree: absolute paths, `~`, and `..` traversal
 *   outside it prompt — both in tool inputs (Read/Grep/Glob) and in Bash
 *   command arguments. Links inside the worktree are not followed.
 * - Commands that can execute or write through flags are excluded (`env`,
 *   `awk`, `sort -o`, `less -o`) or flag-gated (`find -exec`, `rg --pre`,
 *   `uniq in out`, `printf -v`).
 * - Commands that can print the environment, where keys are, prompt: jq's and
 *   gh's filters have `env`.
 * - git takes only a few options before its subcommand, and its flags that
 *   execute or write are rejected, shortened forms included. fetch/ls-remote
 *   only accept configured remote names, never ad-hoc URLs (another
 *   exfiltration channel) or a folder, whose own config git may act on.
 * - git runs commands named in the config of the repository it finds itself in,
 *   and a branch can hold a whole one in an ordinary folder. So `cd` and
 *   `git -C` only pass for a full path that isn't in another repository, and
 *   has no link in it.
 *
 * This remains a UX layer, not a security boundary — OS-level sandboxing is
 * the enforcement mechanism for untrusted workloads.
 */

import { lstatSync, type Stats } from 'node:fs';
import path from 'node:path';
import { isPathInside } from './agent-utils.js';
import type { ToolView } from '../shared/tool-view.js';

/** Tools that never mutate anything. Tools listed in TOOL_PATH_FIELDS are
 *  additionally path-scoped to the worktree. */
const READ_ONLY_TOOLS = new Set([
  'Read',
  'Grep',
  'Glob',
  'LS',
  'NotebookRead',
  'TodoRead',
]);

/** Input fields holding filesystem paths, checked against the worktree.
 *  Absent fields default to the tool's cwd, which is the worktree. */
const TOOL_PATH_FIELDS: Record<string, string[]> = {
  Read: ['file_path'],
  NotebookRead: ['notebook_path'],
  Grep: ['path'],
  Glob: ['path'],
  LS: ['path'],
};

/** Commands that only read, whatever their arguments (filesystem or stdout).
 *  Deliberately absent: env (env CMD executes CMD), printenv (keys), awk (system() executes),
 *  sort/tree/less (-o writes), sed (-i writes), xargs/curl/wget. */
const READ_ONLY_COMMANDS = new Set([
  'ls', 'dir', 'pwd', 'cat', 'type', 'head', 'tail', 'more',
  'wc', 'grep', 'egrep', 'fgrep', 'findstr', 'which', 'where',
  'whoami', 'echo', 'stat',
  'du', 'df', 'dirname', 'basename', 'realpath', 'readlink',
  'cut', 'diff', 'cmp', 'uname',
  'md5sum', 'sha1sum', 'sha256sum', 'true',
]);

/** Commands whose switches start with "/" (`findstr /s`), so a word such as
 *  "/s" is one rather than a path at the root of the disk. */
const SLASH_SWITCH_COMMANDS = new Set(['findstr', 'dir', 'where']);

/** Commands that are PowerShell's own there, where a path can start with any
 *  drive or provider (`env:KEY`, `FileSystem::C:\\secret`). */
const POWERSHELL_READERS = new Set(['ls', 'dir', 'cat', 'type', 'more', 'diff']);

/** What reads the environment in a jq filter, or more filter from a file. */
const JQ_ENV = /\benv\b|\bENV\b|\b(?:import|include)\b/;

/** `find` flags that execute programs or mutate the filesystem. Prefix-matched
 *  so -execdir, -fprintf, -fprint0 etc. are covered. */
const FIND_MUTATING_FLAG_PREFIXES = ['-exec', '-ok', '-delete', '-fprint', '-fls'];

/** `rg` flags that run a program: on each file (--pre, -z) or for its links. */
const RG_EXEC_FLAG = /^(?:--(?:pre|hostname-bin|search-zip)(?:=.*)?|-[^-]*z.*)$/;

/** git subcommands that are read-only unconditionally. fetch/ls-remote contact
 *  the remote read-only, and are further restricted to configured remote names
 *  (no ad-hoc URLs) below. */
const GIT_READ_SUBCOMMANDS = new Set([
  'status', 'log', 'diff', 'show', 'blame', 'grep', 'describe', 'shortlog',
  'rev-parse', 'rev-list', 'ls-files', 'ls-tree', 'cat-file',
  'name-rev', 'cherry', 'count-objects', 'merge-base', 'whatchanged',
  'help', 'var', 'check-ignore', 'diff-tree', 'diff-index',
]);

/** The options allowed before git's subcommand, besides `-C <path>`. The rest
 *  can inject config or point git at another repository (-c, --config-env,
 *  --exec-path, --git-dir, --work-tree), which turns a read into code
 *  execution (core.fsmonitor, core.pager, diff.*.command, …). */
const GIT_SAFE_GLOBAL_FLAGS = new Set(['--no-pager', '-P', '--no-optional-locks', '--literal-pathspecs']);

/** git flags that execute programs or write files despite a read subcommand:
 *  --upload-pack=CMD and --exec=CMD (fetch/ls-remote),
 *  -O/--open-files-in-pager=CMD (grep), --output=FILE (log/diff), --ext-diff
 *  (diff runs configured external tool). */
const GIT_DANGEROUS_FLAGS = ['--upload-pack', '--exec', '--output', '--open-files-in-pager', '--ext-diff'];

/** Flags `git fetch` may have. Others move branches, cut the history short or
 *  change the config. */
const GIT_FETCH_FLAG = /^(?:--(?:all|tags|no-tags|dry-run|quiet|verbose|prune|progress|no-progress)|-[tqvp]+)$/;

/** Flags `git branch` and `git tag` may have: the ones that list. Any other
 *  creates, moves or deletes, or isn't known here. */
const GIT_LIST_FLAG = /^(?:--(?:list|contains|no-contains|merged|no-merged|points-at|sort|format|column|no-column|color|no-color|abbrev|no-abbrev|ignore-case)(?:=.*)?|-i)$/;
const GIT_BRANCH_FLAG = /^(?:--(?:all|remotes|verbose|show-current)|-[arvli]+)$/;
const GIT_TAG_FLAG = /^(?:-l|-n\d*)$/;

/** Options of `git config` that say which file to read or how to print. */
const GIT_CONFIG_SCOPE_FLAGS = new Set(['--global', '--local', '--system', '--worktree', '--show-origin', '--show-scope', '--name-only', '-z']);
const GIT_CONFIG_READS = new Set(['--get', '--get-all', '--get-regexp', '--list', '-l', 'get', 'list']);

/** gh subcommand pairs that only read from GitHub. */
const GH_READ_PAIRS = new Set([
  'pr view', 'pr list', 'pr diff', 'pr status', 'pr checks',
  'issue view', 'issue list', 'issue status',
  'repo view', 'run list', 'run view', 'release list', 'release view',
  'search repos', 'search issues', 'search prs', 'search code',
  'status', 'auth status',
]);

/** A word of a command, as the shell passes it on. */
interface ShellWord {
  text: string;
  /** With its unquoted backslashes kept, as cmd and PowerShell read them
   *  (`src\\a.ts`); bash drops them. Null when it has none. */
  windowsText: string | null;
  /** Holds an unquoted `*`, `?` or `[`, so the shell may put file names in its
   *  place, and a file can be named like a flag. */
  glob: boolean;
}

/**
 * A simple command's words, without their quotes. Null when it holds anything
 * the shell acts on beyond quotes and file name patterns (a variable, `<`,
 * brackets, a comment), or when shells differ on where a word ends.
 */
function shellWords(command: string): ShellWord[] | null {
  const words: ShellWord[] = [];
  let word: { text: string; windowsText: string; escaped: boolean; glob: boolean } | null = null;
  const add = (text: string, windowsText = text) => {
    word ??= { text: '', windowsText: '', escaped: false, glob: false };
    word.text += text;
    word.windowsText += windowsText;
    return word;
  };
  const end = () => {
    if (word) words.push({ text: word.text, windowsText: word.escaped ? word.windowsText : null, glob: word.glob });
    word = null;
  };
  for (let i = 0; i < command.length; i++) {
    const c = command[i];
    if (c === "'" || c === '"') {
      const close = command.indexOf(c, i + 1);
      if (close < 0) return null;
      const quoted = command.slice(i + 1, close);
      // Double quotes still expand variables, and a backslash there can keep
      // the quote open in one shell and not in another.
      if (c === '"' && /[$`]|\\$/.test(quoted)) return null;
      add(quoted);
      i = close;
    } else if (c === ' ' || c === '\t') {
      end();
    } else if (/\s/.test(c)) {
      // A no-break space, a carriage return: part of the word in bash.
      return null;
    } else if (c === '\\') {
      const next = command[i + 1];
      if (next === undefined || /[\s'"]/.test(next)) return null;
      add('', c).escaped = true;
    } else if (/[$`<>(){}]/.test(c) || (c === '#' && !word)) {
      return null;
    } else {
      const w = add(c);
      if (/[*?[]/.test(c)) w.glob = true;
    }
  }
  end();
  return words;
}

function isFlag(token: string): boolean {
  return token.startsWith('-');
}

/** Whether a word is one of these long flags, given a value or not, or a
 *  shortened form of one (git takes `--outp=x` for `--output=x`). Longer
 *  flags that start the same are refused too. */
function isOneOfFlags(token: string, flags: readonly string[]): boolean {
  const name = token.split('=', 1)[0];
  return name.length > 2 && name.startsWith('--') && flags.some((f) => f.startsWith(name) || name.startsWith(f));
}

/** The name of a remote, not a URL, `user@host:path` or a folder. */
function isRemoteName(token: string): boolean {
  return /^[\w][\w.-]*$/.test(token);
}

/** Whether `p` is inside the worktree at `cwd`, or one of `extraRoots`
 *  (the thread's linked projects' worktrees). */
function insideScope(cwd: string, extraRoots: readonly string[], p: string): boolean {
  return isPathInside(cwd, p) || extraRoots.some((root) => isPathInside(root, p));
}

/** What has this name, a link itself rather than what it leads to. */
function entryAt(p: string): Stats | 'unknown' | undefined {
  try {
    return lstatSync(p, { throwIfNoEntry: false });
  } catch {
    return 'unknown';
  }
}

function isLink(p: string): boolean {
  const entry = entryAt(p);
  return entry === 'unknown' || !!entry?.isSymbolicLink();
}

/** Whether `dir` is a full path inside the worktree (or a linked one) where
 *  git would use that worktree's repository, not one below it. A relative
 *  path won't do: the shell may be in another folder by now. Nor one through
 *  a link, which git sees as the folder it leads to. */
function inWorktreeRepository(dir: string, cwd: string | undefined, extraRoots: readonly string[]): boolean {
  if (!cwd || !path.isAbsolute(dir)) return false;
  const target = path.resolve(dir);
  const root = [cwd, ...extraRoots].find((r) => isPathInside(r, target));
  if (!root) return false;
  for (let d = target; path.relative(root, d) !== ''; d = path.dirname(d)) {
    if (isLink(d) || entryAt(path.join(d, 'HEAD')) || entryAt(path.join(d, '.git'))) return false;
  }
  return true;
}

/** What a command's parts share. */
interface CommandContext {
  /** The shell is bash; otherwise any of the common Windows ones, or bash. */
  bash: boolean;
  /** Folders its git commands may run in, `cd`s so far included. */
  dirs: string[];
}

/** Whether git takes this for a remote it has configured. Without one of that
 *  name it looks for a folder or a bundle: `evil`, or `evil.git`. */
function isConfiguredRemote(name: string, dirs: readonly string[]): boolean {
  return isRemoteName(name) && !dirs.some((d) => entryAt(path.join(d, name)) || entryAt(path.join(d, `${name}.git`)));
}

/**
 * True when a word of a command references a filesystem location outside the
 * worktree. Checks the word itself and any value joined to a flag
 * (--flag=/path, -f/path, /G:C:\\path). `~` and `..` traversal always reject;
 * absolute paths must resolve inside `cwd` (reject all when cwd is unknown).
 */
function referencesPathOutsideCwd(raw: string, cwd: string | undefined, extraRoots: readonly string[], syntax: { slashSwitches: boolean; anyDrive: boolean }): boolean {
  const candidates = [raw];
  const eq = raw.indexOf('=');
  if (eq > 0) candidates.push(raw.slice(eq + 1));
  if (/^-[^-]/.test(raw)) candidates.push(raw.slice(2));
  if (/^[-/]/.test(raw) && raw.includes(':')) candidates.push(raw.slice(raw.indexOf(':') + 1));

  for (const c of candidates) {
    if (c.startsWith('~')) return true;
    if (c === '..' || /^\.\.[\\/]/.test(c) || /[\\/]\.\.([\\/]|$)/.test(c)) return true;
    // "C:secret" is a path too, from that drive's current folder.
    const isDrivePath = /^[A-Za-z]:/.test(c);
    if (syntax.anyDrive && /^[^\\/:]{2,}:/.test(c)) return true;
    const isSwitch = syntax.slashSwitches && /^\/[A-Za-z](?::[^/]*)?$/.test(c);
    if (isDrivePath || c.startsWith('\\') || (c.startsWith('/') && !isSwitch)) {
      if (!cwd) return true;
      if (!insideScope(cwd, extraRoots, path.resolve(c))) return true;
    }
  }
  return false;
}

/** Classify a single simple command (no shell operators). */
function isReadOnlySimpleCommand(segment: string, cwd: string | undefined, extraRoots: readonly string[], ctx: CommandContext): boolean {
  const words = shellWords(segment);
  if (!words) return false;
  if (words.length === 0) return true; // empty segment (e.g. trailing ;)
  if (!isReadOnlyWords(words.map((w) => w.text), words, cwd, extraRoots, ctx)) return false;
  // Backslashes: safe only if it is however the shell reads them.
  return words.every((w) => w.windowsText === null)
    || isReadOnlyWords(words.map((w) => w.windowsText ?? w.text), words, cwd, extraRoots, ctx);
}

function isReadOnlyWords(tokens: string[], words: readonly ShellWord[], cwd: string | undefined, extraRoots: readonly string[], ctx: CommandContext): boolean {
  const cmd = tokens[0].toLowerCase();
  const args = tokens.slice(1);

  // Worktree scoping applies to every recognized command's arguments. A
  // Windows path whose backslashes bash drops ("C:\\wt\\a" → "C:wta") is
  // checked as written.
  const outside = (t: string, i: number) => {
    const { windowsText } = words[i];
    if (windowsText !== null && t !== windowsText && /^[A-Za-z]:\\/.test(windowsText)) return false;
    return referencesPathOutsideCwd(t, cwd, extraRoots, {
      slashSwitches: !ctx.bash && SLASH_SWITCH_COMMANDS.has(cmd),
      anyDrive: !ctx.bash && POWERSHELL_READERS.has(cmd),
    });
  };
  if (tokens.some(outside)) return false;

  if (READ_ONLY_COMMANDS.has(cmd)) return true;

  // From here a flag can matter, so no pattern a file named like one could match.
  if (words.some((w) => w.glob && /^[-*?[]/.test(w.text))) return false;

  switch (cmd) {
    case 'cd':
      if (args.length !== 1 || !inWorktreeRepository(args[0], cwd, extraRoots)) return false;
      ctx.dirs.push(args[0]);
      return true;
    case 'printf':
      // -v sets a variable, such as PATH.
      return !isFlag(args[0] ?? '');
    case 'jq':
      // -f and -L take the filter, or parts of it, from a file.
      return !args.some((t) => JQ_ENV.test(t) || t.startsWith('--from-file') || /^-[^-]*[fL]/.test(t));
    case 'find':
      return !args.some((t) => FIND_MUTATING_FLAG_PREFIXES.some((p) => t.startsWith(p)));
    case 'rg':
      return !args.some((t) => RG_EXEC_FLAG.test(t));
    case 'uniq':
      // A second file is the output.
      return !words.some((w) => w.glob) && args.filter((t) => !isFlag(t)).length <= 1;
    case 'file':
      // -C writes a compiled magic file.
      return !args.some((t) => isOneOfFlags(t, ['--compile']) || /^-[^-]*C/.test(t));
    case 'date':
      return args.every((t) => /^(?:\+.*|-u|-R|-I\w*|--utc|--iso-8601(?:=\w+)?)$/.test(t));
    case 'hostname':
      return args.length === 0;
    case 'git':
      return isReadOnlyGit(args, cwd, extraRoots, ctx);
    case 'gh':
      return isReadOnlyGh(args);
    // Version probes for common runtimes are harmless.
    case 'node': case 'npm': case 'npx': case 'python': case 'python3': case 'deno': case 'bun': case 'tsc':
      return args.length === 1 && ['--version', '-v', '-V'].includes(args[0]);
    default:
      return false;
  }
}

function isReadOnlyGit(args: readonly string[], cwd: string | undefined, extraRoots: readonly string[], ctx: CommandContext): boolean {
  const dirs = [...ctx.dirs];
  let i = 0;
  while (i < args.length && isFlag(args[i])) {
    if (args[i] === '-C') {
      if (!inWorktreeRepository(args[i + 1] ?? '', cwd, extraRoots)) return false;
      dirs.push(args[i + 1]);
      i += 2;
    } else if (GIT_SAFE_GLOBAL_FLAGS.has(args[i])) {
      i += 1;
    } else {
      return false;
    }
  }
  const sub = args[i]?.toLowerCase();
  if (!sub) return false;
  const rest = args.slice(i + 1);

  if (rest.some((t) => isOneOfFlags(t, GIT_DANGEROUS_FLAGS) || t.startsWith('-O'))) return false;

  switch (sub) {
    case 'grep':
      // -O also runs a program at the end of a group of flags (-nOcmd).
      return !rest.some((t) => /^-[^-]*O/.test(t));
    case 'fetch':
      if (rest.some((t) => isFlag(t) && !GIT_FETCH_FLAG.test(t))) return false;
    // falls through
    case 'ls-remote': {
      // Only configured remote names — an ad-hoc URL is both an exfiltration
      // channel (data in the URL) and, for exotic schemes, an exec vector. A
      // refspec with a target ("main:main") moves a local branch.
      const [remote, ...refs] = rest.filter((t) => !isFlag(t));
      // Without a name it is the branch's remote, or else origin.
      return isConfiguredRemote(remote ?? 'origin', dirs) && !refs.some((r) => /[:+]/.test(r));
    }
    case 'reflog':
      // expire, delete, drop and write change it.
      return !rest[0] || isFlag(rest[0]) || ['show', 'list', 'exists'].includes(rest[0]);
    case 'branch':
    case 'tag': {
      // Bare positional args (create forms like `git branch foo`) are only
      // allowed with an explicit list flag.
      const ownFlag = sub === 'branch' ? GIT_BRANCH_FLAG : GIT_TAG_FLAG;
      if (rest.some((t) => isFlag(t) && !GIT_LIST_FLAG.test(t) && !ownFlag.test(t))) return false;
      const hasPositional = rest.some((t) => !isFlag(t));
      const hasListFlag = rest.some((t) => ['-l', '--list', '--contains', '--merged', '--no-merged', '--points-at'].includes(t));
      return !hasPositional || hasListFlag;
    }
    case 'remote':
      if (rest.length === 0 || (rest.length === 1 && ['-v', '--verbose'].includes(rest[0]))) return true;
      return (rest[0] === 'show' || rest[0] === 'get-url') && rest.slice(1).every((t) => isFlag(t) || isConfiguredRemote(t, dirs));
    case 'stash':
      return rest[0] === 'list' || rest[0] === 'show';
    case 'config':
      return GIT_CONFIG_READS.has(rest.find((t) => !GIT_CONFIG_SCOPE_FLAGS.has(t)) ?? '');
    case 'worktree':
      return rest[0] === 'list';
    default:
      return GIT_READ_SUBCOMMANDS.has(sub);
  }
}

function isReadOnlyGh(args: readonly string[]): boolean {
  if (!GH_READ_PAIRS.has(args.slice(0, 2).join(' ').toLowerCase()) && args[0]?.toLowerCase() !== 'status') return false;
  if (args.some((t) => /^(?:--jq|-[^-]*q)/.test(t)) && args.some((t) => JQ_ENV.test(t))) return false;
  return !args.some((t) =>
    // Opens the browser, or prints the sign-in token.
    /^(?:--(?:web|show-token)(?:=.*)?|-[^-]*[wt].*)$/.test(t)
    // Another host: a URL, or -R host/owner/repo.
    || (t.includes('://') && !t.startsWith('https://github.com/'))
    || /^(?:-R=?|--repo=)?[^/\s]+\/[^/\s]+\/[^/\s]+$/.test(t));
}

/**
 * True when a Bash command string is recognizably read-only and stays inside
 * the worktree at `cwd`.
 *
 * The command is split on shell operators (&&, ||, ;, |, &, newlines) and every
 * segment must independently pass the allowlist. Output redirection (`>`),
 * command substitution (`$(`, `<(`, backticks) and variables are rejected,
 * and operators split the command even inside quotes. That over-rejects (e.g. grepping
 * for a literal ">") but never under-rejects; rejected commands simply fall
 * back to the normal permission prompt. `bash` is false for a command that may
 * run in another shell.
 */
export function isReadOnlyBashCommand(command: string, cwd?: string, extraRoots: readonly string[] = [], bash = true): boolean {
  if (typeof command !== 'string' || command.trim() === '') return false;
  if (/[>`]|[$<]\(/.test(command)) return false;
  const segments = command.split(/&&|\|\||[;|&\n]/);
  const ctx: CommandContext = { bash, dirs: cwd ? [cwd, ...extraRoots] : [] };
  return segments.every((s) => isReadOnlySimpleCommand(s, cwd, extraRoots, ctx));
}

/** Characters that let a command run another in some shell even though bash
 *  would not: PowerShell runs `(cmd)`, `@(cmd)`, `{ }` blocks and `$var`
 *  method calls, cmd.exe expands `%var%` and escapes with `^`, and control
 *  characters such as a lone carriage return, which PowerShell reads as a
 *  line break the bash split doesn't make. PowerShell also reads curly quotes
 *  and long dashes as plain ones, and a comma as the start of another path. */
// eslint-disable-next-line no-control-regex
const NON_BASH_EXEC_CHARS = /[(){}@$%^,\x00-\x1f\x7f\u2010-\u201f]/;

/**
 * Read-safe classification of a call an adapter described with a ToolView
 * (an agent other than Claude Code). Stricter than the Claude rules: the
 * agent's own word that a call only reads is honoured only when every path it
 * names is inside the worktree (no path named means no way to check, so it
 * prompts), and commands run in a shell Grove doesn't know, so anything one
 * of the common Windows shells could execute is refused before the bash
 * allowlist runs. So is a command in another folder: a repository there can
 * have settings that make git's reads run something.
 */
function isReadOnlyView(view: ToolView, cwd: string | undefined, extraRoots: readonly string[]): boolean {
  if (view.kind === 'read' || view.kind === 'search') {
    const paths = [view.path, ...(view.morePaths ?? [])].filter((p): p is string => typeof p === 'string' && p !== '');
    if (paths.length === 0 || !cwd) return false;
    return paths.every((p) => insideScope(cwd, extraRoots, path.resolve(cwd, p)));
  }
  if (view.kind === 'shell') {
    const command = view.command;
    if (typeof command !== 'string' || view.otherFolder !== undefined || NON_BASH_EXEC_CHARS.test(command)) return false;
    return isReadOnlyBashCommand(command, cwd, extraRoots, false);
  }
  return false;
}

/**
 * True when a tool call is recognizably read-only, scoped to the worktree at
 * `cwd`, and safe to auto-approve in Read-safe mode. Anything unrecognized returns
 * false and prompts normally. `toolView` is the adapter's description of the
 * call; without one the call is read as a Claude Code tool.
 */
export function isReadOnlyToolCall(toolName: string, toolInput: unknown, cwd?: string, toolView?: ToolView, extraRoots: readonly string[] = []): boolean {
  if (toolView) return isReadOnlyView(toolView, cwd, extraRoots);
  if (READ_ONLY_TOOLS.has(toolName)) {
    const fields = TOOL_PATH_FIELDS[toolName];
    if (!fields) return true;
    const input = (toolInput ?? {}) as Record<string, unknown>;
    return fields.every((f) => {
      const value = input[f];
      if (value === undefined || value === null) return true; // defaults to cwd
      if (typeof value !== 'string') return false;
      if (!cwd) return false;
      return insideScope(cwd, extraRoots, path.resolve(cwd, value));
    });
  }
  if (toolName === 'Bash') {
    const command = (toolInput as { command?: unknown } | null)?.command;
    return typeof command === 'string' && isReadOnlyBashCommand(command, cwd, extraRoots);
  }
  return false;
}
