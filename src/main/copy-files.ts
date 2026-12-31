import fs from 'node:fs/promises';
import path from 'node:path';
import { copyPattern, copyPatternError } from '../shared/project-settings.js';
import type { CopyFilesMatch } from '../shared/types.js';
import { git, literal } from './git.js';

/** Copied into a new worktree when the project has no list of its own. */
export const DEFAULT_COPY_PATTERNS: readonly string[] = ['.env', '.env.local', '.env.development', '.npmrc', '.nvmrc'];

/** A pattern can match far more than was meant (a build folder). */
export const MAX_COPIED_FILES = 500;

/** Folders a wildcard doesn't look in. */
const NOT_SEARCHED = new Set(['.git', 'node_modules']);

/** Paths git is asked about at once: Windows caps a command line at 32,767
 *  characters. */
const PATHS_PER_CALL = 100;

const isFile = (file: string) => fs.stat(file).then((s) => s.isFile(), () => false);

/**
 * The files in a project that `patterns` name, as paths from its folder with
 * `/`. One git tracks isn't in `files`, only counted: a worktree has its
 * branch's version. Patterns that reach outside the project are skipped.
 */
export async function matchCopyFiles(repoPath: string, patterns: readonly string[]): Promise<CopyFilesMatch> {
  const found = new Set<string>();
  let more = false;
  const add = (file: string) => {
    if (found.size < MAX_COPIED_FILES) found.add(file);
    else if (!found.has(file)) more = true;
  };
  for (const pattern of patterns.filter((p) => !copyPatternError(p)).map(copyPattern)) {
    if (more) break;
    // As a name first: a folder can be called [id].
    if (await isFile(path.join(repoPath, pattern))) add(pattern);
    else if (/[*?[{]/.test(pattern)) {
      for await (const match of fs.glob(pattern, { cwd: repoPath, exclude: (name) => NOT_SEARCHED.has(path.basename(name)) })) {
        if (await isFile(path.join(repoPath, match))) add(match.split(path.sep).join('/'));
        if (more) break;
      }
    }
  }
  const all = [...found];
  const tracked = new Set<string>();
  for (let i = 0; i < all.length; i += PATHS_PER_CALL) {
    const out = await git(['ls-files', '-z', '--', ...all.slice(i, i + PATHS_PER_CALL).map(literal)], repoPath);
    for (const file of out.split('\0')) if (file) tracked.add(file);
  }
  return { files: all.filter((f) => !tracked.has(f)), tracked: tracked.size, more };
}
