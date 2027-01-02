/**
 * Making a thread's linked projects, each a worktree of another project on
 * the thread's branch (docs/linked-projects-plan.md): the checks, the
 * worktree and its setup. A new thread links the projects it was started
 * with, "Add a project" links one part way through (ipc.ts), and so does the
 * agent once the user agrees (session-project-links.ts).
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { commandFor } from '../shared/shell-command.js';
import { errorMessage } from '../shared/error-message.js';
import { projectName } from '../shared/project-name.js';
import { projectSettings } from '../shared/project-settings.js';
import type { LinkedCheckout, WorktreeInfo } from '../shared/types.js';
import { listProjects } from './app-state.js';
import { detectPackageManager, installDependencies, type PackageManager } from './deps-install.js';
import { getDefaultBranch, worktreeBranches } from './git.js';
import { threadProjects } from './linked-projects.js';
import { logger } from './logger.js';
import { checkLinkedBranch, findBranch } from './new-branch.js';
import { projectKind } from './project-path.js';
import * as settings from './settings.js';
import { leftRunningNote, runSetupCommand, setupCommand, setupCommandFailed } from './setup-command.js';
import { within } from './within.js';
import { ThreadBranchMovedError, worktreeManager } from './worktree-manager.js';
import { commandLine, hasSubmodules, initSubmodules, readSubmoduleConfig, submoduleArgs, submoduleEnv } from './worktree-submodules.js';

/** A folder's path as the file system tells folders apart. */
export const folderKey = (p: string) => (process.platform === 'win32' ? path.resolve(p).toLowerCase() : path.resolve(p));

/**
 * A linked project's new worktree's submodules, as a thread's own get
 * them (worktree-submodules.ts): git worktree add leaves them empty.
 * Before untracked files are copied and dependencies installed, for the
 * same reasons. Null when done or not asked for in Settings; else what to
 * tell the user. Throws only when `signal` aborts; `closed` (the thread was
 * closed) stops it too, and is said as a failure.
 */
export async function linkSubmodules(dir: string, project: string, signal: AbortSignal, onStart?: () => void, closed?: AbortSignal): Promise<string | null> {
  const submodules = settings.getSettings().submoduleSetup ?? 'off';
  if (submodules === 'off' || !(await hasSubmodules(dir))) return null;
  onStart?.();
  const config = await readSubmoduleConfig(dir);
  const args = submoduleArgs(submodules, config.active);
  try {
    await initSubmodules(dir, args, submoduleEnv(process.env, config), closed ? AbortSignal.any([signal, closed]) : signal);
    logger.info(`Submodules set up in linked worktree ${dir} (${submodules})`);
    return null;
  } catch (e) {
    if (signal.aborted) throw e;
    logger.warn(`Submodule setup failed for linked worktree ${dir}:`, e);
    const detail = (e as Error | null)?.message || String(e);
    return `Not all of ${project}'s submodules could be set up, so some of their folders may be empty in its worktree:\n${detail}\n\nOnce that's sorted, run this in ${dir}:\n${commandFor(commandLine(args), settings.getSettings().terminalShell)}`;
  }
}

/** What a thread is told when a linked project's post-checkout hook failed. */
export const linkHookFailed = (project: string, output: string) =>
  `${project}'s post-checkout hook failed, so its worktree may not be fully set up:\n${output}`;

/** What a linked project's branch starts from, and is checked against when
 *  the thread is deleted: the base branch set for it, else its default. */
export async function linkBase(repoPath: string): Promise<string> {
  return projectSettings(settings.getSettings(), repoPath).baseBranch?.trim() || getDefaultBranch(repoPath);
}

interface LinkPlan {
  repoPath: string;
  useExisting: boolean;
  baseBranch?: string;
  /** Origin's branch may be missing from it, and why. */
  notice?: string;
}

/**
 * The other projects a thread asks to work in (for a new one,
 * CreateSessionOpts.linkedRepos), checked as its own branch is: each an
 * added git project other than the thread's, where `branch` is free to
 * check out. One that has the branch continues it; the rest get it new,
 * from the base branch set for the project, else its default branch.
 * `anyRepo`: the user agreed to one by its path, so it needn't be added.
 */
export async function planLinks(repoPath: string, linkedRepos: unknown, branch: string, { anyRepo = false } = {}): Promise<LinkPlan[]> {
  if (!Array.isArray(linkedRepos) || linkedRepos.length === 0) return [];
  const projects = new Set(listProjects(await worktreeManager.listRepos()).map(folderKey));
  const repos: string[] = [];
  for (const raw of linkedRepos) {
    if (typeof raw !== 'string' || !raw.trim()) continue;
    const linkRepo = raw.trim();
    if ([repoPath, ...repos].some((p) => folderKey(p) === folderKey(linkRepo))) continue;
    if (!anyRepo && !projects.has(folderKey(linkRepo))) throw new Error(`${path.basename(linkRepo)} isn't one of your projects. Add it first.`);
    repos.push(linkRepo);
  }
  // At once, as each can wait on its origin.
  return Promise.all(repos.map((repo) => planLink(repo, branch, projectName(repo, [repoPath, ...repos]))));
}

async function planLink(linkRepo: string, branch: string, name: string): Promise<LinkPlan> {
  const kind = await projectKind(linkRepo);
  if (kind === 'missing') throw new Error(`The project folder ${linkRepo} wasn't found.`);
  if (kind === 'folder') throw new Error(`${name} isn't a git repository, so this thread can't work in it through a worktree.`);
  const { exists, notice } = await findBranch(linkRepo, branch);
  if (exists) {
    const holder = (await worktreeBranches(linkRepo).catch(() => null))?.get(branch);
    if (holder) {
      throw new Error(`${branch} is checked out at ${holder} in ${name}. A branch can only be checked out in one place, so pick another branch name or switch ${name} off it.`);
    }
  }
  const baseBranch = exists ? undefined : await linkBase(linkRepo).catch(() => undefined);
  await checkLinkedBranch(linkRepo, name, branch, { exists, base: baseBranch });
  return { repoPath: linkRepo, useExisting: exists, ...(baseBranch ? { baseBranch } : {}), ...(notice ? { notice } : {}) };
}

/** A project's untracked files (.env, ...) copied into its new worktree, its
 *  dependencies installed and its setup command run, as Settings ask. What
 *  didn't work, as what `closed` stops or keeps from starting doesn't. */
async function setUpLink(link: LinkedCheckout, project: string, signal: AbortSignal, closed: AbortSignal): Promise<(string | null)[]> {
  try {
    await worktreeManager.copyConfigFiles(link.repoPath, link.path);
  } catch (e) {
    logger.warn(`Failed to copy untracked files to ${link.path}:`, e);
  }
  return [await installLink(link, project, signal, closed), await runLinkSetup(link, project, signal, closed)];
}

/** Run a linked project's setup command. What to say of it, or null. */
async function runLinkSetup(link: LinkedCheckout, project: string, signal: AbortSignal, closed: AbortSignal): Promise<string | null> {
  const command = setupCommand(link.repoPath);
  if (!command) return null;
  try {
    const { leftRunning } = await runSetupCommand(command, link.path, signal, closed);
    return leftRunning ? leftRunningNote(project) : null;
  } catch (e) {
    if (signal.aborted) throw e;
    logger.warn(`The setup command of ${link.repoPath} didn't work in ${link.path}:`, e);
    return setupCommandFailed(e, project);
  }
}

/** Install a linked project's dependencies. What to say if it failed, or null. */
async function installLink(link: LinkedCheckout, project: string, signal: AbortSignal, closed: AbortSignal): Promise<string | null> {
  if (!settings.getSettings().autoInstallDeps) return null;
  let manager: PackageManager = 'npm';
  try {
    await fs.access(path.join(link.path, 'package.json'));
    manager = await detectPackageManager(link.path);
    await installDependencies(link.path, manager, AbortSignal.any([signal, closed]));
    return null;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') {
      logger.warn(`${manager} install failed in ${link.path}:`, e);
      return `${manager} install failed in ${project}, so its worktree has no dependencies installed: ${errorMessage(e)}`;
    }
    return manager === 'npm' ? null
      : `${project} uses ${manager}, which isn't installed or isn't on PATH, so its worktree's dependencies weren't installed.`;
  }
}

/** What linking a project made: the link, all the thread's links now, and
 *  what didn't work but didn't stop it (the dependency install, say). */
export interface MadeLink {
  link: LinkedCheckout;
  links: LinkedCheckout[];
  warning?: string;
}

interface Making {
  /** The project's folder. */
  project: string;
  made: Promise<MadeLink>;
  stop: AbortController;
  /** Ends its setup, and keeps the link: the thread was closed. */
  close: AbortController;
  /** Once its worktree is made. */
  link?: LinkedCheckout;
}

/** The links being made, by thread and then project (folderKey). */
const making = new Map<string, Map<string, Making>>();

/**
 * Have an open thread also work in `repoPath`: the same checks as when a
 * thread starts with it, on its branch now, then the worktree and its setup.
 * The user and the agent may both want it at once: they get the same one.
 * The caller tells the agent. Throws, with words for the user, when it can't.
 * `anyRepo`: as for planLinks.
 */
export function linkProject(thread: WorktreeInfo, repoPath: string, opts?: { anyRepo?: boolean }): Promise<MadeLink> {
  const key = folderKey(repoPath);
  const links = making.get(thread.id) ?? new Map<string, Making>();
  const underway = links.get(key);
  if (underway) return underway.made;
  const stop = new AbortController();
  const close = new AbortController();
  const made = makeLink(thread, repoPath, stop.signal, close.signal, (link) => { entry.link = link; }, opts).finally(() => {
    links.delete(key);
    if (links.size === 0) making.delete(thread.id);
  });
  const entry: Making = { project: repoPath, made, stop, close };
  links.set(key, entry);
  making.set(thread.id, links);
  return made;
}

/** Whether a thread is being given a project now, by the user or its agent. */
export const isLinking = (threadId: string, repoPath: string) => making.get(threadId)?.has(folderKey(repoPath)) ?? false;

/** Stop the setup of a thread's links, for one being deleted, and wait until
 *  nothing writes to their worktrees any more. */
export async function stopLinking(threadId: string): Promise<void> {
  const links = [...making.get(threadId)?.values() ?? []];
  for (const { stop } of links) stop.abort(new Error('The thread was deleted while its linked project was being set up.'));
  await Promise.allSettled(links.map(({ made }) => made));
}

/** Stop the setup of a thread's links as it is closed, and wait as stopLinking
 *  does. They stay linked, with what the stop cut short in their `warning`. */
export async function closeLinking(threadId: string): Promise<void> {
  const links = [...making.get(threadId)?.values() ?? []];
  for (const { close } of links) close.abort(new Error('It was stopped when the thread was closed.'));
  await Promise.allSettled(links.map(({ made }) => made));
}

/** The links being made in every thread, each with its project's folder. */
export const linksUnderway = (): { threadId: string; project: string }[] =>
  [...making].flatMap(([threadId, links]) => [...links.values()].map(({ project }) => ({ threadId, project })));

/** Stop them all, as Grove Bench quits: an install or a setup command would
 *  otherwise run on without it. Waits until they have ended. Gives those
 *  whose worktree was made and stays linked, as set up as they got. */
export async function stopAllLinking(): Promise<{ threadId: string; link: LinkedCheckout }[]> {
  const links = [...making].flatMap(([threadId, byProject]) => [...byProject.values()].map((entry) => ({ threadId, entry })));
  for (const { entry } of links) entry.stop.abort(new Error('Grove Bench closed while the project was being added.'));
  const ended = await Promise.allSettled(links.map(({ entry }) => entry.made));
  return links.flatMap(({ threadId, entry: { link } }, i) => (link && ended[i].status === 'rejected' ? [{ threadId, link }] : []));
}

const saveSettingUp = (threadId: string, project: string, underway: boolean) =>
  worktreeManager.saveSettingUp(threadId, [project], underway).catch((e: unknown) => {
    logger.warn(`Couldn't note that ${project} ${underway ? 'is being' : 'was'} set up for ${threadId}:`, e);
  });

async function makeLink(thread: WorktreeInfo, repoPath: string, signal: AbortSignal, closed: AbortSignal, onLink: (link: LinkedCheckout) => void, opts?: { anyRepo?: boolean }): Promise<MadeLink> {
  // Said as it is, not as its branch being checked out in its own worktree.
  if (thread.linked?.some((l) => folderKey(l.repoPath) === folderKey(repoPath))) {
    throw new Error(`This thread already works in ${path.basename(repoPath)}.`);
  }
  // One Grove Bench stopped while making holds the branch.
  await worktreeManager.clearHalfMadeLinks(thread.id);
  // Renamed meanwhile (the name after the first reply): checked again on
  // the new name, once.
  let { branch } = thread;
  let link: LinkedCheckout | undefined;
  let hookError: string | undefined;
  let notice: string | undefined;
  let planned: string | undefined;
  for (let attempt = 0; !link; attempt++) {
    const [plan] = await planLinks(thread.repoPath, [repoPath], branch, opts);
    if (!plan) throw new Error("A thread can't link its own project.");
    planned = plan.notice;
    try {
      ({ hookError, notice, ...link } = await worktreeManager.createLink(thread.id, { repoPath: plan.repoPath, branchName: branch, baseBranch: plan.baseBranch, useExisting: plan.useExisting }));
    } catch (e) {
      if (!(e instanceof ThreadBranchMovedError) || attempt > 0) throw e;
      branch = e.branch;
    }
  }
  onLink(link);
  const project = projectName(link.repoPath, threadProjects(thread));
  let warning: string;
  await saveSettingUp(thread.id, link.repoPath, true);
  try {
    warning = [
      planned,
      notice,
      hookError && linkHookFailed(project, hookError),
      await linkSubmodules(link.path, project, signal, undefined, closed),
      ...await setUpLink(link, project, signal, closed),
    ].filter(Boolean).join('\n\n');
  } finally {
    await saveSettingUp(thread.id, link.repoPath, false);
  }
  signal.throwIfAborted();
  logger.info(`Linked ${link.repoPath} to thread ${thread.id} at ${link.path}`);
  return { link, links: worktreeManager.getWorktree(thread.id)?.linked ?? [], ...(warning ? { warning } : {}) };
}

/** How long a project's folder has to answer. */
const PROJECT_LOOK_MS = 1000;

/** Looks under way: a folder that doesn't answer keeps one waiting, not one
 *  for each time it is asked about. */
const looking = new Map<string, Promise<boolean>>();

function hasGitFolder(repo: string): Promise<boolean> {
  const underway = looking.get(repo);
  if (underway) return underway;
  const look = fs.access(path.join(repo, '.git')).then(() => true, () => false).finally(() => looking.delete(repo));
  looking.set(repo, look);
  return look;
}

/**
 * The user's other git projects, linked ones too, which a thread's agent can
 * ask to work in by name and is told about. Null for a thread in its
 * project's folder, which can't link any. Goes by a `.git` in the folder, as
 * asking git about each would start a process per project with every agent. One whose folder doesn't
 * answer soon (a drive that is away) is left out, or with `unsure` kept.
 */
export async function otherGitProjects(threadId: string, { unsure = false } = {}): Promise<string[] | null> {
  const thread = await worktreeManager.getWorktreeOrManifest(threadId);
  if (!thread || thread.direct || thread.noGit) return null;
  const others = listProjects(await worktreeManager.listRepos()).filter((repo) => folderKey(repo) !== folderKey(thread.repoPath));
  const hasGit = await Promise.all(others.map(async (repo) => {
    const look = hasGitFolder(repo);
    return await within(look, PROJECT_LOOK_MS) ? look : unsure;
  }));
  return others.filter((_, i) => hasGit[i]);
}
