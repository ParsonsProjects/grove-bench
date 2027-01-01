/**
 * Whether a new thread would have the skill it is to run: a paid thread
 * told to use a skill that isn't there helps nobody. The Skills drawer lists
 * the project folder's skills as they are on disk, but a thread on a new
 * branch gets the base branch's, and by the time a schedule is due a skill
 * may be gone. Says one is missing only when that is certain: when a folder
 * can't be read, git fails or a link leads elsewhere, the run goes ahead and
 * the thread itself warns (missingSkill in session-skills.ts).
 */
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { chosenBaseBranch } from '../shared/project-settings.js';
import type { SkillMissing, SkillRunTarget } from '../shared/skill-schedules.js';
import { withBaseToItself } from './base-updates.js';
import { matchCopyFiles } from './copy-files.js';
import { FETCH_TIMEOUT_MS, branchHasRemote, getDefaultBranch, git, isAncestor, localBranchExists, localRef, remoteTrackingRef } from './git.js';
import { sameCase } from './real-folders.js';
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

interface TreeEntry {
  mode: string;
  oid: string;
  file: string;
}

async function lsTree(repoPath: string, ref: string, ...args: string[]): Promise<TreeEntry[]> {
  const out = await git(['ls-tree', '-z', ref, ...args], repoPath);
  return out.split('\0').flatMap((entry) => {
    const [, mode, oid, file] = /^(\d+) \S+ (\S+)\t(.*)$/s.exec(entry) ?? [];
    return file ? [{ mode, oid, file }] : [];
  });
}

/** A link or a submodule, which may lead to anything. */
const leadsElsewhere = ({ mode }: TreeEntry) => mode === '120000' || mode === '160000';

/** `folders` as a commit spells them, walked down by name as ls-tree has no
 *  way to ignore case. Null when one leads elsewhere. */
async function foldersInCommit(repoPath: string, ref: string, folders: readonly string[]): Promise<string[] | null> {
  const found: string[] = [];
  let open = folders.map((folder) => ({ at: '', rest: gitPath(folder).split('/') }));
  while (open.length > 0) {
    const inside = [...new Set(open.map(({ at }) => at))].filter(Boolean).map((at) => `${at}/`);
    const entries = await lsTree(repoPath, ref, ...(inside.length > 0 ? ['--', ...inside] : []));
    const next: typeof open = [];
    for (const { at, rest: [name, ...rest] } of open) {
      for (const entry of entries.filter((e) => sameCase(e.file) === sameCase(at ? `${at}/${name}` : name))) {
        if (leadsElsewhere(entry)) return null;
        if (rest.length > 0) next.push({ at: entry.file, rest });
        else found.push(entry.file);
      }
    }
    open = next;
  }
  return [...new Set(found)];
}

/** The text of each blob, in order. */
async function readBlobs(repoPath: string, oids: readonly string[]): Promise<string[]> {
  if (oids.length === 0) return [];
  const mark = `blob-${randomUUID()}`;
  const out = await git(['cat-file', `--batch=${mark}`], repoPath, { input: `${oids.join('\n')}\n` });
  const texts = out.split(`${mark}\n`).slice(1);
  if (texts.length !== oids.length) throw new Error('git could not read every skill');
  return texts;
}

/** Whether a worktree at a commit may have the skill in one of the project's
 *  folders. False only when it surely hasn't. `fromMain` is the agent's own
 *  folder when the project folder has the skill there: without a folder like
 *  it in the worktree, the agent reads that one (SkillDirs.fromMain). */
async function inCommit(repoPath: string, ref: string, folders: readonly string[], skill: string, fromMain: string | null): Promise<boolean> {
  const dirs = await foldersInCommit(repoPath, ref, folders);
  if (!dirs) return true;
  const inside = dirs.length > 0 ? await lsTree(repoPath, ref, '-r', '--', ...dirs) : [];
  const manifests: TreeEntry[] = [];
  for (const entry of inside) {
    const dir = dirs.find((d) => entry.file.startsWith(`${d}/`));
    const depth = dir ? entry.file.slice(dir.length + 1).split('/') : [];
    if (leadsElsewhere(entry) && depth.length < 2) return true;
    if (depth.length === 2 && sameCase(depth[1]) === sameCase('SKILL.md')) manifests.push(entry);
  }
  // Any shared skill there gets a link in the agent's folder, which makes it.
  if (fromMain && manifests.length === 0 && !dirs.some((d) => sameCase(d) === sameCase(gitPath(fromMain)))) return true;

  const texts = await readBlobs(repoPath, manifests.map((m) => m.oid));
  return manifests.some((manifest, i) => {
    const text = texts[i] ?? '';
    if (isSkillLink(text)) return false;
    const { name } = parseSkillFrontmatter(text);
    return name ? name === skill : sameCase(manifest.file.split('/').at(-2)!) === sameCase(skill);
  });
}

/** Whether a worktree made from `base` may have the skill. It starts as
 *  WorktreeManager.pullBaseBranch says: from the local branch, or from
 *  origin's when that has only more. */
async function onBase(repoPath: string, base: string, has: (ref: string) => Promise<boolean>): Promise<boolean> {
  const hasLocal = await localBranchExists(repoPath, base);
  if (hasLocal && await has(localRef(base))) return true;
  if (!(await branchHasRemote(repoPath, base))) return !hasLocal && has(base);
  // Merged on GitHub, it may not be here yet: a new thread fetches first.
  const fetched = await withBaseToItself(repoPath, () => git(['fetch', 'origin', localRef(base)], repoPath, { timeout: FETCH_TIMEOUT_MS })).then(() => true, () => false);
  const remote = await remoteTrackingRef(repoPath, base);
  if (!remote) return !hasLocal;
  const ref = `refs/remotes/${remote}`;
  if (hasLocal && !(fetched && await isAncestor(repoPath, localRef(base), ref))) return false;
  return has(ref);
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
  // Untracked files the user has copied into each worktree.
  const { files } = here ? await matchCopyFiles(repoPath, await worktreeManager.copyPatterns(repoPath)) : { files: [] };
  const copied = files.map(sameCase);
  const inProject = (file: string) => sameCase(gitPath(path.relative(repoPath, file)));
  if (project.folders.some((folder) => copied.includes(inProject(path.join(folder, 'SKILL.md'))))) return null;

  const folders = foldersOf(dirs, 'project');
  const [own] = dirs.project;
  // Copied files make the folder too.
  const fromMain = dirs.fromMain && project.folders.some((folder) => inProject(path.dirname(folder)) === sameCase(gitPath(own)))
    && !copied.some((file) => folders.some((dir) => file.startsWith(`${sameCase(gitPath(dir))}/`)));
  if (await onBase(repoPath, base, (ref) => inCommit(repoPath, ref, folders, skill, fromMain ? own : null))) return null;
  return here ? { why: 'base', base } : { why: 'gone' };
}
