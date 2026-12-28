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
 * Allow rules aren't listed: they start nothing, and the CLI ignores a
 * project's until the user trusts its folder in Claude Code.
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { isRecord } from '../persisted-state.js';
import type { LinkedFolder, ProjectRun, ProjectRuns } from './types.js';

const SETTINGS = path.join('.claude', 'settings.json');
const LOCAL_SETTINGS = path.join('.claude', 'settings.local.json');

/** Settings whose value is a command, or holds one. */
const COMMAND_SETTING = /(?:Helper|Refresh|Export|Wrapper|[sS]tatusLine)$|^fileSuggestion$/;
/** Settings that add plugins, or places they come from. */
const PLUGIN_SETTINGS = ['enabledPlugins', 'extraKnownMarketplaces', 'additionalMarketplaces'];

/** Frontmatter of an agent or skill that names hooks or servers of its own.
 *  YAML's other ways to write a key (quoted with an escape, or after "?")
 *  could spell either, so they count. */
const OWN_RUNS = /(?:^|[\s,{"'])(?:hooks|mcpServers)["']?\s*:|"[^"\n]*\\[^"\n]*"\s*:|^\s*\?\s/m;

const DETAIL_LENGTH = 200;

/** Something from the project's files, as the question shows it: on one
 *  line, with no character that hides or reorders text, and saying when it
 *  is cut short. */
function shown(text: string): string {
  const line = text.replace(/[\p{C}\p{Zl}\p{Zp}\s]+/gu, ' ').trim();
  return line.length <= DETAIL_LENGTH ? line : `${line.slice(0, DETAIL_LENGTH)}… (${line.length - DETAIL_LENGTH} more characters)`;
}

/** The commands, addresses and prompts in a setting's value, wherever they are in it. */
function commandsIn(value: unknown): string[] {
  if (typeof value === 'string') return [value];
  if (Array.isArray(value)) return value.flatMap(commandsIn);
  if (!isRecord(value)) return [];
  const own = typeof value.command === 'string' ? value.command : typeof value.url === 'string' ? value.url : null;
  if (own !== null) return [[own, ...(Array.isArray(value.args) ? value.args.map(String) : [])].join(' ')];
  return Object.entries(value).flatMap(([key, v]) => (key === 'matcher' || key === 'type' ? [] : commandsIn(v)));
}

/** JSON with its keys in order, so moving lines about isn't a change. */
function stable(value: unknown): string {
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

/** The project folder and those above it up to the repository's root: Claude
 *  Code reads settings from each. Never the home folder, whose `.claude` is
 *  the user's own. */
async function projectFolders(cwd: string): Promise<string[]> {
  const folders: string[] = [];
  const home = path.resolve(os.homedir());
  for (let dir = path.resolve(cwd); ; dir = path.dirname(dir)) {
    if (dir !== home) folders.push(dir);
    if (await fs.stat(path.join(dir, '.git')).then(() => true, () => false)) return folders;
    // Not in a repository: the project is its own folder.
    if (path.dirname(dir) === dir) return folders.slice(0, 1).filter((d) => d === path.resolve(cwd));
  }
}

const hash = (text: string) => createHash('sha256').update(text).digest('hex');

/** What one project's folder runs, into `entries`. */
class Findings {
  constructor(private readonly entries: ProjectRun[], private readonly folder: string) {}
  /** `where` is named from the project's folder, so its worktrees match. */
  add(text: string, where: string, content: unknown): void {
    this.entries.push({ text, id: hash(`${where}\n${stable(content)}`), folder: this.folder });
  }
}

function addPlugins(found: Findings, file: string, settings: Record<string, unknown>, from = ''): void {
  for (const key of PLUGIN_SETTINGS) {
    const value = settings[key];
    const on = isRecord(value) ? Object.entries(value).filter(([, v]) => v !== false).map(([name]) => name) : [];
    if (on.length > 0) found.add(`${key === 'enabledPlugins' ? 'Plugins' : 'Plugin sources'}${from}: ${shown(on.join(', '))}`, `${file} ${key}`, value);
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
        if (commands.length > 0) found.add(`Hook (${shown(event)}): ${commands.map(shown).join(' ; ')}`, `${where} ${event}`, entries);
      }
    } else if (COMMAND_SETTING.test(key)) {
      found.add(`Command (${shown(key)}): ${commandsIn(value).map(shown).join(' ; ')}`, where, value);
    } else if (key === 'env' && isRecord(value)) {
      found.add(`Environment variables: ${shown(Object.keys(value).join(', '))}`, where, value);
    } else if (key === 'sandbox') {
      found.add('Sandbox settings, which can let commands run without asking', where, value);
    }
  }
  addPlugins(found, file, settings);
}

/** Agent, skill and command files that carry hooks or servers, and skills
 *  that are plugins. */
async function addOwnRuns(found: Findings, folder: string, rel: (file: string) => string, from = ''): Promise<void> {
  const claude = path.join(folder, '.claude');
  const files = async (dir: string) => (await fs.readdir(path.join(claude, dir), { recursive: true }).catch(() => []))
    .filter((f) => f.endsWith('.md')).map((f) => path.join(claude, dir, f));
  // One level of folders, read by name: skills are often links, which a
  // recursive read doesn't follow.
  const skills = (await fs.readdir(path.join(claude, 'skills')).catch(() => [])).map((name) => path.join(claude, 'skills', name));
  const texts = [...await files('agents'), ...await files('commands'), ...skills.map((s) => path.join(s, 'SKILL.md'))].sort();
  for (const file of texts) {
    const frontmatter = /^\uFEFF?---\s*\n([\s\S]*?)\n---/.exec((await readText(file))?.replace(/\r\n?/g, '\n') ?? '')?.[1];
    if (frontmatter && OWN_RUNS.test(frontmatter)) found.add(`Hooks or MCP servers in ${shown(rel(file))}${from}`, rel(file), frontmatter);
  }
  for (const skill of skills.sort()) {
    const manifest = await readText(path.join(skill, '.claude-plugin', 'plugin.json'));
    if (manifest === null) continue;
    const parts = await Promise.all([path.join('hooks', 'hooks.json'), '.mcp.json'].map((f) => readText(path.join(skill, f))));
    found.add(`Plugin in ${shown(rel(skill))}${from}`, rel(skill), [manifest, ...parts]);
  }
}

/** What the project's Claude Code files run without asking, for a thread in
 *  `cwd` with these projects linked. Null when nothing does. */
export async function claudeProjectRuns(cwd: string, linked: readonly LinkedFolder[] = []): Promise<ProjectRuns | null> {
  const entries: ProjectRun[] = [];
  const found = new Findings(entries, cwd);
  // Named from the thread's folder, so a worktree's match the project's.
  const rel = (file: string) => path.relative(cwd, file).replace(/\\/g, '/');
  for (const folder of await projectFolders(cwd)) {
    const settings: Record<string, unknown>[] = [];
    for (const file of [SETTINGS, LOCAL_SETTINGS]) {
      const read = await readObject(path.join(folder, file));
      if (read === null) continue;
      addSettings(found, rel(path.join(folder, file)), read);
      if (typeof read === 'object') settings.push(read);
    }
    const mcpFile = path.join(folder, '.mcp.json');
    const mcp = await readObject(mcpFile);
    if (typeof mcp === 'string') {
      found.add(`MCP servers Grove Bench can't read: ${rel(mcpFile)}`, rel(mcpFile), mcp);
    } else if (isRecord(mcp?.mcpServers)) {
      const off = new Set(settings.flatMap((s): unknown[] => (Array.isArray(s.disabledMcpjsonServers) ? s.disabledMcpjsonServers : [])));
      for (const [name, server] of Object.entries(mcp.mcpServers)) {
        if (!off.has(name)) found.add(`MCP server ${shown(name)}: ${commandsIn(server).map(shown).join(' ; ')}`, `${rel(mcpFile)} ${name}`, server);
      }
    }
    await addOwnRuns(found, folder, rel);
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
  return entries.length === 0 ? null : { entries, fingerprint: hash(entries.map((e) => e.id).sort().join('\n')) };
}

/** Whether the user accepted Claude Code's own trust question for `folder`
 *  (its interactive CLI asks; nothing Grove starts can answer it). Only for
 *  this folder: trust in one above it may be about something else. */
export async function claudeTrustsFolder(folder: string, configDir = process.env.CLAUDE_CONFIG_DIR || os.homedir()): Promise<boolean> {
  const key = (p: string) => {
    const full = path.resolve(p).replace(/\\/g, '/');
    return process.platform === 'win32' ? full.toLowerCase() : full;
  };
  const config = await readObject(path.join(configDir, '.claude.json'));
  if (!isRecord(config) || !isRecord(config.projects)) return false;
  return Object.entries(config.projects).some(([p, v]) => isRecord(v) && v.hasTrustDialogAccepted === true && key(p) === key(folder));
}

/** What a thread that leaves the project's settings out still takes from
 *  them: they only hold the agent back, or say how commits are signed. */
export async function claudeProjectLimits(cwd: string): Promise<{ deny: string[]; ask: string[]; attribution?: unknown }> {
  const limits: { deny: string[]; ask: string[]; attribution?: unknown } = { deny: [], ask: [] };
  const rules = (v: unknown) => (Array.isArray(v) ? v.filter((r): r is string => typeof r === 'string') : []);
  for (const folder of (await projectFolders(cwd)).reverse()) {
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
