/**
 * Whether a new thread would have the skill it is to run: a paid thread
 * told to use a skill that isn't there helps nobody. The Skills drawer lists
 * the project folder's skills as they are on disk, but a thread on a new
 * branch gets the base branch's, and by the time a schedule is due a skill
 * may be gone. Says one is missing only when that is certain: when a folder
 * can't be read, git fails or a link leads elsewhere, the run goes ahead and
 * the thread itself warns (missingSkill in session-skills.ts).
 */
import path from 'node:path';
import { chosenBaseBranch } from '../shared/project-settings.js';
import type { SkillMissing, SkillRunTarget } from '../shared/skill-schedules.js';
import { matchCopyFiles } from './copy-files.js';
import { FETCH_TIMEOUT_MS, branchHasRemote, getDefaultBranch, git, isAncestor, localBranchExists, localRef, remoteTrackingRef } from './git.js';
import { getSettings } from './settings.js';
import { SHARED_SKILLS_DIR, isSkillLink, parseSkillFrontmatter, readSkillFolders, skillsRoot, type SkillDirs, type SkillScope } from './skills.js';
import { worktreeManager } from './worktree-manager.js';

/** The agent's skill folders at a level. The shared one always counts: an
 *  agent that doesn't read it gets links to its skills when a thread starts,
 *  so a link itself says nothing, only the skill it stands for. */
const foldersOf = (dirs: SkillDirs, scope: SkillScope) => [...new Set([...dirs[scope], SHARED_SKILLS_DIR])];

const gitPath = (file: string) => file.split(path.sep).join('/');

interface OnDisk {
  /** The folders the skill is in. */
  folders: string[];
  /** One that can't be read just now may be it. */
  unsure: boolean;
}

async function onDisk(repoPath: string, dirs: SkillDirs, scope: SkillScope, skill: string): Promise<OnDisk> {
  const found = (await Promise.all(foldersOf(dirs, scope).map((dir) => readSkillFolders(skillsRoot(repoPath, scope, dir))))).flat()
    .filter((f) => !isSkillLink(f.content));
  return {
    folders: found.filter((f) => !f.unreadable && (parseSkillFrontmatter(f.content).name || f.dir) === skill).map((f) => path.dirname(f.path)),
    unsure: found.some((f) => f.unreadable),
  };
}

/** Whether a commit may have the skill in one of the project's folders.
 *  False only when it surely hasn't: a link or a submodule on the way may
 *  lead to it. */
async function inCommit(repoPath: string, ref: string, folders: readonly string[], skill: string): Promise<boolean> {
  const dirs = folders.map(gitPath);
  const parents = [...new Set(dirs.flatMap((dir) => dir.split('/').slice(0, -1).map((_, i, parts) => parts.slice(0, i + 1).join('/'))))];
  const [above, inside] = await Promise.all([
    git(['ls-tree', '-z', ref, '--', ...parents], repoPath),
    git(['ls-tree', '-r', '-z', ref, '--', ...dirs], repoPath),
  ]);
  const manifests: string[] = [];
  for (const entry of (above + inside).split('\0')) {
    const [, mode, file] = /^(\d+) [^\t]*\t(.*)$/s.exec(entry) ?? [];
    if (!file) continue;
    const dir = dirs.find((d) => file.startsWith(`${d}/`));
    const depth = dir ? file.slice(dir.length + 1).split('/') : [];
    if ((mode === '120000' || mode === '160000') && depth.length < 2) return true;
    if (depth.length === 2 && depth[1] === 'SKILL.md') manifests.push(file);
  }
  if (manifests.length === 0) return false;

  // Each manifest's name and whether it's a link, in one go.
  const lines = await git([
    'grep', '--no-color', '--no-line-number', '--no-column', '-I', '-z', '-e', '^name:', '-e', 'grove-bench:skill-link', ref, '--', ...manifests.map((m) => `:(literal)${m}`),
  ], repoPath).catch((err: { exitCode?: number }) => {
    if (err.exitCode === 1) return ''; // no line matched
    throw err;
  });
  const texts = new Map<string, string[]>();
  for (const line of lines.split('\n')) {
    const at = line.indexOf('\0');
    if (at === -1) continue;
    const file = line.slice(ref.length + 1, at);
    texts.set(file, [...texts.get(file) ?? [], line.slice(at + 1).trimEnd()]);
  }
  return manifests.some((file) => {
    const text = texts.get(file) ?? [];
    if (isSkillLink(text.join('\n'))) return false;
    const name = text.find((line) => line.startsWith('name:'));
    return ((name && parseSkillFrontmatter(`---\n${name}\n---\n`).name) || file.split('/').at(-2)) === skill;
  });
}

/** Whether a worktree made from `base` may have the skill. It starts as
 *  WorktreeManager.pullBaseBranch says: from the local branch, or from
 *  origin's when that has only more. */
async function onBase(repoPath: string, base: string, folders: readonly string[], skill: string): Promise<boolean> {
  const hasLocal = await localBranchExists(repoPath, base);
  if (hasLocal && await inCommit(repoPath, localRef(base), folders, skill)) return true;
  if (!(await branchHasRemote(repoPath, base))) return !hasLocal && inCommit(repoPath, base, folders, skill);
  // Merged on GitHub, it may not be here yet: a new thread fetches first.
  const fetched = await git(['fetch', 'origin', localRef(base)], repoPath, { timeout: FETCH_TIMEOUT_MS }).then(() => true, () => false);
  const remote = await remoteTrackingRef(repoPath, base);
  if (!remote) return !hasLocal;
  const ref = `refs/remotes/${remote}`;
  if (hasLocal && !(fetched && await isAncestor(repoPath, localRef(base), ref))) return false;
  return inCommit(repoPath, ref, folders, skill);
}

/** Why a new thread started for a skill wouldn't have it, or null when it
 *  would or that can't be told. */
export async function skillMissing(dirs: SkillDirs, { repoPath, skill, start, fromFile }: Omit<SkillRunTarget, 'agentId'>): Promise<SkillMissing | null> {
  const [personal, project] = await Promise.all([
    onDisk(repoPath, dirs, 'user', skill),
    onDisk(repoPath, dirs, 'project', skill),
  ]);
  if (personal.folders.length > 0 || personal.unsure || project.unsure) return null;
  const here = project.folders.length > 0;
  if (start === 'folder' && here) return null;
  // One Grove never saw as a file may be a plugin's or the agent's own.
  if (!here && !fromFile) return null;
  if (start === 'folder') return { why: 'gone' };

  const base = chosenBaseBranch(getSettings(), repoPath) || await getDefaultBranch(repoPath);
  if (await onBase(repoPath, base, foldersOf(dirs, 'project'), skill)) return null;
  if (!here) return { why: 'gone' };
  // Untracked files the user has copied into each worktree.
  const { files } = await matchCopyFiles(repoPath, await worktreeManager.copyPatterns(repoPath));
  const copied = project.folders.some((folder) => files.includes(gitPath(path.relative(repoPath, path.join(folder, 'SKILL.md')))));
  return copied ? null : { why: 'base', base };
}
