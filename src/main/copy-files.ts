import fs from 'node:fs/promises';
import path from 'node:path';
import { copyPattern, copyPatternError, WRITTEN_BY_GROVE } from '../shared/project-settings.js';
import type { CopyFilesMatch } from '../shared/types.js';
import { git } from './git.js';

/** Copied into a new worktree when the project has no list of its own. */
export const DEFAULT_COPY_PATTERNS: readonly string[] = ['.env', '.env.local', '.env.development', '.npmrc', '.nvmrc'];

/** A pattern can match far more than was meant (a build folder). */
export const MAX_COPIED_FILES = 500;

const isFile = (file: string) => fs.stat(file).then((s) => s.isFile(), () => false);

/** Says whether a file is in a folder that is a link: its files can be outside
 *  the project. Git on Windows goes into a junction as if it were a folder. */
export function linkCheck(repoPath: string): (file: string) => Promise<boolean> {
  const seen = new Map<string, Promise<boolean>>();
  const inLink = (file: string): Promise<boolean> => {
    const dir = path.posix.dirname(file);
    if (dir === '.') return Promise.resolve(false);
    let answer = seen.get(dir);
    if (!answer) {
      answer = fs.lstat(path.join(repoPath, dir)).then((s) => s.isSymbolicLink() || inLink(dir), () => true);
      seen.set(dir, answer);
    }
    return answer;
  };
  return inLink;
}

const paths = (out: string) => out.split('\0').filter(Boolean);

/** `patterns` as git's pathspecs: the exact names, and the wildcards. */
async function pathspecs(repoPath: string, patterns: readonly string[]): Promise<{ names: string[]; wildcards: string[] }> {
  // Windows finds a file whatever the case typed; git needs telling.
  const literal = process.platform === 'win32' ? ':(literal,icase)' : ':(literal)';
  const names: string[] = [];
  const wildcards: string[] = [];
  for (const pattern of patterns.filter((p) => !copyPatternError(p)).map(copyPattern)) {
    // As a name first: a folder can be called [id].
    if (await isFile(path.join(repoPath, pattern))) names.push(literal + pattern);
    else if (/[*?[]/.test(pattern)) wildcards.push(`:(glob)${pattern}`);
  }
  return { names, wildcards };
}

/** The files `specs` name that git doesn't track. Git doesn't go into
 *  submodules or other repositories: a file copied into a submodule's
 *  empty folder would stop it being checked out there. */
async function untracked(repoPath: string, { names, wildcards }: { names: string[]; wildcards: string[] }, ...args: string[]): Promise<string[]> {
  const list = async (specs: string[], ...more: string[]) =>
    specs.length === 0 ? [] : paths(await git(['ls-files', '--others', '-z', ...more, ...args, '--', ...specs], repoPath));
  // Names first, so a wildcard that matches too much can't push them out.
  const found = [...await list(names), ...await list(wildcards, '--exclude=node_modules')];
  return [...new Set(found)].filter((f) => !WRITTEN_BY_GROVE.includes(f.toLowerCase()));
}

/**
 * The files in a project that `patterns` name, as paths from its folder with
 * `/`. One git tracks isn't in `files`, only counted: a worktree has its
 * branch's version. Patterns that reach outside the project are skipped.
 */
export async function matchCopyFiles(repoPath: string, patterns: readonly string[]): Promise<CopyFilesMatch> {
  const specs = await pathspecs(repoPath, patterns);
  const all = [...specs.names, ...specs.wildcards];
  if (all.length === 0) return { files: [], tracked: 0, more: false };
  const [candidates, tracked] = await Promise.all([
    untracked(repoPath, specs),
    git(['ls-files', '-z', '--', ...all], repoPath).then(paths),
  ]);
  const inLink = linkCheck(repoPath);
  const files: string[] = [];
  for (const file of candidates) {
    // A link to a folder, or another repository's folder, is listed too.
    if (await inLink(file) || !(await isFile(path.join(repoPath, file)))) continue;
    if (files.length === MAX_COPIED_FILES) return { files, tracked: new Set(tracked).size, more: true };
    files.push(file);
  }
  return { files, tracked: new Set(tracked).size, more: false };
}

/** Which of `files`, as matched by `patterns`, git doesn't ignore: in a
 *  worktree they show as changes, and an agent can commit them. */
export async function unignoredFiles(repoPath: string, patterns: readonly string[], files: readonly string[]): Promise<string[]> {
  const shown = new Set(await untracked(repoPath, await pathspecs(repoPath, patterns), '--exclude-standard'));
  return files.filter((f) => shown.has(f));
}
