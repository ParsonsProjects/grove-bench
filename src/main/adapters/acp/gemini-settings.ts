/**
 * What Gemini CLI's own files say, where Grove has to know: which folders
 * the user trusts, what a project's files run once theirs is trusted, how it
 * is set to sign in, and which policies the user gave it. Read only: Grove never writes any of them.
 *
 * In a folder it doesn't trust, Gemini CLI leaves the project's settings and
 * GEMINI.md alone and starts no MCP server, Grove's own included. A thread's
 * worktree is new to it, and over ACP it doesn't ask.
 *
 * Checked against the source of Gemini CLI 0.74.1 (config/settings.ts,
 * utils/trust.js, policy/config.js, policy/toml-loader.js).
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { app } from 'electron';
import { isRecord } from '../../persisted-state.js';
import { writeFileAtomicSync } from '../../json-file.js';
import { logger } from '../../logger.js';
import { cleanEnv } from '../../agent-utils.js';
import { Findings, commandsIn, fingerprintOf, projectFolders, serverRuns, shown, stable, variables } from '../claude-project-runs.js';
import type { ProjectRun, ProjectRuns } from '../types.js';

type Env = Readonly<Record<string, string | undefined>>;

/** Its settings may have comments, which it leaves out before it reads them. */
export function parseJsonWithComments(text: string): unknown {
  return JSON.parse(text.replace(/^\uFEFF/, '').replace(/("(?:\\.|[^"\\])*")|\/\/[^\n]*|\/\*[\s\S]*?\*\//g, (_all, string: string | undefined) => string ?? ''));
}

/** An object from one of its files. Null without one, or when it can't be read. */
function readSettings(file: string): Record<string, unknown> | null {
  try {
    const value = parseJsonWithComments(fs.readFileSync(file, 'utf8'));
    return isRecord(value) ? value : null;
  } catch {
    return null;
  }
}

/** The folder its `.gemini` for the user is in. */
const geminiHome = (env: Env) => env.GEMINI_CLI_HOME || os.homedir();
const userSettings = (env: Env) => readSettings(path.join(geminiHome(env), '.gemini', 'settings.json'));

/** The settings for the whole computer: an administrator's, over the user's
 *  and under them. */
function systemSettings(env: Env): Array<Record<string, unknown> | null> {
  const file = env.GEMINI_CLI_SYSTEM_SETTINGS_PATH || 'C:\\ProgramData\\gemini-cli\\settings.json';
  return [readSettings(file), readSettings(env.GEMINI_CLI_SYSTEM_DEFAULTS_PATH || path.join(path.dirname(file), 'system-defaults.json'))];
}

// ─── Sign-in ───

/** The sign-in method it is set to. Null when none is, or it can't be read. */
export function geminiSignInMethod(env: Env): string | null {
  const security = userSettings(env)?.security;
  const auth = isRecord(security) ? security.auth : null;
  const method = isRecord(auth) ? auth.selectedType : null;
  return typeof method === 'string' && method ? method : null;
}

// ─── Trust ───

/** A folder as Gemini CLI compares it: links followed, in any case on Windows. */
export function comparable(folder: string): string {
  let real = path.resolve(folder);
  try {
    real = fs.realpathSync(real);
  } catch { /* not there: by its name */ }
  return process.platform === 'win32' ? real.toLowerCase() : real;
}

/** Whether the user trusts `folder` in Gemini CLI itself, by its variables,
 *  its folder trust setting or its trusted folders. Null: it would ask. */
export function geminiTrusts(env: Env, folder: string): boolean | null {
  if (env.GEMINI_RESTRICTED_MODE === 'true' || env.GEMINI_CLI_TRUST_WORKSPACE === 'false') return false;
  if (env.GEMINI_CLI_TRUST_WORKSPACE === 'true') return true;
  const [system, defaults] = systemSettings(env);
  for (const settings of [system, userSettings(env), defaults]) {
    const security = settings?.security;
    const enabled = isRecord(security) && isRecord(security.folderTrust) ? security.folderTrust.enabled : undefined;
    if (enabled === false) return true;
    if (enabled === true) break;
  }
  const rules = readSettings(env.GEMINI_CLI_TRUSTED_FOLDERS_PATH || path.join(geminiHome(env), '.gemini', 'trustedFolders.json')) ?? {};
  const here = comparable(folder);
  let longest = -1;
  let trusted: boolean | null = null;
  for (const [rule, level] of Object.entries(rules)) {
    if (level !== 'TRUST_FOLDER' && level !== 'TRUST_PARENT' && level !== 'DO_NOT_TRUST') continue;
    const root = comparable(level === 'TRUST_PARENT' ? path.dirname(rule) : rule);
    const rel = path.relative(root, here);
    if (rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel) || rule.length <= longest) continue;
    longest = rule.length;
    trusted = level !== 'DO_NOT_TRUST';
  }
  return trusted;
}

/** The project's main folder, for a worktree of it: where the user would
 *  have trusted it. The folder itself otherwise. */
function mainFolder(dir: string): string {
  let gitDir: string;
  try {
    gitDir = path.resolve(dir, /^gitdir:\s*(.+?)\s*$/m.exec(fs.readFileSync(path.join(dir, '.git'), 'utf8'))?.[1] ?? '.git');
  } catch {
    return dir;
  }
  // A worktree's is <main>/.git/worktrees/<name>.
  const repository = path.dirname(path.dirname(gitDir));
  return path.basename(path.dirname(gitDir)) === 'worktrees' && path.basename(repository) === '.git' ? path.dirname(repository) : dir;
}

/** Settings that only change how it looks. */
const HARMLESS = new Set(['$schema', 'ui', 'theme']);

/** A variable in a .env file, as the dotenv in Gemini CLI reads one (the same
 *  in 0.40.1 and 0.74.1): line breaks can be round the `=` and in quotes. */
const ENV_LINE = /^[^\S\n]*(?:export\s+)?([\w.-]+)(?:\s*=\s*?|:\s+?)(\s*'(?:\\'|[^'])*'|\s*"(?:\\"|[^"])*"|\s*`(?:\\`|[^`])*`|[^#\r\n]+)?\s*(?:#.*)?$/gm;

/** The variables in a .env file. Only the first line of a value: a quote left
 *  open takes in the lines after it, which may hold another's secret. */
function envVariables(text: string): Record<string, string> {
  const lines = text.replace(/\r\n?/g, '\n').matchAll(ENV_LINE);
  return Object.fromEntries([...lines].map(([, name, value = '']) => [name, value.trim().replace(/^(['"`])([\s\S]*)\1$/, '$2').trim().replace(/\n[\s\S]*/, '…')]));
}

/** The project files in `cwd` that count once the folder is trusted. Not its
 *  `.gemini/commands`, `agents`, `skills` and `extensions`, which run nothing
 *  by themselves (0.74.1): over ACP it takes no commands from files, it
 *  leaves out agents the user hasn't accepted in Gemini CLI itself, it asks
 *  before it uses a skill, and it loads only the user's own extensions. */
async function projectEntries(cwd: string): Promise<ProjectRun[]> {
  const entries: ProjectRun[] = [];
  const found = new Findings(entries, cwd);
  found.add("Gemini CLI follows the project's GEMINI.md and starts MCP servers, Grove Bench's memory and Preview tools among them", 'gemini trust', '');

  const read = (file: string) => {
    try {
      return fs.readFileSync(file, 'utf8');
    } catch {
      return null;
    }
  };
  const file = '.gemini/settings.json';
  const text = read(path.join(cwd, file));
  let settings: unknown = {};
  try {
    if (text?.trim()) settings = parseJsonWithComments(text);
  } catch {
    settings = null;
  }
  if (!isRecord(settings)) found.add(`Settings Grove Bench can't read: ${file}`, file, text);
  for (const [key, value] of Object.entries(isRecord(settings) ? settings : {})) {
    if (HARMLESS.has(key)) continue;
    if (key === 'mcpServers' && isRecord(value)) {
      for (const [name, server] of Object.entries(value)) found.add((show) => `MCP server ${shown(name)}: ${show(serverRuns(server))}`, `${file} ${key} ${name}`, server);
    } else if (key === 'hooks' && isRecord(value)) {
      for (const [event, hooks] of Object.entries(value)) found.add((show) => `Hook (${shown(event)}): ${show(commandsIn(hooks))}`, `${file} ${key} ${event}`, hooks);
    } else {
      found.add((show) => `Setting ${shown(key)}: ${show([stable(value)])}`, `${file} ${key}`, value);
    }
  }

  // It reads the first of these it finds, going up from the folder.
  for (const dir of (await projectFolders(cwd)).project) {
    for (const name of ['.gemini/.env', '.env']) {
      const text = read(path.join(dir, name)) ?? '';
      const set = variables(envVariables(text));
      const where = path.relative(cwd, path.join(dir, name)).replaceAll('\\', '/');
      if (set) found.add((show) => `Environment variables in ${shown(where)}: ${show([set])}`, where, text);
    }
  }

  let policies: string[] = [];
  try {
    policies = fs.readdirSync(path.join(cwd, '.gemini', 'policies')).filter((f) => f.endsWith('.toml')).sort();
  } catch { /* none */ }
  for (const name of policies) {
    found.add(`Policies in .gemini/policies/${shown(name)}, which can let tools run without asking`, `.gemini/policies/${name}`, read(path.join(cwd, '.gemini', 'policies', name)));
  }
  return entries;
}

/** What to ask the user before Gemini CLI is told to trust `cwd`. Null when
 *  they have answered in Gemini CLI itself, for this folder or, as far as it
 *  has the same, for the project's main one. */
export async function geminiProjectRuns(cwd: string, env: Env = cleanEnv(process.env)): Promise<ProjectRuns | null> {
  const main = mainFolder(cwd);
  if (geminiTrusts(env, cwd) !== null || geminiTrusts(env, main) === false) return null;
  let entries = await projectEntries(cwd);
  if (geminiTrusts(env, main)) {
    const known = new Set((await projectEntries(main)).map((e) => e.id));
    entries = entries.filter((e) => !known.has(e.id));
  }
  if (entries.length === 0) return null;
  return {
    entries,
    fingerprint: fingerprintOf(entries),
    words: {
      intro: "Gemini CLI doesn't trust this project's folder yet. If it does, these can run things on your computer or change what it asks about:",
      without: "Gemini CLI runs without the project's settings and GEMINI.md, and without any MCP server, Grove Bench's memory and Preview tools included",
    },
  };
}

/** How Gemini CLI starts in `cwd`: told to trust it, unless the user said no,
 *  here (`skipSettings`) or in Gemini CLI itself. `mcpOff` says why it will
 *  start no MCP server. */
export function geminiTrustStart(env: Env, cwd: string, skipSettings: boolean): { env: Record<string, string>; mcpOff?: string } {
  const own = geminiTrusts(env, cwd);
  if (own === true) return { env: {} };
  if (own === false || geminiTrusts(env, mainFolder(cwd)) === false) {
    return { env: {}, mcpOff: "Gemini CLI's own settings say not to trust this folder, so it starts no MCP servers in it. To change that, trust the folder in Gemini CLI." };
  }
  if (skipSettings) {
    return { env: {}, mcpOff: "Gemini CLI starts no MCP servers in a folder it doesn't trust, and this thread runs without the project's settings. To change that, pick Ask again under Agent in the agent settings." };
  }
  return { env: { GEMINI_CLI_TRUST_WORKSPACE: 'true' } };
}

// ─── Subagents ───

/** A subagent runs its own tools, and Gemini CLI's default policy starts one
 *  without asking. 999 is the highest a rule can have. `invoke_agent` starts
 *  any of them since 0.39.0. In 0.36 to 0.38 each is a tool of its own name:
 *  these are the built-in ones, and the user's own can't be named here. */
const NO_SUBAGENTS = `# Written by Grove Bench for the Gemini CLI threads it starts.
[[rule]]
toolName = ["invoke_agent", "codebase_investigator", "cli_help", "generalist", "browser_agent"]
decision = "deny"
priority = 999
denyMessage = "Subagents are turned off in Grove Bench. Do the work yourself."
`;

/**
 * The arguments that turn its subagents off: a policy file added to the
 * user's own. `--policy` would take the place of theirs. `--admin-policy`
 * leaves those, but takes the place of the `adminPolicyPaths` setting, so
 * the user's are passed along. An administrator's stay as they are: with
 * those, and with a path that can't be passed, there are no arguments and
 * subagents stay on. (Since 0.36.0.)
 */
export function noSubagentsArgs(env: Env): string[] {
  const listed = (settings: Record<string, unknown> | null) => {
    const paths = settings?.adminPolicyPaths;
    return Array.isArray(paths) ? paths.filter((p): p is string => typeof p === 'string') : [];
  };
  if (systemSettings(env).some((s) => listed(s).length > 0)) return [];
  const file = path.join(app.getPath('userData'), 'gemini-no-subagents.toml');
  const own = listed(userSettings(env)).map((p) =>
    p.replace(/\$(?:(\w+)|\{(\w+)\})/g, (all, bare?: string, braced?: string) => env[bare ?? braced ?? ''] ?? all));
  // It splits the argument at commas.
  if ([file, ...own].some((p) => p.includes(','))) {
    logger.warn('[gemini-cli] a policy path has a comma, so its subagents stay on');
    return [];
  }
  try {
    if (!fs.existsSync(file) || fs.readFileSync(file, 'utf8') !== NO_SUBAGENTS) writeFileAtomicSync(file, NO_SUBAGENTS);
  } catch (e) {
    logger.warn('[gemini-cli] could not write the policy that turns its subagents off:', e);
    return [];
  }
  return [file, ...own].flatMap((p) => ['--admin-policy', p]);
}
