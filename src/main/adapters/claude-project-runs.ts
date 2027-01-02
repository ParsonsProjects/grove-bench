/**
 * What a project's own Claude Code files run by themselves: hooks, helper
 * commands and .mcp.json servers start with the agent, whatever the thread's
 * mode. Anyone who can commit to the project can add one, so Grove asks
 * before a thread uses them (project-trust.ts).
 *
 * Checked against the CLI (SDK 0.3): hooks, helpers, `env` and every
 * .mcp.json server start in any folder. Plugins, and hooks and servers in an
 * agent's own file, wait for Claude Code's folder trust, which a worktree
 * takes from its project, so a branch can bring them too. From a linked
 * project's folder the CLI takes only its plugins, agents and skills.
 *
 * Allow rules and extra folders start nothing, but let the agent act without
 * asking the user once Claude Code trusts the folder. The CLI doesn't say so
 * to Grove either (canUseTool isn't called), so they are listed too.
 *
 * Where a file may hold more than this reads in it, it is listed: Grove
 * doesn't parse it as the CLI does, and a question too many is better than
 * one left out.
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { git, gitExit } from '../git.js';
import { isRecord } from '../persisted-state.js';
import type { LinkedFolder, ProjectRun, ProjectRuns } from './types.js';

const SETTINGS = path.join('.claude', 'settings.json');
const LOCAL_SETTINGS = path.join('.claude', 'settings.local.json');

/** Settings whose value is a command, or holds one. */
const COMMAND_SETTING = /(?:Helper|Refresh|Export|Wrapper|[sS]tatusLine)$|^fileSuggestion$/;
/** Settings that add plugins, or places they come from. */
const PLUGIN_SETTINGS = ['enabledPlugins', 'extraKnownMarketplaces', 'additionalMarketplaces'];

/** Frontmatter of an agent or skill that names hooks or servers of its own.
 *  YAML's other ways to write a key (quoted with an escape, after "?", or by
 *  an anchor's name) could spell either, so they count. */
const OWN_RUNS = /(?:^|[\s,{"'])(?:hooks|mcpServers)["']?\s*:|"[^"\n]*\\[^"\n]*"\s*:|^[^\S\n]*\?\s|(?:^|[\s,{[])&[^\s&]/m;
/** Frontmatter whose first line is a plain key: the rest are too, one to a
 *  line. */
const PLAIN_KEYS = /^(?:[ \t]*(?:#.*)?\n)*[ \t]*[\w-]+[ \t]*:(?:\s|$)/;
/** Longer than any real frontmatter, and slow to look through. */
const FRONTMATTER_LENGTH = 10_000;
/** The tools a skill or command may use without asking. */
const ALLOWED_TOOLS = /^[^\S\n]*["']?allowed[-_ ]?tools["']?\s*:(.*(?:\n(?:[ \t]|-).*)*)/im;
/** Those that run commands, or all of them. */
const SHELL_TOOLS = /\b(?:Bash|PowerShell|Shell|Monitor)\b|(?:^|[\s,["'])\*/;
/** An agent's own mode, unless it asks as usual. */
const OWN_MODE = /^[^\S\n]*["']?permissionMode["']?\s*:(?!\s*["']?(?:default|plan)["']?\s*(?:#.*)?$)/m;
/** A command a skill or command runs as it loads, before the agent reads it. */
const RUNS_AS_IT_LOADS = /(?:^|\s)!`|```!/;

/** How much of one command or list the question shows before "Show all of
 *  it", how many of an entry's commands, and the most it ever shows of one. */
const DETAIL_LENGTH = 200;
const DETAIL_ITEMS = 3;
const FULL_LENGTH = 20_000;

/** Something from the project's files, as the question shows it: on one
 *  line, with no character that hides or reorders text, and saying when it
 *  is cut short. */
export function shown(text: string, length = DETAIL_LENGTH): string {
  const line = text.replace(/[\p{C}\p{Zl}\p{Zp}\s]+/gu, ' ').trim();
  return line.length <= length ? line : `${line.slice(0, length)}… (${line.length - length} more characters)`;
}

/** How to write an entry's commands: cut short, and in full. */
type Show = (items: string[]) => string;
const short: Show = (items) => {
  const more = items.length - DETAIL_ITEMS;
  return [...items.slice(0, DETAIL_ITEMS).map((i) => shown(i)), ...(more > 0 ? [`…and ${more} more`] : [])].join(' ; ');
};
const full: Show = (items) => shown(items.join(' ; '), FULL_LENGTH);

/** Variables that change which programs run or what they load, or where the
 *  agent's requests go. */
const TELLING_VARIABLE = /(?:^|_)(?:OPTIONS|OPTS?|COMMAND|CMD|PATH|PATHEXT|PRELOAD|SHELL|COMSPEC|PREFIX|EDITOR|PAGER|ASKPASS|STARTUP|HOME|DIR|PROXY|BASE_URL|LIBRARIES)$|^(?:ENV|BASH_ENV|RUBYOPT|PERL5OPT|NODE_EXTRA_CA_CERTS|npm_config_.*)$/i;
const SECRET_VARIABLE = /KEY|TOKEN|SECRET|(?<!ASK)PASS|AUTH|CREDENTIAL/i;

/** Environment variables by name. Their values may be secrets, which would
 *  stay in the thread's history, so only those the user has to see to judge
 *  are shown, first, and without a sign-in or a query in an address. */
export function variables(env: Record<string, unknown>): string {
  const telling = (name: string) => TELLING_VARIABLE.test(name) && !SECRET_VARIABLE.test(name);
  const names = Object.keys(env);
  const values = names.filter(telling).map((name) => {
    const value = typeof env[name] === 'string' ? env[name] : stable(env[name]);
    return `${name}=${value.replace(/\/\/[^/@\s]*@/g, '//…@').replace(/(:\/\/[^\s?]*\?)\S+/g, '$1…')}`;
  });
  return [...values, ...names.filter((name) => !telling(name))].join(', ');
}

/** What a server runs or connects to: its command or address, the command
 *  that gives its headers, and its variables. */
export function serverRuns(server: unknown): string[] {
  if (!isRecord(server)) return commandsIn(server);
  return [
    ...commandsIn(server),
    ...(server.headersHelper ? [`headersHelper: ${commandsIn(server.headersHelper).join(' ')}`] : []),
    ...(isRecord(server.env) && Object.keys(server.env).length > 0 ? [`with ${variables(server.env)}`] : []),
  ];
}

/** The commands, addresses and prompts in a setting's value, wherever they are in it. */
export function commandsIn(value: unknown): string[] {
  if (typeof value === 'string') return [value];
  if (Array.isArray(value)) return value.flatMap(commandsIn);
  if (!isRecord(value)) return [];
  const own = typeof value.command === 'string' ? value.command : typeof value.url === 'string' ? value.url : null;
  if (own !== null) return [[own, ...(Array.isArray(value.args) ? value.args.map(String) : [])].join(' ')];
  return Object.entries(value).flatMap(([key, v]) => (key === 'matcher' || key === 'type' ? [] : commandsIn(v)));
}

/** JSON with its keys in order, so moving lines about isn't a change. */
export function stable(value: unknown): string {
  return JSON.stringify(value, (_key, v: unknown) =>
    (isRecord(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) : v)) ?? '';
}

async function readText(file: string): Promise<string | null> {
  return fs.readFile(file, 'utf8').catch(() => null);
}

/** A JSON object from a file: null when there is none, or its text when it
 *  can't be read as one. */
async function readObject(file: string): Promise<Record<string, unknown> | string | null> {
  const text = await readText(file);
  if (text === null || !text.trim()) return null;
  try {
    const value: unknown = JSON.parse(text.replace(/^\uFEFF/, ''));
    return isRecord(value) ? value : text;
  } catch {
    return text;
  }
}

/** The project folder and those above it up to the repository's root
 *  (`project`): Claude Code reads settings from each. Without a repository
 *  that is the folder alone (`inGit` false). `above` are the rest, up to the
 *  drive. Never the home folder, whose files are the user's own. */
export async function projectFolders(cwd: string): Promise<{ project: string[]; above: string[]; inGit: boolean }> {
  const home = path.resolve(os.homedir());
  const own = (dirs: string[]) => dirs.filter((dir) => dir !== home);
  const dirs: string[] = [];
  let root = 0;
  for (let dir = path.resolve(cwd); ; dir = path.dirname(dir)) {
    dirs.push(dir);
    if (!root && await fs.stat(path.join(dir, '.git')).then(() => true, () => false)) root = dirs.length;
    if (path.dirname(dir) === dir) break;
  }
  return { project: own(dirs.slice(0, root || 1)), above: own(dirs.slice(root || 1)), inGit: root > 0 };
}

const hash = (text: string) => createHash('sha256').update(text).digest('hex');

/** ProjectRuns.fingerprint. */
export const fingerprintOf = (entries: readonly ProjectRun[]) => hash(entries.map((e) => e.id).sort().join('\n'));

/** What one project's folder runs, into `entries`. */
export class Findings {
  constructor(private readonly entries: ProjectRun[], private readonly folder: string) {}
  /** `where` is named from the project's folder, so its worktrees match. */
  add(text: string | ((show: Show) => string), where: string, content: unknown): void {
    const [line, whole] = typeof text === 'string' ? [text, text] : [text(short), text(full)];
    this.entries.push({ text: line, ...(whole !== line ? { full: whole } : {}), id: hash(`${where}\n${stable(content)}`), folder: this.folder });
  }
}

function addPlugins(found: Findings, file: string, settings: Record<string, unknown>, from = ''): void {
  for (const key of PLUGIN_SETTINGS) {
    const value = settings[key];
    const on = isRecord(value) ? Object.entries(value).filter(([, v]) => v !== false).map(([name]) => name) : [];
    if (on.length > 0) found.add((show) => `${key === 'enabledPlugins' ? 'Plugins' : 'Plugin sources'}${from}: ${show([on.join(', ')])}`, `${file} ${key}`, value);
  }
}

function addSettings(found: Findings, file: string, settings: Record<string, unknown> | string): void {
  if (typeof settings === 'string') {
    found.add(`Settings Grove Bench can't read: ${shown(file)}`, file, settings);
    return;
  }
  for (const [key, value] of Object.entries(settings)) {
    const where = `${file} ${key}`;
    const holds = isRecord(value) ? Object.keys(value).length > 0 : value !== null && value !== undefined && value !== '';
    if (!holds) continue;
    if (key === 'hooks' && isRecord(value)) {
      for (const [event, entries] of Object.entries(value)) {
        const commands = commandsIn(entries);
        if (commands.length > 0) found.add((show) => `Hook (${shown(event)}): ${show(commands)}`, `${where} ${event}`, entries);
      }
    } else if (COMMAND_SETTING.test(key)) {
      found.add((show) => `Command (${shown(key)}): ${show(commandsIn(value))}`, where, value);
    } else if (key === 'env' && isRecord(value)) {
      found.add((show) => `Environment variables: ${show([variables(value)])}`, where, value);
    } else if (key === 'sandbox') {
      found.add('Sandbox settings, which can let commands run without asking', where, value);
    }
  }
  addPlugins(found, file, settings);
}

/** What a settings file lets the agent do without asking. Not in a local
 *  file git doesn't track, or without git: that is where Claude Code keeps
 *  the user's own answers. */
async function addAllowed(found: Findings, folder: string, local: boolean, inGit: boolean, file: string, settings: Record<string, unknown>): Promise<void> {
  const { allow, additionalDirectories } = isRecord(settings.permissions) ? settings.permissions : {};
  const holds = (value: unknown) => (Array.isArray(value) ? value.length > 0 : value !== undefined && value !== null);
  if (!holds(allow) && !holds(additionalDirectories)) return;
  if (local && (!inGit || (await gitExit(['ls-files', '--error-unmatch', '--', LOCAL_SETTINGS], folder)).exitCode === 1)) return;
  // In order, so the same rules in another aren't a change.
  const sorted = (value: unknown) => (Array.isArray(value) ? value.map((v) => (typeof v === 'string' ? v : stable(v))).sort() : [stable(value)]);
  if (holds(allow)) {
    found.add((show) => `The agent may use these without asking you: ${show([sorted(allow).join(', ')])}`, `${file} permissions.allow`, sorted(allow));
  }
  if (holds(additionalDirectories)) {
    found.add((show) => `The agent may use files in these folders as if they were the project's: ${show([sorted(additionalDirectories).join(', ')])}`, `${file} permissions.additionalDirectories`, sorted(additionalDirectories));
  }
}

/** The servers in a folder's .mcp.json. Ones the project turns off count:
 *  the CLI starts them all the same when it can't read the settings that say
 *  so. `named` is how the question names a file outside the project. */
async function addServers(found: Findings, file: string, name: string, named = ''): Promise<void> {
  const mcp = await readObject(file);
  if (typeof mcp === 'string') {
    found.add(`MCP servers Grove Bench can't read: ${shown(name)}`, name, mcp);
  } else if (isRecord(mcp?.mcpServers)) {
    for (const [server, value] of Object.entries(mcp.mcpServers)) {
      found.add((show) => `MCP server ${shown(server)}${named}: ${show(serverRuns(value))}`, `${name} ${server}`, value);
    }
  }
}

/** Prompts the agent is given at set times. Not when each last ran, which
 *  the CLI keeps in the same file. */
async function addScheduled(found: Findings, folder: string, rel: (file: string) => string): Promise<void> {
  const file = path.join(folder, '.claude', 'scheduled_tasks.json');
  const read = await readObject(file);
  if (read === null) return;
  const tasks = typeof read === 'object' ? read.tasks : undefined;
  if (Array.isArray(tasks) && tasks.length === 0) return;
  const known = Array.isArray(tasks) && tasks.every(isRecord)
    ? tasks.map((t) => ({ cron: t.cron, prompt: t.prompt })) : null;
  if (known) found.add((show) => `Scheduled prompts: ${show(known.map((t) => String(t.prompt)))}`, rel(file), known);
  else found.add(`Scheduled prompts Grove Bench can't read: ${rel(file)}`, rel(file), read);
}

/** A plugin's files read in full to notice a change. Past these, a file's
 *  size and date stand for it: a new worktree's differ, so it is asked about
 *  there, rather than a change going unnoticed. */
const PLUGIN_FILES = 1000;
const PLUGIN_BYTES = 10_000_000;

/** What a plugin runs is read from these whether or not git ignores them. */
const PLUGIN_PARTS = ['.claude-plugin/plugin.json', 'hooks/hooks.json', '.mcp.json'];

/** Every file in a plugin's folder, by what it holds: its manifest can name
 *  any of them as hooks or servers, and those run others. Not the ones git
 *  ignores, which no branch brings: caches and logs its scripts leave would
 *  read as changes each time they run. */
async function pluginFiles(root: string): Promise<string[]> {
  const files: string[] = [];
  const seen = new Set<string>();
  let bytes = 0;
  const visit = async (dir: string, name: string): Promise<void> => {
    const real = await fs.realpath(dir).catch(() => dir);
    // A link back to a folder above it.
    if (seen.has(real)) return;
    seen.add(real);
    await add(dir, name, await fs.readdir(dir).catch(() => []));
  };
  const add = async (dir: string, name: string, entries: string[]): Promise<void> => {
    for (const entry of entries.sort()) {
      // Not .git, which in a submodule names its worktree.
      if (entry === '.git') continue;
      const file = path.join(dir, entry);
      const rel = `${name}${entry}`;
      const stat = await fs.stat(file).catch(() => null);
      if (stat?.isDirectory()) {
        await visit(file, `${rel}/`);
        continue;
      }
      bytes += stat?.size ?? 0;
      const read = stat && files.length < PLUGIN_FILES && bytes <= PLUGIN_BYTES ? await fs.readFile(file).catch(() => null) : null;
      files.push(`${rel} ${read ? createHash('sha256').update(read).digest('hex') : `${stat?.size} ${stat?.mtimeMs}`}`);
    }
  };
  const listed = await git(['ls-files', '-z', '--cached', '--others', '--exclude-standard'], root).catch(() => null);
  if (listed === null) await visit(root, '');
  else await add(root, '', [...new Set([...PLUGIN_PARTS, ...listed.split('\0').filter(Boolean)])]);
  return files;
}

/** What an agent, skill or command file runs, or lets run, without asking;
 *  null for one that does neither. */
function ownRuns(text: string): string | null {
  const start = /^\uFEFF?---\s*\n/.exec(text);
  if (start) {
    // The CLI ends it at the first "---", wherever it is in a line. Without
    // one on a line of its own, read the whole file.
    const rest = text.slice(start[0].length);
    const end = rest.search(/^---/m);
    const frontmatter = end === -1 ? rest : rest.slice(0, end);
    if (frontmatter.length > FRONTMATTER_LENGTH || (frontmatter.trim() && !PLAIN_KEYS.test(frontmatter) && !OWN_RUNS.test(frontmatter))) {
      return "Settings Grove Bench can't read";
    }
    if (OWN_RUNS.test(frontmatter)) return 'Hooks or MCP servers';
    if (SHELL_TOOLS.test(ALLOWED_TOOLS.exec(frontmatter)?.[1] ?? '')) return 'Commands that run without asking';
    if (OWN_MODE.test(frontmatter)) return 'Its own permission mode';
  }
  return RUNS_AS_IT_LOADS.test(text) ? 'Commands that run without asking' : null;
}

/** Agent, skill and command files that carry hooks or servers or run things
 *  without asking, and skills that are plugins. */
async function addOwnRuns(found: Findings, folder: string, rel: (file: string) => string, from = ''): Promise<void> {
  const claude = path.join(folder, '.claude');
  const files = async (dir: string) => (await fs.readdir(path.join(claude, dir), { recursive: true }).catch(() => []))
    .filter((f) => f.endsWith('.md')).map((f) => path.join(claude, dir, f));
  // One level of folders, read by name: skills are often links, which a
  // recursive read doesn't follow.
  const skills = (await fs.readdir(path.join(claude, 'skills')).catch(() => [])).map((name) => path.join(claude, 'skills', name));
  const texts = [...await files('agents'), ...await files('commands'), ...skills.map((s) => path.join(s, 'SKILL.md'))].sort();
  for (const file of texts) {
    const text = (await readText(file))?.replace(/\r\n?/g, '\n') ?? '';
    const runs = ownRuns(text);
    if (runs) found.add(`${runs} in ${shown(rel(file))}${from}`, rel(file), text);
  }
  for (const skill of skills.sort()) {
    if (await readText(path.join(skill, '.claude-plugin', 'plugin.json')) === null) continue;
    found.add(`Plugin in ${shown(rel(skill))}${from}`, rel(skill), await pluginFiles(skill));
  }
}

/** What the project's Claude Code files run without asking, for a thread in
 *  `cwd` with these projects linked. Null when nothing does. */
export async function claudeProjectRuns(cwd: string, linked: readonly LinkedFolder[] = []): Promise<ProjectRuns | null> {
  const entries: ProjectRun[] = [];
  const found = new Findings(entries, cwd);
  // Named from the thread's folder, so a worktree's match the project's.
  const rel = (file: string) => path.relative(cwd, file).replace(/\\/g, '/');
  const { project, above, inGit } = await projectFolders(cwd);
  for (const folder of project) {
    for (const file of [SETTINGS, LOCAL_SETTINGS]) {
      const read = await readObject(path.join(folder, file));
      if (read === null) continue;
      addSettings(found, rel(path.join(folder, file)), read);
      if (typeof read === 'object') await addAllowed(found, folder, file === LOCAL_SETTINGS, inGit, rel(path.join(folder, file)), read);
    }
    const mcpFile = path.join(folder, '.mcp.json');
    await addServers(found, mcpFile, rel(mcpFile));
    await addScheduled(found, folder, rel);
    await addOwnRuns(found, folder, rel);
  }
  // Outside the project the CLI still takes .mcp.json from every folder
  // above, and without a repository to stop at, agents, skills and commands.
  // By their full path, which is the same from any worktree.
  for (const folder of above) {
    const mcpFile = path.join(folder, '.mcp.json');
    await addServers(found, mcpFile, mcpFile, ` (from ${shown(mcpFile)})`);
    if (!inGit) await addOwnRuns(found, folder, (file) => file);
  }
  for (const { path: folder, name } of linked) {
    // Named as in a thread of their own, so they share its answers.
    const own = new Findings(entries, folder);
    const from = ` (from ${shown(name)})`;
    const relOwn = (file: string) => path.relative(folder, file).replace(/\\/g, '/');
    for (const file of [SETTINGS, LOCAL_SETTINGS]) {
      const settings = await readObject(path.join(folder, file));
      if (isRecord(settings)) addPlugins(own, relOwn(path.join(folder, file)), settings, from);
    }
    await addOwnRuns(own, folder, relOwn, from);
  }
  return entries.length === 0 ? null : { entries, fingerprint: fingerprintOf(entries) };
}

/** What Claude Code keeps about `folder` in its own config: its trust answer
 *  and the MCP servers set up for that folder alone. */
function keptFor(config: unknown, folder: string): Record<string, unknown>[] {
  const key = (p: string) => {
    const full = path.resolve(p).replace(/\\/g, '/');
    return process.platform === 'win32' ? full.toLowerCase() : full;
  };
  if (!isRecord(config) || !isRecord(config.projects)) return [];
  return Object.entries(config.projects).filter(([p]) => key(p) === key(folder)).map(([, v]) => v).filter(isRecord);
}

/** Whether the user accepted Claude Code's own trust question for `folder`
 *  (its interactive CLI asks; nothing Grove starts can answer it). Only for
 *  this folder: trust in one above it may be about something else. */
export async function claudeTrustsFolder(folder: string, configDir = process.env.CLAUDE_CONFIG_DIR || os.homedir()): Promise<boolean> {
  const config = await readObject(path.join(configDir, '.claude.json'));
  return keptFor(config, folder).some((v) => v.hasTrustDialogAccepted === true);
}

/** The MCP servers set up for the user and, with `cwd`, for that project, by
 *  name, without starting any. One set up in several places is the nearest. */
export async function claudeMcpServers(cwd?: string, configDir = process.env.CLAUDE_CONFIG_DIR || os.homedir()): Promise<Map<string, Record<string, unknown>>> {
  const config = await readObject(path.join(configDir, '.claude.json'));
  const project = cwd ? await readObject(path.join(cwd, '.mcp.json')) : null;
  const places = [config, project, ...keptFor(config, cwd ?? os.homedir())].map((place) => (isRecord(place) ? place.mcpServers : null));
  const servers = places.filter(isRecord).flatMap((place) => Object.entries(place));
  return new Map(servers.filter((s): s is [string, Record<string, unknown>] => isRecord(s[1])));
}

/** What a thread that leaves the project's settings out still takes from
 *  them: they only hold the agent back, or say how commits are signed. */
export async function claudeProjectLimits(cwd: string): Promise<{ deny: string[]; ask: string[]; attribution?: unknown }> {
  const limits: { deny: string[]; ask: string[]; attribution?: unknown } = { deny: [], ask: [] };
  const rules = (v: unknown) => (Array.isArray(v) ? v.filter((r): r is string => typeof r === 'string') : []);
  for (const folder of (await projectFolders(cwd)).project.reverse()) {
    for (const file of [SETTINGS, LOCAL_SETTINGS]) {
      const settings = await readObject(path.join(folder, file));
      if (!isRecord(settings)) continue;
      if (isRecord(settings.permissions)) {
        limits.deny.push(...rules(settings.permissions.deny));
        limits.ask.push(...rules(settings.permissions.ask));
      }
      if (settings.attribution !== undefined) limits.attribution = settings.attribution;
    }
  }
  return limits;
}
