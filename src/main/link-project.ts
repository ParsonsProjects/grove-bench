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
import { projectSettings } from '../shared/project-settings.js';
import type { LinkedCheckout, WorktreeInfo } from '../shared/types.js';
import { listProjects } from './app-state.js';
import { detectPackageManager, installDependencies, type PackageManager } from './deps-install.js';
import { branchExistsAnywhere, getDefaultBranch, worktreeBranches } from './git.js';
import { logger } from './logger.js';
import { projectKind } from './project-path.js';
import * as settings from './settings.js';
import { ThreadBranchMovedError, worktreeManager } from './worktree-manager.js';
import { commandLine, hasSubmodules, initSubmodules, readSubmoduleConfig, submoduleArgs, submoduleEnv } from './worktree-submodules.js';

const NEVER = new AbortController().signal;

/** A folder's path as the file system tells folders apart. */
export const folderKey = (p: string) => (process.platform === 'win32' ? path.resolve(p).toLowerCase() : path.resolve(p));

/**
 * A linked project's new worktree's submodules, as a thread's own get
 * them (worktree-submodules.ts): git worktree add leaves them empty.
 * Before untracked files are copied and dependencies installed, for the
 * same reasons. Null when done or not asked for in Settings; else what to
 * tell the user. Throws only when `signal` aborts.
 */
export async function linkSubmodules(dir: string, project: string, signal: AbortSignal, onStart?: () => void): Promise<string | null> {
  const submodules = settings.getSettings().submoduleSetup ?? 'off';
  if (submodules === 'off' || !(await hasSubmodules(dir))) return null;
  onStart?.();
  const config = await readSubmoduleConfig(dir);
  const args = submoduleArgs(submodules, config.active);
  try {
    await initSubmodules(dir, args, submoduleEnv(process.env, config), signal);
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
}

/**
 * The other projects a thread asks to work in (for a new one,
 * CreateSessionOpts.linkedRepos), checked as its own branch is: each an
 * added git project other than the thread's, where `branch` is free to
 * check out. One that has the branch continues it; the rest get it new,
 * from the base branch set for the project, else its default branch.
 */
export async function planLinks(repoPath: string, linkedRepos: unknown, branch: string): Promise<LinkPlan[]> {
  if (!Array.isArray(linkedRepos) || linkedRepos.length === 0) return [];
  const projects = new Set(listProjects(await worktreeManager.listRepos()).map(folderKey));
  const plans: LinkPlan[] = [];
  for (const raw of linkedRepos) {
    if (typeof raw !== 'string' || !raw.trim()) continue;
    const linkRepo = raw.trim();
    if (folderKey(linkRepo) === folderKey(repoPath) || plans.some((p) => folderKey(p.repoPath) === folderKey(linkRepo))) continue;
    const name = path.basename(linkRepo);
    if (!projects.has(folderKey(linkRepo))) throw new Error(`${name} isn't one of your projects. Add it first.`);
    const kind = await projectKind(linkRepo);
    if (kind === 'missing') throw new Error(`The project folder ${linkRepo} wasn't found.`);
    if (kind === 'folder') throw new Error(`${name} isn't a git repository, so this thread can't work in it through a worktree.`);
    const exists = await branchExistsAnywhere(linkRepo, branch);
    if (exists) {
      const holder = (await worktreeBranches(linkRepo).catch(() => null))?.get(branch);
      if (holder) {
        throw new Error(`${branch} is checked out at ${holder} in ${name}. A branch can only be checked out in one place, so pick another branch name or switch ${name} off it.`);
      }
    }
    const baseBranch = exists ? undefined : await linkBase(linkRepo).catch(() => undefined);
    plans.push({ repoPath: linkRepo, useExisting: exists, ...(baseBranch ? { baseBranch } : {}) });
  }
  return plans;
}

/** A project's untracked files (.env, ...) copied into its new worktree and
 *  its dependencies installed, as Settings ask. What didn't work, or null. */
async function setUpLink(link: LinkedCheckout, project: string): Promise<string | null> {
  try {
    await worktreeManager.copyConfigFiles(link.repoPath, link.path);
  } catch (e) {
    logger.warn(`Failed to copy untracked files to ${link.path}:`, e);
  }
  if (!settings.getSettings().autoInstallDeps) return null;
  let manager: PackageManager = 'npm';
  try {
    await fs.access(path.join(link.path, 'package.json'));
    manager = await detectPackageManager(link.path);
    await installDependencies(link.path, manager, NEVER);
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

/**
 * Have an open thread also work in `repoPath`: the same checks as when a
 * thread starts with it, on its branch now, then the worktree and its setup.
 * The caller tells the agent. Throws, with words for the user, when it can't.
 */
export async function linkProject(thread: WorktreeInfo, repoPath: string): Promise<MadeLink> {
  // Said as it is, not as its branch being checked out in its own worktree.
  if (thread.linked?.some((l) => folderKey(l.repoPath) === folderKey(repoPath))) {
    throw new Error(`This thread already works in ${path.basename(repoPath)}.`);
  }
  // Renamed meanwhile (the name after the first reply): checked again on
  // the new name, once.
  let { branch } = thread;
  let link: LinkedCheckout | undefined;
  let hookError: string | undefined;
  for (let attempt = 0; !link; attempt++) {
    const [plan] = await planLinks(thread.repoPath, [repoPath], branch);
    if (!plan) throw new Error("A thread can't link its own project.");
    try {
      ({ hookError, ...link } = await worktreeManager.createLink(thread.id, { repoPath: plan.repoPath, branchName: branch, baseBranch: plan.baseBranch, useExisting: plan.useExisting }));
    } catch (e) {
      if (!(e instanceof ThreadBranchMovedError) || attempt > 0) throw e;
      branch = e.branch;
    }
  }
  const project = path.basename(link.repoPath);
  const warning = [
    hookError && linkHookFailed(project, hookError),
    await linkSubmodules(link.path, project, NEVER),
    await setUpLink(link, project),
  ].filter(Boolean).join('\n\n');
  logger.info(`Linked ${link.repoPath} to thread ${thread.id} at ${link.path}`);
  return { link, links: worktreeManager.getWorktree(thread.id)?.linked ?? [], ...(warning ? { warning } : {}) };
}

/**
 * The user's other git projects, linked ones too, which a thread's agent can
 * ask to work in and is told about. Null for a thread in its project's
 * folder, which can't link any. Goes by a `.git` in the folder, as asking git about each would
 * start a process per project with every agent.
 */
export async function otherGitProjects(threadId: string): Promise<string[] | null> {
  const thread = await worktreeManager.getWorktreeOrManifest(threadId);
  if (!thread || thread.direct || thread.noGit) return null;
  const others = listProjects(await worktreeManager.listRepos()).filter((repo) => folderKey(repo) !== folderKey(thread.repoPath));
  const hasGit = await Promise.all(others.map((repo) => fs.access(path.join(repo, '.git')).then(() => true, () => false)));
  return others.filter((_, i) => hasGit[i]);
}
