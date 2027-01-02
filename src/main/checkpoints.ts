import * as os from 'node:os';
import * as path from 'node:path';
import * as fs from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { git, gitEnv, gitExit, gitPatch, dotGitDir, gitOperation, gitOperationStartedAt, inTheWay, blobLines, fileDiffArgs, detectBinaryDiff, imageExtFor, patchResult, patchOverLimit, imageAt, imageDiff, withGitEnv } from './git.js';
import { changed, filesBrought, headMoves, withBrought, type BroughtIn, type HeadMove } from './brought-in.js';
import { pathExists } from './fs-utils.js';
import { copyIndex } from './index-copy.js';
import { parseDiffRaw, parseNumstat as parseNumstatRows } from './git-status-parser.js';
import { logger } from './logger.js';
import type { CheckpointDiffScope, DiffHistoryEntry, DiffHistoryResult, DiffStats, FileDiffResult, FileLinesResult, GitStatusEntry, GitStatusResult, LeftOutPath } from '../shared/types.js';

const BASELINE_UUID = '__baseline__';

/** The Rewind preview shows a diff up to this many characters. In headless
 *  Chromium, laying out a <pre> of 250 KB took about 0.1 s; of 1 MB, 0.5 s;
 *  of 4 MB, 3 s. */
const PREVIEW_MAX_CHARS = 250_000;
/** Past that, it lists up to this many of the files the rewind changes:
 *  about 80 characters each, at git's --stat width. */
const PREVIEW_MAX_FILES = 1000;

/** Sentinel checkpoint captured when the conversation is cleared. It marks
 *  the boundary between conversations so earlier turns can be listed as
 *  "before /clear" (files restorable, conversation not rewindable), and it
 *  snapshots the working tree at that moment so the last pre-clear turn's
 *  diff has a fixed end point. */
const CLEAR_UUID = '__clear__';

/** Internal checkpoints that never show in the list. */
const SENTINEL_UUIDS: ReadonlySet<string> = new Set([BASELINE_UUID, CLEAR_UUID]);

/** Identity for checkpoint commits. They live only under refs/grove and are
 *  never part of the user's branch history, so a fixed identity is fine and
 *  spares the capture from failing where git has no user.name/email. */
const CHECKPOINT_IDENTITY_ENV: Record<string, string> = {
  GIT_AUTHOR_NAME: 'Grove Bench',
  GIT_AUTHOR_EMAIL: 'checkpoints@grove-bench.local',
  GIT_COMMITTER_NAME: 'Grove Bench',
  GIT_COMMITTER_EMAIL: 'checkpoints@grove-bench.local',
};

/** Binary files count as changed but have no line counts. */
function statsOf(entries: readonly GitStatusEntry[]): DiffStats {
  const stats: DiffStats = { filesChanged: entries.length, additions: 0, deletions: 0 };
  for (const { additions, deletions } of entries) {
    stats.additions += additions ?? 0;
    stats.deletions += deletions ?? 0;
  }
  return stats;
}

/** The latest copy of the files a restore replaced; the copies before it are
 *  its ancestors. Under the thread's checkpoint refs, so cleanup() deletes
 *  it with them; pruneAfter only touches turn/N refs. */
function keptRef(sessionId: string): string {
  return `refs/grove/checkpoints/${sessionId}/kept`;
}

/** The copy a restore under way made, there until the thread offers it
 *  (restoreNoted). One still there when the thread opens is from a restore
 *  the app quit during. */
function restoringRef(sessionId: string): string {
  return `refs/grove/checkpoints/${sessionId}/restoring`;
}

/** A kept copy's message; `staged` is the commit of what was staged then
 *  (keepStaged), which is one of its parents too, so git keeps it. */
const keptMessage = (staged: string | null, leftOut: readonly LeftOutPath[]) => `grove kept files${staged ? ` staged=${staged}` : ''}${leftOutNote(leftOut)}`;

/** The files a thread's snapshots use (see snapshotTree). */
interface SnapshotPaths {
  /** The thread's snapshot index, kept between snapshots. */
  index: string;
  /** The same, of the snapshots taken only to show By turn (viewing). */
  viewIndex: string;
  /** The worktree's own index: `.git/index` in a main checkout, or the
   *  `index` in the gitdir a linked worktree's `.git` file points to. */
  realIndex: string;
  /** The exclude rules `git add` follows besides .gitignore files: in the
   *  main repository's git dir, which a linked worktree's `commondir` names. */
  exclude: string;
  /** There once the worktree has been a sparse checkout. */
  sparse: string;
}

/** Null when the worktree's git dir can't be found. */
async function snapshotPaths(cwd: string, sessionId: string): Promise<SnapshotPaths | null> {
  let gitDir: string | null;
  try {
    gitDir = await dotGitDir(cwd);
  } catch {
    return null;
  }
  if (!gitDir) return null;
  const dir = gitDir;
  const common = await fs.promises.readFile(path.join(dir, 'commondir'), 'utf8')
    .then((rel) => path.resolve(dir, rel.trim()), () => dir);
  return {
    index: path.join(dir, `grove-snapshot-${sessionId}.index`),
    viewIndex: path.join(dir, `grove-view-${sessionId}.index`),
    realIndex: path.join(dir, 'index'),
    exclude: path.join(common, 'info', 'exclude'),
    sparse: path.join(dir, 'info', 'sparse-checkout'),
  };
}

/** A file's size and modified time, to tell whether it changed: 'none' when
 *  it isn't there. */
async function fileStamp(file: string): Promise<string> {
  const stat = await fs.promises.stat(file).catch(() => null);
  return stat ? `${stat.size}:${stat.mtimeMs}` : 'none';
}

/** A line of `git add --verbose` (untranslated) adding or removing a
 *  .gitignore. */
const IGNORE_FILE_CHANGED = /(^|[/'])\.gitignore'\r?$/m;

/** A line of `git add --verbose` taking in a repository inside the project: its
 *  path, from the top of the worktree. */
const REPO_ADDED = /^add '(.+)\/'\r?$/gm;

/** Git's refusal, in `git add`, of a folder that is a repository with no
 *  commit yet (a `git init demo`): its path, from the top of the worktree. */
const NO_COMMIT_REPO = /^error: '(.+)\/' does not have a commit checked out\r?$/gm;

/** Most characters of paths for one git command: Windows allows a command
 *  line of 32,767. */
const MAX_PATHS_CHARS = 20_000;

/** Takes in a file whose line endings git would change, which
 *  core.safecrlf=true refuses: a rewind writes only files that differ. */
const ANY_LINE_ENDINGS = ['-c', 'core.safecrlf=false'];

/** The files git couldn't read, in what a failed `git add` wrote: open or
 *  locked by another program, or not ours to read. Not ones it read but
 *  couldn't store (a full disk). */
function unreadableFiles(stderr: string): string[] {
  return [...stderr.matchAll(/^error: unable to index file '(.+)'\r?$/gm)].map((m) => m[1])
    .filter((file) => stderr.includes(`error: open("${file}"): `) || stderr.includes(` while indexing ${file}`));
}

/** Largest untracked file snapshots take in. Each version would stay in the
 *  project's .git as long as the thread. */
const MAX_UNTRACKED_BYTES = 100 * 1024 * 1024;

/** What `ask` gives for each of `files`, asked 50 at a time: thousands at
 *  once would hold up everything else that reads files. */
async function mapFiles<T>(files: readonly string[], ask: (file: string) => Promise<T>): Promise<T[]> {
  const answers: T[] = [];
  for (let i = 0; i < files.length; i += 50) answers.push(...await Promise.all(files.slice(i, i + 50).map(ask)));
  return answers;
}

/** Those of `files` that `is` holds for. */
async function filterFiles(files: readonly string[], is: (file: string) => Promise<boolean>): Promise<string[]> {
  const answers = await mapFiles(files, is);
  return files.filter((_, i) => answers[i]);
}

/** inTheWay for many files, looking at each folder only once. */
function inTheWayOf(cwd: string): (rel: string) => ReturnType<typeof inTheWay> {
  const folders = new Map<string, ReturnType<typeof inTheWay>>();
  return async (rel) => {
    const dir = path.posix.dirname(rel);
    if (dir === '.') return inTheWay(cwd, rel);
    const looked = folders.get(dir) ?? inTheWay(cwd, dir);
    folders.set(dir, looked);
    const over = await looked;
    if (!over?.folder) return over;
    const found = await inTheWay(path.join(cwd, dir), path.posix.basename(rel));
    return found && { path: rel, folder: found.folder };
  };
}

/** The untracked files over MAX_UNTRACKED_BYTES that `git add` would take
 *  into the index `env` names, or has: relative to `cwd`. `changed`: that
 *  index may have untracked files, from an earlier snapshot. */
async function largeUntracked(cwd: string, env: Record<string, string>, changed: boolean): Promise<string[]> {
  const files = (await gitEnv(['ls-files', '-z', '--others', ...(changed ? ['--modified'] : []), '--exclude-standard', '--', ':/'], cwd, env)).split('\0').filter(Boolean);
  const large = await filterFiles(files, async (rel) => {
    const stat = await fs.promises.lstat(path.join(cwd, rel)).catch(() => null);
    return !!stat?.isFile() && stat.size > MAX_UNTRACKED_BYTES;
  });
  if (large.length === 0) return large;
  // One git tracks goes in all the same: a commit would take it too.
  const untracked = new Set(await gitPaths(['ls-files', '-z', '--others', '--exclude-standard', '--', ':/'], cwd));
  return large.filter((rel) => untracked.has(rel));
}

/** Stage every change into the index `env` names, but for what git can't
 *  take in or that is too large, rather than leave the thread with no
 *  snapshots. Returns git's list and what was left out. `kept`: the index
 *  is the thread's, from an earlier snapshot. `sparse`: with the files on disk
 *  outside a sparse checkout too, which git otherwise refuses or passes over.
 *  The index has to mark the others skip-worktree, or they'd be deleted. */
async function addAll(cwd: string, env: Record<string, string>, kept: boolean, sparse = false): Promise<{ output: string; leftOut: LeftOutPath[] }> {
  const leftOut: LeftOutPath[] = [];
  const large = await largeUntracked(cwd, env, kept);
  if (large.length > 0) {
    await gitEnv(['update-index', '--force-remove', '-z', '--stdin'], cwd, env, large.map((rel) => `${rel}\0`).join(''));
    const prefix = await prefixOf(cwd);
    leftOut.push(...large.map((rel) => ({ path: path.posix.join(prefix, rel), why: 'too-large' as const })));
  }
  let output = '';
  let rest: string[] = [];
  for (;;) {
    const but = leftOut.length > 0 ? [':/', ...leftOut.map(({ path: file }) => `:(top,exclude,literal)${file}`)] : [];
    // On its input when there are many: older git (before 2.25) can't.
    const many = but.join(' ').length > MAX_PATHS_CHARS;
    const paths = many ? ['--pathspec-from-file=-', '--pathspec-file-nul'] : but.length > 0 ? ['--', ...but] : [];
    try {
      // LC_ALL=C: git's own words, for the paths read from them.
      output += await gitEnv([...ANY_LINE_ENDINGS, 'add', '-A', '--verbose', ...(sparse ? ['--sparse'] : []), ...rest, ...paths], cwd, { ...env, LC_ALL: 'C' }, ...(many ? [but.join('\0')] : []));
      return { output, leftOut };
    } catch (err) {
      const failed = err as { stderr?: unknown; stdout?: unknown } | null;
      const stderr = String(failed?.stderr ?? '');
      // Git before 2.34, which takes them in without it.
      if (sparse && /unknown option .sparse/.test(stderr)) {
        sparse = false;
        continue;
      }
      const found: LeftOutPath[] = [
        ...[...stderr.matchAll(NO_COMMIT_REPO)].map((m) => ({ path: m[1], why: 'no-commits' as const })),
        ...unreadableFiles(stderr).map((file) => ({ path: file, why: 'unreadable' as const })),
      ].filter((f) => !leftOut.some((l) => l.path === f.path));
      if (found.length === 0) throw err;
      leftOut.push(...found);
      // From now on git goes past each one it can't take, to name them all
      // at once. It stages the others, which the next try doesn't list again.
      output += typeof failed?.stdout === 'string' ? failed.stdout : '';
      rest = ['--ignore-errors'];
    }
  }
}

/** `cwd` from the top of the worktree: '' there, else `folder/`. */
async function prefixOf(cwd: string): Promise<string> {
  return (await git(['rev-parse', '--show-prefix'], cwd)).replace(/\r?\n$/, '');
}

/** The top of the worktree. */
async function topOf(cwd: string): Promise<string> {
  return path.join(cwd, (await prefixOf(cwd)).replace(/[^/]+/g, '..'));
}

/** What a snapshot left out, as its commit's subject has it: one word. */
const leftOutNote = (leftOut: readonly LeftOutPath[]) => (leftOut.length > 0 ? ` left-out=${encodeURIComponent(JSON.stringify(leftOut))}` : '');

/** What the snapshot with this subject left out. */
function leftOutIn(subject: string): LeftOutPath[] {
  const note = / left-out=(\S+)/.exec(subject)?.[1];
  if (!note) return [];
  try {
    return JSON.parse(decodeURIComponent(note)) as LeftOutPath[];
  } catch {
    return [];
  }
}

/** Whether `file` is one of `paths`, or in one that is a folder. */
const isIn = (file: string, paths: ReadonlySet<string>) => paths.size > 0 && (paths.has(file) || foldersOf(file).some((dir) => paths.has(dir)));

/** Delete `refs` in one git call, or one call each when that fails (a
 *  batch fails whole, on a ref deleted meanwhile, say). */
async function deleteRefs(cwd: string, refs: string[]): Promise<void> {
  if (refs.length === 0) return;
  try {
    await git(['update-ref', '--stdin'], cwd, { input: refs.map((ref) => `delete ${ref}\n`).join('') });
  } catch {
    for (const ref of refs) await git(['update-ref', '-d', ref], cwd).catch(() => {});
  }
}

/** Delete a file a snapshot made (a temp index, the snapshot index or its
 *  lock), if it's there. Off the main process: creating and deleting files,
 *  which an antivirus watches, can take hundreds of ms, and checkpoints are
 *  taken every turn. */
async function removeTemp(file: string): Promise<void> {
  try { await fs.promises.rm(file, { force: true }); } catch { /* ignore */ }
}

/** Where git puts what it writes only to show By turn (viewing). */
const viewObjects = (sessionId: string, cwd: string) =>
  path.join(os.tmpdir(), `grove-view-${sessionId}-${createHash('sha256').update(path.resolve(cwd)).digest('hex').slice(0, 8)}`);

/** How long By turn adds to that folder before it starts afresh, should no
 *  checkpoint be taken meanwhile. */
const VIEW_KEPT_MS = 10 * 60_000;

/** A folder as git's environment takes it: quoted, as a `;` (on Windows) or
 *  `:` in it would otherwise end it. */
const quotedFolder = (dir: string) => `"${(path.sep === '\\' ? dir.replaceAll('\\', '/') : dir.replaceAll('\\', '\\\\')).replaceAll('"', '\\"')}"`;

/** The paths `git <args>` lists with -z. */
async function gitPaths(args: string[], cwd: string): Promise<string[]> {
  return (await git(args, cwd)).split('\0').filter(Boolean);
}

/** The files `to` has and `from` doesn't, from `cwd` down and relative to it. */
function addedFiles(cwd: string, from: string, to: string): Promise<string[]> {
  return gitPaths(['diff-tree', '-r', '-z', '--no-renames', '--name-only', '--diff-filter=A', '--relative', from, to], cwd);
}

/** Those of `files` that git ignores: untracked ones only, or with
 *  `tracked`, those the rules name whether git tracks them or not. */
async function ignoredFiles(cwd: string, files: string[], { tracked = false } = {}): Promise<string[]> {
  if (files.length === 0) return [];
  try {
    return (await git(['check-ignore', ...(tracked ? ['--no-index'] : []), '-z', '--stdin'], cwd, { input: files.map((rel) => `${rel}\0`).join('') })).split('\0').filter(Boolean);
  } catch (err) {
    // 1: none of them.
    if ((err as { exitCode?: number } | null)?.exitCode === 1) return [];
    // It refuses them all for one that is in a submodule by now, where this
    // repository's rules don't reach.
    const submodules = new Set((await gitPaths(['ls-files', '-s', '-z'], cwd)).filter(isNestedRepo).map((line) => line.slice(line.indexOf('\t') + 1)));
    const rest = files.filter((rel) => !isIn(rel, submodules));
    if (rest.length === files.length) throw err;
    return ignoredFiles(cwd, rest, { tracked });
  }
}

/** The folders of `files` (relative to `cwd`) that are git repositories of
 *  their own, whether or not this one has them as such: it goes on tracking
 *  the files of a folder `git init` was run in. */
async function repositoriesOver(cwd: string, files: readonly string[]): Promise<Set<string>> {
  const folders = [...new Set(files.flatMap(foldersOf))];
  return new Set(await filterFiles(folders, (dir) => fs.promises.lstat(path.join(cwd, dir, '.git')).then(() => true, () => false)));
}

/** Unstage everything from `cwd` down, but for files marked skip-worktree,
 *  which are left as they are: one never committed would lose its mark. */
async function unstageAll(cwd: string): Promise<void> {
  const marked = new Set(await skipWorktree(cwd));
  const staged = marked.size > 0 ? await gitPaths(['diff', '--cached', '--name-only', '--no-renames', '-z'], cwd) : [];
  const but = staged.filter((file) => marked.has(file)).map((file) => `:(top,exclude,literal)${file}`);
  if (but.join(' ').length > MAX_PATHS_CHARS) {
    await git(['reset', '--quiet', '--pathspec-from-file=-', '--pathspec-file-nul'], cwd, { input: ['.', ...but].join('\0') });
  } else {
    await git(['reset', '--quiet', '--', '.', ...but], cwd);
  }
}

/** The tracked files marked assume-unchanged (`git update-index
 *  --assume-unchanged`, often for a config file with local edits), which git
 *  takes to be as they are in the index without looking. */
async function assumedUnchanged(cwd: string, env: Record<string, string> = {}): Promise<string[]> {
  // -v: a tag, a space and the path, the tag in lower case for these.
  return (await gitEnv(['ls-files', '-v', '-z'], cwd, env)).split('\0').filter((line) => /^[a-z] /.test(line)).map((line) => line.slice(2));
}

/** The files marked skip-worktree, from the top of the worktree: `git add`
 *  passes over them, so snapshots never have their local edits. */
async function skipWorktree(cwd: string): Promise<string[]> {
  return (await git(['ls-files', '-v', '-z', '--full-name'], cwd)).split('\0').filter((line) => /^s /i.test(line)).map((line) => line.slice(2));
}

/** Stage what `source` has from `cwd` down, and nothing else, but for files
 *  marked skip-worktree, which git passes over. */
async function stageFrom(cwd: string, source: string): Promise<void> {
  const differ = await gitPaths(['diff', '--cached', '--name-only', '--no-renames', '-z', source, '--', '.'], cwd);
  const marked = new Set(differ.length > 0 ? await skipWorktree(cwd) : []);
  // Git refuses `.` when it matches nothing else.
  if (differ.every((file) => marked.has(file))) return;
  await git(['restore', '--source', source, '--staged', '--', '.'], cwd);
}

/** Why git failed: the first of its own words in `stderr`. */
const gitReason = (stderr: string) => (/^(?:error|fatal): (.+?)\r?$/m.exec(stderr)?.[1] ?? stderr.trim().split(/\r?\n/)[0]).trim();

/** Why something failed, without the command: its paths can fill a screen. */
function whyFailed(err: unknown): string {
  const stderr = (err as { stderr?: unknown } | null)?.stderr;
  return (typeof stderr === 'string' && gitReason(stderr)) || (err instanceof Error ? err.message : String(err));
}

/** Say that `err` stopped a restore before it changed anything. */
function notKept(err: unknown): never {
  throw new Error(`Couldn't keep a copy of the files as they are, so none were restored: ${whyFailed(err)}`, { cause: err });
}

/** Files a restore couldn't put back or delete, and why. */
type Unrestored = Map<string, string>;

/** Most times git is started again past a file it stops at. */
const MAX_STOPS = 20;

/** Write `files` (relative to `cwd`) as `source` has them, going past those
 *  that can't be written, which it returns. Files inside submodules are left
 *  as they are, even with `submodule.recurse` on, which checkout-index doesn't
 *  read: a checkpoint has only a submodule's commit, so its uncommitted edits
 *  would be lost for good.
 *
 *  Through an index of its own: `git restore` compares every file with every
 *  path it is given, which takes long for thousands. */
async function writeFiles(cwd: string, source: string, files: readonly string[]): Promise<Unrestored> {
  const failed: Unrestored = new Map();
  if (files.length === 0) return failed;
  const index = path.join(os.tmpdir(), `grove-idx-out-${randomUUID()}`);
  const env = { GIT_INDEX_FILE: index };
  try {
    await gitEnv(['read-tree', source], cwd, env);
    for (let left = [...files]; left.length > 0;) {
      const { exitCode, stderr } = await gitExit(['checkout-index', '-f', '-u', '-z', '--stdin'], cwd, { env, input: left.map((rel) => `${rel}\0`).join('') });
      // Older git exits 0 past a file it couldn't write.
      if (exitCode === 0 && !/^error: /m.test(stderr)) break;
      await gitExit(['update-index', '-q', '--refresh'], cwd, { env });
      const differ = new Set((await gitEnv(['diff-files', '--name-only', '--relative', '--ignore-submodules=all', '-z'], cwd, env)).split('\0'));
      left = left.filter((rel) => differ.has(rel));
      // 128: git stopped there, at the first of these or one after it, and
      // didn't try the rest.
      const given = exitCode === 128 && failed.size < MAX_STOPS ? left.splice(0, 1) : left.splice(0);
      for (const rel of given) failed.set(rel, gitReason(stderr));
    }
  } finally {
    await removeTemp(index);
  }
  return failed;
}

/** Delete `files` (relative to `cwd`), and the folders that leaves empty.
 *  Returns those that can't be deleted. */
async function deleteFiles(cwd: string, files: readonly string[]): Promise<Unrestored> {
  const failed: Unrestored = new Map();
  const folders = new Set<string>();
  const look = inTheWayOf(cwd);
  await mapFiles(files, async (rel) => {
    try {
      // Not through a link that is there by now, nor a folder.
      const found = await look(rel);
      if (found?.path !== rel || found.folder) return;
      await fs.promises.rm(path.join(cwd, rel), { force: true });
    } catch (err) {
      failed.set(rel, whyFailed(err));
      return;
    }
    for (const dir of foldersOf(rel)) folders.add(dir);
  });
  // The longest path first, so a folder goes before the one it is in. One
  // that still holds something can't be removed, and stays.
  for (const dir of [...folders].sort((a, b) => b.length - a.length)) {
    await fs.promises.rmdir(path.join(cwd, dir)).catch(() => {});
  }
  return failed;
}

/** How long to wait before a file that couldn't be changed is tried again: an
 *  antivirus or the search indexer holds one for a moment only. */
const LOCKED_WAIT_MS = 400;

/** `act` on `files`, and again on the ones it failed on, which it returns. */
async function tryTwice(files: readonly string[], act: (files: readonly string[]) => Promise<Unrestored>): Promise<Unrestored> {
  const failed = await act(files);
  if (failed.size === 0) return failed;
  await new Promise((r) => setTimeout(r, LOCKED_WAIT_MS));
  return act([...failed.keys()]);
}

/** Some of `files` for a sentence: "a, b, c and 4 more". */
export const someOf = (files: readonly string[], most = 3) => `${files.slice(0, most).join(', ')}${files.length > most ? ` and ${files.length - most} more` : ''}`;

/** What to say of the files a restore couldn't change. */
function unrestoredMessage(failed: Unrestored): string {
  const [why] = failed.values();
  const open = /\b(EBUSY|EPERM|EACCES)\b|permission denied|unable to unlink|cannot unlink/i.test(why);
  return `Couldn't restore ${someOf([...failed.keys()])}: ${open ? `another program may have ${failed.size === 1 ? 'it' : 'them'} open` : why}. Everything else went back. ${open ? 'Close that program, then try' : 'Try'} again.`;
}

/** The files that say how git treats others: which it ignores, and how it
 *  writes them. */
const RULES_FILE = /(^|\/)\.git(ignore|attributes)$/;

/** A repository in the worktree, or a submodule, as git lists it. */
const isNestedRepo = (modeAndBlob: string) => modeAndBlob.startsWith('160000 ');

/** The folders `file` is in, the nearest first. */
function foldersOf(file: string): string[] {
  const dirs: string[] = [];
  for (let dir = path.posix.dirname(file); dir !== '.'; dir = path.posix.dirname(dir)) dirs.push(dir);
  return dirs;
}

/** The folders of plain files that were repositories at the checkpoint (`to`).
 *  It doesn't have what was in them, so a rewind leaves the files as they are. */
function wereRepositories(differs: readonly (readonly [string, { from: string; to: string }])[]): Set<string> {
  const were = new Set(differs.filter(([, { from, to }]) => isNestedRepo(to) && !isNestedRepo(from)).map(([file]) => file));
  return were.size > 0 ? new Set(differs.flatMap(([file]) => foldersOf(file)).filter((dir) => were.has(dir))) : were;
}

/** What a restore does, in paths from the top of the worktree. */
interface RestorePlan {
  write: string[];
  remove: string[];
}

interface CheckpointRef {
  ref: string;
  turn: number;
  uuid: string;
  text?: string;
  /** Commit object id. Used to key the numstat cache by content rather than
   *  by ref name, since turn numbers are reused after a rewind. */
  oid?: string;
  /** When it was taken (epoch ms, to the second). */
  at: number;
  leftOut: LeftOutPath[];
}

/** What `make` gives for `key`, made once. One that failed is made again. */
function remembered<T>(cache: Map<string, Promise<T>>, key: string, turns: number, make: () => Promise<T>): Promise<T> {
  const made = cache.get(key) ?? make();
  keepLast(cache, key, made, turns);
  made.catch(() => { if (cache.get(key) === made) cache.delete(key); });
  return made;
}

/** Least a thread's caches hold: small results, one for each pair of
 *  snapshots compared. */
const CACHE_MIN = 500;

/** Put `key` in `cache` as the one used last, and drop those not used for
 *  longest. Always with room for one of each of the thread's `turns` and
 *  then some: a history goes over them all, so with less each would be gone
 *  by the time it's asked for again. */
function keepLast<T>(cache: Map<string, T>, key: string, value: T, turns: number): void {
  cache.delete(key);
  cache.set(key, value);
  for (const oldest of cache.keys()) {
    if (cache.size <= Math.max(CACHE_MIN, 2 * turns)) break;
    cache.delete(oldest);
  }
}

/** Two trees to compare (see CheckpointManager.range). */
interface CheckpointRange {
  from: string;
  to: string;
  broughtIn?: number;
  leftOut?: string[];
}

/** The files as they were at one time: a tree object, and what it lacks. */
interface Snapshot {
  tree: string;
  leftOut: LeftOutPath[];
}

/** What a turn changed, with the files it deleted apart: one that is only
 *  ignored by now doesn't count (ignoredByNow). */
interface TurnStats extends DiffStats {
  deleted: Pick<GitStatusEntry, 'filePath' | 'deletions'>[];
}

interface SessionCheckpoints {
  turnCount: number;
  /** Whether the refs git already holds have been read (scanRefs). Until
   *  then turnCount says nothing about them. */
  scanned: boolean;
  uuidToRef: Map<string, string>;
  captureQueue: Promise<void>;
  /** `git diff --numstat` results keyed by `${fromOid}..${toOid}`. Both sides
   *  are content-addressed (checkpoint commits, working-tree tree objects), so
   *  an entry never goes stale; history() would otherwise re-run one git
   *  process per checkpoint on every refresh. */
  numstatCache: Map<string, TurnStats>;
  /** The files git brought in since a snapshot (brought-in.ts), by its id and
   *  where HEAD had got to. */
  cameIn: Map<string, Promise<ReadonlyMap<string, string>>>;
  /** The trees that leave those out, by both snapshots' ids as well. */
  ownTrees: Map<string, Promise<BroughtIn | null>>;
  /** The files its snapshots use, once found. */
  snapshotPaths?: SnapshotPaths;
  /** The worktree's index and exclude rules (fileStamp) when the snapshot
   *  index was last started afresh from them; null when it must be again. */
  snapshotSeed: string | null;
  /** The same for the index of the snapshots By turn shows. */
  viewSeed: string | null;
  /** The repositories inside the project that snapshots took in, from its top.
   *  One that no longer is one has files an index from before would miss. */
  repos: { [seed in 'snapshotSeed' | 'viewSeed']: Set<string> };
  /** The environment that keeps what By turn writes out of the project, and
   *  when its folder started afresh: 0 for it to do so again. */
  view: { env: Promise<Record<string, string>>; at: number } | null;
  /** How many reads of By turn are under way, which need that folder. */
  viewers: number;
  /** Snapshots run one at a time: they share the snapshot index. */
  snapshotQueue: Promise<unknown>;
}

export interface CheckpointInfo {
  uuid: string;
  turn: number;
  ref: string;
  text?: string;
  /** When it was taken (epoch ms, to the second). */
  at?: number;
  /** Captured before the most recent /clear (see CheckpointListItem). */
  beforeClear?: boolean;
  /** It has no snapshot (see CheckpointListItem). */
  missing?: true;
}

/** A message in the thread that a snapshot was to be taken for. */
export interface SentMessage {
  uuid: string;
  text: string;
  /** When it was sent (epoch ms); older histories don't say. */
  at?: number;
}

export class CheckpointManager {
  private sessions = new Map<string, SessionCheckpoints>();

  private getOrCreate(sessionId: string): SessionCheckpoints {
    let s = this.sessions.get(sessionId);
    if (!s) {
      s = {
        turnCount: 0, scanned: false, uuidToRef: new Map(), captureQueue: Promise.resolve(), numstatCache: new Map(), cameIn: new Map(), ownTrees: new Map(),
        snapshotSeed: null, viewSeed: null, repos: { snapshotSeed: new Set(), viewSeed: new Set() }, view: null, viewers: 0, snapshotQueue: Promise.resolve(),
      };
      this.sessions.set(sessionId, s);
    }
    return s;
  }

  /**
   * Capture a checkpoint of the current working tree state.
   * Uses the thread's own snapshot index (see snapshotTree) so we don't
   * interfere with the user's real index.
   * Never throws: resolves true when the checkpoint ref was written, false
   * when the capture failed (the failure is logged) or was skipped.
   * @param text Optional user message text to store in the checkpoint for display.
   * @param onLeftOut Given what the checkpoint leaves out, if anything.
   */
  async capture(sessionId: string, cwd: string, uuid: string, text?: string, onLeftOut?: (leftOut: readonly LeftOutPath[]) => void): Promise<boolean> {
    const s = this.getOrCreate(sessionId);
    // Queue captures to prevent concurrent git index corruption
    const result = s.captureQueue.then(() =>
      this._doCapture(s, sessionId, cwd, uuid, text, onLeftOut)
    ).then((written) => written, (err: unknown) => {
      logger.warn(`[checkpoints] capture failed session=${sessionId} uuid=${uuid}:`, err);
      return false;
    });
    s.captureQueue = result.then(() => undefined);
    return result;
  }

  /**
   * Capture the session's starting point (a sentinel that never shows in the
   * list, but anchors the cumulative "all turns" diff). Existing refs are
   * scanned first, in the same queue slot, so a session that already has
   * checkpoints (a query restart after a rewind, or an app-restart resume
   * whose provider id was dropped) keeps its original baseline as the oldest
   * ref instead of getting a second one in the middle of its history.
   */
  async captureBaseline(sessionId: string, cwd: string): Promise<boolean> {
    const s = this.getOrCreate(sessionId);
    const result = s.captureQueue.then(async () => {
      await this._doResume(s, sessionId, cwd);
      return this._doCapture(s, sessionId, cwd, BASELINE_UUID);
    }).then((written) => written, (err: unknown) => {
      logger.warn(`[checkpoints] baseline capture failed session=${sessionId}:`, err);
      return false;
    });
    s.captureQueue = result.then(() => undefined);
    return result;
  }

  /**
   * Record a conversation clear. Checkpoint refs are kept — the user can
   * still restore files to any earlier turn — and a sentinel checkpoint is
   * captured so list() can tell pre-clear turns apart from the new
   * conversation's. Turn numbering continues across the boundary.
   */
  async markCleared(sessionId: string, cwd: string): Promise<void> {
    await this.capture(sessionId, cwd, CLEAR_UUID);
  }

  /**
   * Wait for any pending capture to complete.
   */
  async waitForPending(sessionId: string): Promise<void> {
    const s = this.sessions.get(sessionId);
    if (s) await s.captureQueue;
  }

  private async _doCapture(
    s: SessionCheckpoints, sessionId: string, cwd: string, uuid: string, text?: string, onLeftOut?: (leftOut: readonly LeftOutPath[]) => void,
  ): Promise<boolean> {
    // Before the first number is given out: a reopened thread has checkpoints
    // already, and Claude Code only reports in (which is when resume() runs)
    // after the prompt this one is for. Numbered from 1, it would overwrite
    // the oldest. A scan that fails fails the capture.
    if (!s.scanned) await this.scanRefs(s, sessionId, cwd);

    // The baseline must stay the oldest ref: once any turn exists (including
    // after a rewind reset the counter to a kept turn) a second baseline would
    // land in the middle of the history and swallow the previous turn's diff.
    if (uuid === BASELINE_UUID && s.turnCount > 0) {
      logger.debug(`[checkpoints] baseline skipped session=${sessionId} (already at turn ${s.turnCount})`);
      return false;
    }

    const turn = ++s.turnCount;
    const ref = `refs/grove/checkpoints/${sessionId}/turn/${turn}`;
    const { tree: treeOid, leftOut } = await this.snapshotTree(sessionId, cwd);

    // Encode message text into commit message so list() can display it
    // without depending on in-memory messages. Truncate to keep refs light.
    // Given on standard input rather than with -m, because Windows mangles
    // newlines in command-line arguments, which breaks the body (%(body)
    // returns empty), and rather than in a temp file (-F), which an
    // antivirus scans as it is made and deleted, every turn.
    const safeText = text ? text.replace(/[\r\n]+/g, ' ').slice(0, 200) : '';
    const commitMsg = `grove checkpoint turn=${turn} uuid=${uuid}${leftOutNote(leftOut)}${safeText ? `\n\ntext=${safeText}` : ''}`;
    // commit-tree refuses to run without an author identity. Checkpoint
    // commits are internal (never on a branch), so a fixed identity keeps
    // captures working on machines where user.name/email are not set.
    const commitOid = (await gitEnv(['commit-tree', treeOid], cwd, CHECKPOINT_IDENTITY_ENV, commitMsg)).trim();

    // Store the ref
    await git(['update-ref', ref, commitOid], cwd);

    s.uuidToRef.set(uuid, ref);
    if (s.view) s.view.at = 0;
    if (leftOut.length > 0) onLeftOut?.(leftOut);
    logger.debug(`[checkpoints] captured session=${sessionId} turn=${turn} uuid=${uuid}`);
    return true;
  }

  /**
   * Write the working tree (tracked and untracked files, not ignored ones) as
   * a tree object and return its oid.
   *
   * Staged through the thread's snapshot index, kept between snapshots
   * beside the worktree's own index. Its file stat data lets `git add -A`
   * re-hash only what changed since the last snapshot. Each snapshot used to
   * stage through a temp copy of the worktree's index, which only knows the
   * files as they were at the last commit or `git add`: every file changed
   * since, and every untracked file, was hashed again each turn, a growing
   * number while the agent worked without committing. Starting from
   * `read-tree HEAD` (no stat data) hashes every file, about 10x slower on a
   * 20k-file repo.
   *
   * The snapshot index starts afresh from the worktree's index on the
   * thread's first snapshot this run, and again when that index or the
   * exclude rules changed (a commit, a checkout, an exclude Grove added), or
   * a .gitignore did (a file it took in while untracked may be ignored now),
   * or a repository inside the project it took in no longer is one.
   * So it always holds what a fresh copy would. Falls back to a temp index
   * from HEAD, then to an empty one on a branch with no commits yet.
   *
   * A copied index keeps skip-worktree bits, so sparse checkouts snapshot
   * correctly. Assume-unchanged ones are cleared in the copy: with them, a
   * file's local edits would be left out, and a rewind would lose them.
   *
   * `view`: taken only to show By turn, through an index of its own. What it
   * stages is written elsewhere (viewing), so a checkpoint can't build on it.
   */
  private snapshotTree(sessionId: string, cwd: string, view = false): Promise<Snapshot> {
    const s = this.getOrCreate(sessionId);
    const result = s.snapshotQueue.then(() => this.snapshotNow(s, sessionId, cwd, view));
    s.snapshotQueue = result.then(() => undefined, () => undefined);
    return result;
  }

  private async snapshotNow(s: SessionCheckpoints, sessionId: string, cwd: string, view: boolean): Promise<Snapshot> {
    s.snapshotPaths ??= (await snapshotPaths(cwd, sessionId)) ?? undefined;
    const paths = s.snapshotPaths;
    const seeded = view ? 'viewSeed' : 'snapshotSeed';
    if (paths) {
      const index = view ? paths.viewIndex : paths.index;
      const env = { GIT_INDEX_FILE: index };
      try {
        const seed = `${await fileStamp(paths.realIndex)}|${await fileStamp(paths.exclude)}`;
        const startAfresh = async () => {
          s[seeded] = null;
          s.repos[seeded].clear();
          await this.seedSnapshotIndex(sessionId, cwd, paths.realIndex, index);
          s[seeded] = seed;
        };
        const gone = async (repos: ReadonlySet<string>) => {
          if (repos.size === 0) return false;
          const top = await topOf(cwd);
          return (await filterFiles([...repos], (repo) => fs.promises.lstat(path.join(top, repo, '.git')).then(() => false, () => true))).length > 0;
        };
        let fresh = s[seeded] !== seed || await gone(s.repos[seeded]);
        if (fresh && view && s.snapshotSeed === seed && !await gone(s.repos.snapshotSeed)) {
          // From the last checkpoint's, which knows the files as they were then.
          s.viewSeed = null;
          await removeTemp(`${index}.lock`);
          await copyIndex(paths.index, index);
          s.viewSeed = seed;
          s.repos.viewSeed = new Set(s.repos.snapshotSeed);
          fresh = false;
        }
        if (fresh) await startAfresh();
        const sparse = await pathExists(paths.sparse);
        let added = await addAll(cwd, env, !fresh, sparse);
        if (!fresh && IGNORE_FILE_CHANGED.test(added.output)) {
          await startAfresh();
          added = await addAll(cwd, env, false, sparse);
        }
        for (const [, repo] of added.output.matchAll(REPO_ADDED)) s.repos[seeded].add(repo);
        return { tree: (await gitEnv(['write-tree'], cwd, env)).trim(), leftOut: added.leftOut };
      } catch (err) {
        s[seeded] = null;
        logger.debug(`[checkpoints] snapshot from the thread's index failed session=${sessionId}, reading HEAD instead:`, err);
      }
    }
    const tmpIndex = path.join(os.tmpdir(), `grove-idx-${sessionId}-${Date.now()}`);
    try {
      await this.readHead(sessionId, cwd, tmpIndex);
      const env = { GIT_INDEX_FILE: tmpIndex };
      const { leftOut } = await addAll(cwd, env, false);
      return { tree: (await gitEnv(['write-tree'], cwd, env)).trim(), leftOut };
    } finally {
      await removeTemp(tmpIndex);
    }
  }

  /** Start `index` afresh: a copy of the worktree's index, or HEAD when
   *  there is none. A lock left by a snapshot the app quit during goes
   *  first: snapshots run one at a time, so no git is using it. */
  private async seedSnapshotIndex(sessionId: string, cwd: string, realIndex: string, index: string): Promise<void> {
    await removeTemp(`${index}.lock`);
    try {
      await copyIndex(realIndex, index);
      const env = { GIT_INDEX_FILE: index };
      const assumed = await assumedUnchanged(cwd, env);
      if (assumed.length > 0) {
        await gitEnv(['update-index', '--no-assume-unchanged', '-z', '--stdin'], cwd, env, assumed.map((rel) => `${rel}\0`).join(''));
      }
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
      await this.readHead(sessionId, cwd, index);
    }
  }

  /**
   * Run `work`, which reads snapshots to show them, with what it writes (the
   * files as they are now, each time they are shown) in a temp folder rather
   * than in the project's .git, where nothing would delete it. Git reads the
   * project's own objects besides.
   *
   * The folder starts afresh after each checkpoint, whose index the next
   * snapshot goes on from, once no other read is using it.
   */
  private async viewing<T>(sessionId: string, cwd: string, work: () => Promise<T>): Promise<T> {
    const s = this.getOrCreate(sessionId);
    if (!s.view || (s.viewers === 0 && Date.now() - s.view.at > VIEW_KEPT_MS)) s.view = { env: this.emptyView(s, sessionId, cwd), at: Date.now() };
    s.viewers++;
    try {
      const env = await s.view.env;
      // A cleanup of the temp folder may have taken it: git then says this
      // is no repository. What it had is written again.
      if (env.GIT_OBJECT_DIRECTORY && await fs.promises.mkdir(env.GIT_OBJECT_DIRECTORY, { recursive: true })) {
        s.viewSeed = null;
        this.workingTreeMemo.delete(sessionId);
      }
      return await withGitEnv(env, work);
    } finally {
      s.viewers--;
    }
  }

  /** Empty the folder By turn writes in, and give the environment that has
   *  git write there; an empty one, so git writes in the project, when the
   *  folder can't be made. */
  private async emptyView(s: SessionCheckpoints, sessionId: string, cwd: string): Promise<Record<string, string>> {
    s.viewSeed = null;
    this.workingTreeMemo.delete(sessionId);
    const dir = viewObjects(sessionId, cwd);
    try {
      await fs.promises.rm(dir, { recursive: true, force: true });
      await fs.promises.mkdir(dir, { recursive: true });
      const real = path.resolve(cwd, (await git(['rev-parse', '--git-path', 'objects'], cwd)).replace(/\r?\n$/, ''));
      return { GIT_OBJECT_DIRECTORY: dir, GIT_ALTERNATE_OBJECT_DIRECTORIES: quotedFolder(real) };
    } catch (err) {
      logger.debug(`[checkpoints] no folder of its own for By turn session=${sessionId}:`, err);
      return {};
    }
  }

  /** Fill `index` from HEAD, or leave it empty on a branch with no commits yet. */
  private async readHead(sessionId: string, cwd: string, index: string): Promise<void> {
    const env = { GIT_INDEX_FILE: index };
    try {
      await gitEnv(['read-tree', 'HEAD'], cwd, env);
    } catch (err) {
      logger.debug(`[checkpoints] read-tree HEAD failed session=${sessionId}, using empty index:`, err);
      await gitEnv(['read-tree', '--empty'], cwd, env);
    }
  }

  /**
   * Resolve the git ref for a uuid, falling back to git refs if the in-memory
   * map misses. Null when there is none; throws when git can't say.
   */
  private async resolveRef(sessionId: string, cwd: string, uuid: string): Promise<string | null> {
    const s = this.sessions.get(sessionId);
    const cached = s?.uuidToRef.get(uuid);
    if (cached) return cached;

    // Fallback: scan git refs
    const output = await git(
      ['for-each-ref', '--format=%(refname) %(subject)', `refs/grove/checkpoints/${sessionId}/`],
      cwd
    );
    logger.debug(`[checkpoints] resolveRef fallback session=${sessionId} uuid=${uuid} refs=${output.split('\n').filter(Boolean).length}`);
    for (const line of output.split('\n')) {
      if (!line.trim()) continue;
      const spaceIdx = line.indexOf(' ');
      if (spaceIdx === -1) continue;
      const ref = line.slice(0, spaceIdx);
      const subject = line.slice(spaceIdx + 1);
      const uuidMatch = subject.match(/uuid=(\S+)/);
      if (uuidMatch?.[1] === uuid) {
        // Cache for future lookups
        if (s) s.uuidToRef.set(uuid, ref);
        return ref;
      }
    }
    logger.debug(`[checkpoints] resolveRef fallback: uuid=${uuid} not found in refs`);
    return null;
  }

  /**
   * Restore the working tree to the state at a specific checkpoint, keeping
   * a copy of the files it replaces; returns the copy (restoreKept brings
   * it back).
   */
  async restore(sessionId: string, cwd: string, uuid: string): Promise<string> {
    const oid = await this.checkpointOid(sessionId, cwd, uuid);
    const copy = await this.queued(sessionId, () => this.keepThenRestore(sessionId, cwd, oid));
    logger.debug(`[checkpoints] restored session=${sessionId} uuid=${uuid}`);
    return copy;
  }

  /** Throw what would stop restore() before it changes a file, and change
   *  nothing: for what can't be undone that has to come before it. */
  async checkRestore(sessionId: string, cwd: string, uuid: string): Promise<void> {
    const oid = await this.checkpointOid(sessionId, cwd, uuid);
    await this.queued(sessionId, async () => {
      await this.refuseOverOperation(cwd, oid);
      await this.planFor(sessionId, cwd, oid).catch(notKept);
    });
  }

  private async checkpointOid(sessionId: string, cwd: string, uuid: string): Promise<string> {
    const ref = await this.resolveRef(sessionId, cwd, uuid);
    if (!ref) throw new Error(`No checkpoint found for uuid=${uuid}`);
    return (await git(['rev-parse', ref], cwd)).trim();
  }

  /**
   * Bring back a kept copy of the files (one restore returned). The ones it
   * replaces are kept in turn; returns that copy.
   */
  async restoreKept(sessionId: string, cwd: string, copy: string): Promise<string> {
    const kept = await this.queued(sessionId, async () => {
      await this.checkKept(sessionId, cwd, copy);
      return this.keepThenRestore(sessionId, cwd, copy);
    });
    logger.debug(`[checkpoints] brought back kept files session=${sessionId}`);
    return kept;
  }

  /** Run `work` in the thread's capture queue, so a restore never overlaps
   *  a capture (a checkpoint of half-restored files) or another restore. */
  private queued<T>(sessionId: string, work: () => Promise<T>): Promise<T> {
    const s = this.getOrCreate(sessionId);
    const result = s.captureQueue.then(work);
    s.captureQueue = result.then(() => undefined, () => undefined);
    return result;
  }

  /** Throw unless `copy` is one of this thread's kept copies: the latest,
   *  or one before it (each copy's parent is the one before). */
  private async checkKept(sessionId: string, cwd: string, copy: string): Promise<void> {
    const kept = (await git(['for-each-ref', '--format=%(objectname)', keptRef(sessionId)], cwd)).trim();
    if (!kept) throw new Error('There are no kept files to bring back.');
    if (!/^[0-9a-f]{40,64}$/.test(copy)) throw new Error('That copy of the files is no longer kept.');
    const check = await gitExit(['merge-base', '--is-ancestor', copy, kept], cwd);
    if (check.exitCode === 0) return;
    // 1: not in the chain. 128: an object git doesn't have.
    if (check.exitCode === 1 || check.exitCode === 128) throw new Error('That copy of the files is no longer kept.');
    throw new Error(`Couldn't check the kept copy of the files: ${check.stderr.trim() || `git exited with ${check.exitCode}`}`);
  }

  /** Copy the files as they are now (the only copy there would be), then
   *  set the working tree to `oid`: tracked files restored, files it doesn't
   *  have removed, ignored files left alone, nothing staged but what was when
   *  `oid`, a kept copy, was made. Returns the copy; a restore that fails
   *  partway throws with it (`copy`) as the way back. A file that can't be
   *  written or deleted (open in another program) stays, the others don't.
   *
   *  Only files that differ are written. Git would write each one it has no
   *  record of as staged, changed or not: with other line endings where
   *  core.autocrlf says so, and failing on one another program holds open.
   *
   *  Only files the copy has are removed. `git clean` would go by the
   *  .gitignore just restored, and delete files that only a newer one
   *  ignores, which the copy leaves out. Files the restored one ignores stay
   *  too, committed since or not: they may have been there at the checkpoint,
   *  which leaves them out.
   *
   *  What the checkpoint or the copy leaves out stays as it is too, as do
   *  files marked skip-worktree: what is there now is in no copy. */
  private async keepThenRestore(sessionId: string, cwd: string, oid: string): Promise<string> {
    await this.refuseOverOperation(cwd, oid);
    const { copy, plan } = await this.keepFiles(sessionId, cwd, oid).catch(notKept);
    let failed: Unrestored;
    try {
      const assumed = await assumedUnchanged(cwd);
      // First, so nothing has changed yet if another git has the index locked.
      await unstageAll(cwd);
      const prefix = await prefixOf(cwd);
      const inCwd = (files: string[]) => files.map((file) => file.slice(prefix.length));
      const isRules = (file: string) => RULES_FILE.test(file);
      const write = inCwd(plan.write);
      // One that can't be is tried once more with the rest.
      const unruled = await tryTwice(write.filter(isRules), (some) => writeFiles(cwd, oid, some));
      const remove = (files: readonly string[]) => tryTwice(files, (some) => deleteFiles(cwd, some));
      const undeleted = await remove(inCwd(plan.remove.filter(isRules)));
      const others = inCwd(plan.remove.filter((file) => !isRules(file)));
      const ignored = new Set(await ignoredFiles(cwd, others, { tracked: true }));
      // Before the rest is written: on Windows, a file renamed only in letter
      // case is the same file under both names.
      const goes = others.filter((rel) => !ignored.has(rel));
      // Without the checkpoint's .gitignore, files it ignores (a .env) would
      // look like ones added since.
      const unknown = [...unruled].find(([rel]) => rel.endsWith('.gitignore'));
      const kept = unknown ? new Map(goes.map((rel) => [rel, unknown[1]])) : await remove(goes);
      for (const [rel, why] of kept) undeleted.set(rel, why);
      // A file still there, where one to write has a folder or the other way
      // round, stays, and so does what is beside it.
      const holding = new Set([...undeleted.keys()].flatMap(foldersOf));
      const blocked = new Set(write.filter((rel) => holding.has(rel) || foldersOf(rel).some((dir) => undeleted.has(dir))));
      const unwritten = await tryTwice(write.filter((rel) => !blocked.has(rel)), (some) => writeFiles(cwd, oid, some));
      const [inUse = ''] = undeleted.values();
      failed = new Map([...[...unruled].filter(([rel]) => unwritten.has(rel)), ...undeleted, ...unwritten, ...[...blocked].map((rel): [string, string] => [rel, inUse])]);
      await this.stageAgain(cwd, oid);
      await this.assumeUnchanged(cwd, assumed);
    } catch (err) {
      throw Object.assign(
        new Error(`Couldn't finish restoring the files, so some may have changed: ${whyFailed(err)}`),
        { copy },
      );
    }
    if (failed.size > 0) {
      logger.warn(`[checkpoints] couldn't restore ${failed.size} files session=${sessionId}:`, [...failed].slice(0, 20));
      throw Object.assign(new Error(unrestoredMessage(failed)), { copy });
    }
    return copy;
  }

  /** What takes the files from `tree`, as they are now, to `oid`, but for
   *  those in `leave`. Throws when that would delete one of them, or a
   *  repository in the worktree, which `tree` has only the commit of. */
  private async planRestore(cwd: string, tree: string, oid: string, leave: ReadonlySet<string>): Promise<RestorePlan> {
    const differs = [...await changed(cwd, tree, oid, ['--', '.'])];
    const prefix = await prefixOf(cwd);
    const nested = differs.filter(([, { from, to }]) => isNestedRepo(from) && !isNestedRepo(to)).map(([file]) => file);
    for (const dir of await repositoriesOver(cwd, differs.map(([file]) => file.slice(prefix.length)))) nested.push(prefix + dir);
    // With the files of what is a repository of its own by now.
    const stays = new Set([...leave, ...nested]);
    const were = wereRepositories(differs);
    const writes = new Set<string>();
    const remove: string[] = [];
    for (const [file, { to }] of differs) {
      if (!to.startsWith('000000 ')) {
        if (!isIn(file, leave) && !foldersOf(file).some((dir) => stays.has(dir))) writes.add(file);
      } else if (!isIn(file, stays) && !isIn(file, were)) remove.push(file);
    }
    for (const file of stays) {
      const taken = [file, ...foldersOf(file)].find((dir) => writes.has(dir));
      if (!taken || !(await inTheWay(cwd, taken.slice(prefix.length)))?.folder) continue;
      throw new Error(`${file} is in no copy, as ${leave.has(file) ? 'checkpoints leave it out' : "it's a git repository of its own"}, and restoring ${taken} would delete it. Move it, then try again.`);
    }
    return { write: [...writes], remove };
  }

  /** Mark `files` assume-unchanged again, those still tracked: a restore
   *  drops the mark, and their local edits would then show as changes to
   *  commit. */
  private async assumeUnchanged(cwd: string, files: string[]): Promise<void> {
    if (files.length === 0) return;
    const tracked = new Set(await gitPaths(['ls-files', '-z'], cwd));
    const still = files.filter((rel) => tracked.has(rel));
    if (still.length > 0) await git(['update-index', '--assume-unchanged', '-z', '--stdin'], cwd, { input: still.map((rel) => `${rel}\0`).join('') });
  }

  /** What is staged, as a commit whose message names HEAD: a file edited
   *  since it was staged has content that is nowhere else. Null when nothing
   *  is, or with conflicts, which can't be written as a tree. */
  private async keepStaged(cwd: string): Promise<string | null> {
    if (await git(['ls-files', '--unmerged', '-z'], cwd)) return null;
    const tree = (await git(['write-tree'], cwd)).trim();
    const head = await this.headOf(cwd);
    const committed = head ? await git(['rev-parse', `${head}^{tree}`], cwd) : await git(['hash-object', '-t', 'tree', '--stdin'], cwd, { input: '' });
    if (tree === committed.trim()) return null;
    return (await gitEnv(['commit-tree', tree, '-m', `grove staged files head=${head}`], cwd, CHECKPOINT_IDENTITY_ENV)).trim();
  }

  /** Stage what was staged when `oid`, a kept copy, was made. Not once HEAD
   *  has moved: against another commit, the same index would stage undoing
   *  what was committed since. */
  private async stageAgain(cwd: string, oid: string): Promise<void> {
    const staged = /^grove kept files staged=([0-9a-f]{40,64})(?: |$)/.exec(await this.subjectOf(cwd, oid))?.[1];
    if (!staged) return;
    if (await this.subjectOf(cwd, staged) !== `grove staged files head=${await this.headOf(cwd)}`) return;
    await stageFrom(cwd, staged);
  }

  private async subjectOf(cwd: string, commit: string): Promise<string> {
    return (await git(['log', '-1', '--format=%s', commit], cwd)).trim();
  }

  /** HEAD's commit; '' on a branch with no commits yet. */
  private async headOf(cwd: string): Promise<string> {
    return (await git(['rev-parse', '--verify', '--quiet', 'HEAD'], cwd).catch(() => '')).trim();
  }

  /** The thread has offered back `copy`, which its last restore made. */
  async restoreNoted(sessionId: string, cwd: string, copy: string): Promise<void> {
    // Only while the ref is still that copy: another restore may have started.
    await this.queued(sessionId, () => git(['update-ref', '-d', restoringRef(sessionId), copy], cwd))
      .catch((err: unknown) => logger.debug(`[checkpoints] could not drop the restore marker session=${sessionId}:`, err));
  }

  /** The copy made by a restore the app quit during, which nothing in the
   *  thread offers yet, and when; null when there is none. */
  async unfinishedRestore(sessionId: string, cwd: string): Promise<{ copy: string; at: number } | null> {
    const found = await this.queued(sessionId, () => git(['for-each-ref', '--format=%(objectname) %(committerdate:unix)', restoringRef(sessionId)], cwd));
    const [copy, seconds] = found.trim().split(' ');
    return copy ? { copy, at: Number(seconds) * 1000 } : null;
  }

  /**
   * Throw when a merge, rebase, cherry-pick or revert started after `oid` was
   * taken is still under way. Restoring takes the files back but leaves git in
   * the middle of it, with the conflicts gone: the next commit or Continue
   * would record it as done, without the changes it was bringing in. One that
   * was under way already when `oid` was taken is in its files, so it can go on.
   */
  private async refuseOverOperation(cwd: string, oid: string): Promise<void> {
    const op = await gitOperation(cwd);
    if (!op) return;
    const startedAt = await gitOperationStartedAt(cwd, op.kind);
    // The commit's time is in whole seconds, so one from the second the
    // operation started in counts as from before it.
    const takenAt = Number((await git(['log', '-1', '--format=%ct', oid], cwd)).trim()) * 1000;
    if (startedAt !== null && startedAt < takenAt) return;
    throw new Error(`A ${op.kind} started since then isn't finished. Restoring the files now would leave it open, and finishing it later would drop the changes it brings in. Finish or abort it in Changes first, then try again.`);
  }

  /** Write the working tree, with the ignored files that restoring `oid`
   *  would write over, as a commit at keptRef and return it. Its parents
   *  are the copy before, so every copy stays reachable, and can be brought
   *  back, for as long as the thread has its refs, and what is staged. Also
   *  returns what restoring `oid` is to do. */
  private async keepFiles(sessionId: string, cwd: string, oid: string): Promise<{ copy: string; plan: RestorePlan }> {
    const { treeOid, leftOut, plan } = await this.planFor(sessionId, cwd, oid);
    const staged = await this.keepStaged(cwd);
    const before = (await git(['for-each-ref', '--format=%(objectname)', keptRef(sessionId)], cwd)).trim();
    // No uuid= in the message: the checkpoint list, history and resume
    // read only commits that have one.
    const commitOid = (await gitEnv(
      ['commit-tree', treeOid, ...(before ? ['-p', before] : []), ...(staged ? ['-p', staged] : [])], cwd, CHECKPOINT_IDENTITY_ENV, keptMessage(staged, leftOut),
    )).trim();
    await git(['update-ref', '--stdin'], cwd, { input: [keptRef(sessionId), restoringRef(sessionId)].map((ref) => `update ${ref} ${commitOid}\n`).join('') });
    return { copy: commitOid, plan };
  }

  /** The files as they are now, as the tree to keep, what it leaves out, and
   *  what restoring `oid` is to do to them. */
  private async planFor(sessionId: string, cwd: string, oid: string): Promise<{ treeOid: string; leftOut: readonly LeftOutPath[]; plan: RestorePlan }> {
    const { tree, leftOut } = await this.snapshotTree(sessionId, cwd);
    const leave = new Set(await this.leftByRewind(cwd, oid, leftOut));
    const treeOid = await this.withOverwritten(sessionId, cwd, tree, oid, leave);
    return { treeOid, leftOut, plan: await this.planRestore(cwd, treeOid, oid, leave) };
  }

  /**
   * `tree` (a snapshot, which leaves ignored files out) plus the ignored
   * files on disk where `oid` has a file: ones ignored only since then, which
   * restoring `oid` would write over. Throws when `oid` has a file where
   * there is a folder of ignored files, which may be of any size. Those in
   * `leave` aren't written over.
   */
  private async withOverwritten(sessionId: string, cwd: string, tree: string, oid: string, leave: ReadonlySet<string>): Promise<string> {
    const there = new Set<string>();
    const prefix = leave.size > 0 ? await prefixOf(cwd) : '';
    const all = await addedFiles(cwd, tree, oid);
    const repositories = await repositoriesOver(cwd, all);
    const added = all.filter((rel) => !isIn(prefix + rel, leave) && !isIn(rel, repositories));
    const inWay = await mapFiles(added, inTheWayOf(cwd));
    for (const [i, rel] of added.entries()) {
      const found = inWay[i];
      if (!found) continue;
      if (!found.folder) {
        there.add(found.path);
        continue;
      }
      const ignored = await gitPaths(['ls-files', '-z', '--others', '--ignored', '--exclude-standard', '--', `:(literal)${rel}`], cwd);
      if (ignored.length > 0) throw new Error(`${rel} is now a folder with files git ignores, which restoring would delete. Move it, then try again.`);
    }
    // The rest are in `tree`: a new file where a folder was or, on Windows,
    // one renamed only in case, which would go in under both names.
    const files = await ignoredFiles(cwd, [...there]);
    if (files.length === 0) return tree;

    const index = path.join(os.tmpdir(), `grove-idx-${sessionId}-kept-${Date.now()}`);
    const env = { GIT_INDEX_FILE: index };
    try {
      await gitEnv(['read-tree', tree], cwd, env);
      // update-index, unlike add, takes ignored files without being forced,
      // and takes the paths on its input, however many there are.
      await gitEnv([...ANY_LINE_ENDINGS, 'update-index', '--add', '-z', '--stdin'], cwd, env, files.map((rel) => `${rel}\0`).join(''));
      return (await gitEnv(['write-tree'], cwd, env)).trim();
    } finally {
      await removeTemp(index);
    }
  }

  /**
   * The Rewind preview: a unified diff between a checkpoint and the current
   * working tree, or, when that is over PREVIEW_MAX_CHARS, a note and git's
   * --stat list of the files it changes. Files checkpoints leave out that may
   * have changed since are named first, as a rewind leaves them.
   *
   * Builds a tree object from the current working tree (incl. untracked files,
   * excl. ignored; see snapshotTree), then diffs the checkpoint ref against it.
   * A bare `git diff <ref> -- .` omits untracked files, so files the agent
   * created since the checkpoint wouldn't appear — even though rewind deletes
   * them — making the preview understate what a rewind removes.
   */
  diff(sessionId: string, cwd: string, uuid: string): Promise<string> {
    return this.viewing(sessionId, cwd, () => this.preview(sessionId, cwd, uuid));
  }

  private async preview(sessionId: string, cwd: string, uuid: string): Promise<string> {
    const ref = await this.resolveRef(sessionId, cwd, uuid);
    if (!ref) throw new Error('There is no checkpoint for this message');

    const { tree, leftOut } = await this.writeWorkingTree(sessionId, cwd);
    const [takenAt, ...subject] = (await git(['log', '-1', '--format=%ct %s', ref], cwd)).trim().split(' ');
    const out = [...new Map([...leftOut, ...leftOutIn(subject.join(' '))].map((l) => [l.path, l])).values()];
    const left = new Set([...out.map((l) => l.path), ...await skipWorktree(cwd)]);
    const note = await this.leftNote(cwd, out, Number(takenAt) * 1000);
    const differs = [...await changed(cwd, tree, ref, ['--', '.'])];
    const were = wereRepositories(differs);
    let chars = 0;
    const but = [...were, ...differs.map(([file]) => file).filter((file) => isIn(file, left) && !isIn(file, were))].map((file) => `:(top,exclude,literal)${file}`)
      .filter((spec) => (chars += spec.length + 3) < MAX_PATHS_CHARS);
    // --no-color: the preview is plain text, whatever color.ui says.
    const range = ['--no-color', ref, tree, '--', '.', ...but];
    const patch = await gitPatch(['diff', ...range], cwd, PREVIEW_MAX_CHARS);
    if (patch !== null) return note + (patch || '(no changes)');
    // Too long to show: the files it changes and by how much. Git lists the
    // first PREVIEW_MAX_FILES, then "...", and always the totals.
    const stat = await git(['diff', '--stat', `--stat-count=${PREVIEW_MAX_FILES}`, ...range], cwd);
    return `${note}The full diff is too long to show here. The files it changes:\n\n${stat}`;
  }

  /** Names those of `leftOut`, left out of a checkpoint taken at `since` or of
   *  the files now, that may have changed after it: '' for none. */
  private async leftNote(cwd: string, leftOut: readonly LeftOutPath[], since: number): Promise<string> {
    if (leftOut.length === 0) return '';
    const top = await topOf(cwd);
    const named: string[] = [];
    for (const { path: file, why } of leftOut) {
      const stat = await fs.promises.lstat(path.join(top, file)).catch(() => null);
      // A folder's own time doesn't say whether a file in it changed.
      if (stat && !stat.isDirectory() && Math.max(stat.mtimeMs, stat.ctimeMs) < since) continue;
      named.push(`${file} (${{ 'no-commits': 'a git repository with no commits', unreadable: "couldn't be read", 'too-large': 'over 100 MB' }[why]})`);
    }
    if (named.length === 0) return '';
    return `A rewind leaves ${named.length === 1 ? 'this as it is, as checkpoints leave it' : 'these as they are, as checkpoints leave them'} out: ${someOf(named, 10)}.\n\n`;
  }

  /** What a rewind to `oid` doesn't touch, though snapshots may differ in it:
   *  what either one leaves out, `leftOut` being the files' as they are now,
   *  and files marked skip-worktree. */
  private async leftByRewind(cwd: string, oid: string, leftOut: readonly LeftOutPath[]): Promise<string[]> {
    return [...[...leftOutIn(await this.subjectOf(cwd, oid)), ...leftOut].map((l) => l.path), ...await skipWorktree(cwd)];
  }

  /** Recent working-tree snapshots. The review UI asks for the file list and
   *  then several per-file diffs within a few hundred ms; the diffs opt in to
   *  reusing the list's tree object so they stay consistent with it and don't
   *  re-add the whole tree each time. Everything else (the list itself,
   *  history stats, the Rewind preview) always snapshots fresh. */
  private workingTreeMemo = new Map<string, Snapshot & { at: number }>();
  private static WORKING_TREE_REUSE_MS = 1000;

  /**
   * Build a tree object for the current working tree (incl. untracked files,
   * excl. ignored; see snapshotTree). With `reuseRecent`,
   * a snapshot taken within the last second is returned as is.
   */
  private async writeWorkingTree(sessionId: string, cwd: string, reuseRecent = false): Promise<Snapshot> {
    const memo = this.workingTreeMemo.get(sessionId);
    if (reuseRecent && memo && Date.now() - memo.at < CheckpointManager.WORKING_TREE_REUSE_MS) return memo;
    const snapshot = await this.snapshotTree(sessionId, cwd, true);
    this.workingTreeMemo.set(sessionId, { ...snapshot, at: Date.now() });
    return snapshot;
  }

  /**
   * The two trees a checkpoint comparison spans. `turn` = this checkpoint to
   * the next one (or the working tree for the latest turn); `since` = this
   * checkpoint to the working tree; `full` = the session's oldest checkpoint
   * to the working tree. Null when the checkpoint cannot be found; throws when
   * git can't say. `reuseRecent`: see writeWorkingTree.
   *
   * What a merge, pull or rebase brought in isn't the thread's work, so `turn`
   * and `full` compare with the checkpoint as if it had that already;
   * `broughtIn` is how many files that leaves out. `since` is what a rewind
   * would undo, which is all of it. `leftOut`: paths one of the two has no
   * current copy of, so what the trees say of them isn't what changed.
   */
  async range(sessionId: string, cwd: string, uuid: string, scope: CheckpointDiffScope, reuseRecent = true): Promise<CheckpointRange | null> {
    if (scope === 'full') {
      await this.waitForPending(sessionId);
      const refs = await this.listRefs(sessionId, cwd);
      if (refs.length === 0) return null;
      return this.ownRange(sessionId, cwd, refs[0], await this.writeWorkingTree(sessionId, cwd, reuseRecent), await headMoves(cwd), refs.length);
    }
    const ref = await this.resolveRef(sessionId, cwd, uuid);
    if (!ref) return null;
    if (scope === 'since') {
      const now = await this.writeWorkingTree(sessionId, cwd, reuseRecent);
      const leftOut = await this.leftByRewind(cwd, ref, now.leftOut);
      return { from: ref, to: now.tree, ...(leftOut.length > 0 ? { leftOut } : {}) };
    }
    const refs = await this.listRefs(sessionId, cwd);
    const idx = refs.findIndex(r => r.ref === ref);
    const next = idx >= 0 ? refs[idx + 1] : undefined;
    const to = next ?? await this.writeWorkingTree(sessionId, cwd, reuseRecent);
    if (idx < 0) return { from: ref, to: 'tree' in to ? to.tree : to.ref };
    return this.ownRange(sessionId, cwd, refs[idx], to, await headMoves(cwd), refs.length);
  }

  /** From a checkpoint to a later one, or to a tree of the files as they are
   *  now, without what git brought in meanwhile. */
  private async ownRange(
    sessionId: string, cwd: string, from: CheckpointRef, to: CheckpointRef | Snapshot, moves: readonly HeadMove[], turns: number,
  ): Promise<CheckpointRange> {
    const toRef = 'tree' in to ? to.tree : to.ref;
    const leftOut = [...from.leftOut, ...to.leftOut].map((l) => l.path);
    const but = leftOut.length > 0 ? { leftOut } : {};
    const since = from.at / 1000;
    const until = 'tree' in to ? Infinity : to.at / 1000;
    const meanwhile = moves.filter((m) => m.at > since && m.at <= until);
    if (meanwhile.length === 0) return { from: from.ref, to: toRef, ...but };

    const { cameIn, ownTrees } = this.getOrCreate(sessionId);
    const sinceKey = `${from.oid ?? from.ref} ${meanwhile.length} ${meanwhile.at(-1)?.to}`;
    const key = `${sinceKey} ${'tree' in to ? to.tree : (to.oid ?? to.ref)}`;
    let found: BroughtIn | null = null;
    try {
      const own = () => remembered(ownTrees, key, turns, async () =>
        withBrought(cwd, from.ref, toRef, await remembered(cameIn, sinceKey, turns, () => filesBrought(cwd, from.ref, meanwhile, since))));
      const known = ownTrees.has(key);
      found = await own();
      // The folder it was written in may have started afresh since.
      if (known && found && (await gitExit(['cat-file', '-e', found.tree], cwd)).exitCode !== 0) {
        ownTrees.delete(key);
        found = await own();
      }
    } catch (err) {
      // Not known is as if nothing came in: every change shows.
      logger.debug(`[checkpoints] couldn't tell what git brought in session=${sessionId}:`, err);
    }
    return { from: found?.tree ?? from.ref, to: toRef, ...(found?.files ? { broughtIn: found.files } : {}), ...but };
  }

  /** Files changed across a checkpoint comparison, with line counts and the
   *  new-side blob id as content hash. */
  files(sessionId: string, cwd: string, uuid: string, scope: CheckpointDiffScope): Promise<GitStatusResult> {
    return this.viewing(sessionId, cwd, () => this.readFiles(sessionId, cwd, uuid, scope));
  }

  private async readFiles(sessionId: string, cwd: string, uuid: string, scope: CheckpointDiffScope): Promise<GitStatusResult> {
    const range = await this.range(sessionId, cwd, uuid, scope, false);
    if (!range) return { entries: [], scopeError: scope === 'full' ? 'No checkpoints found for this thread' : 'No checkpoint found for this message' };
    // Without the line counts when git can't give them (a blob a partial
    // clone doesn't have).
    const entries = await this.changedFiles(cwd, range).catch(() => this.changedFiles(cwd, range, false));
    const ignored = await this.ignoredByNow(cwd, entries.filter((e) => e.status === 'deleted').map((e) => e.filePath));
    for (const e of entries) {
      if (!ignored.has(e.filePath)) continue;
      e.nowIgnored = true;
      delete e.additions;
      delete e.deletions;
    }
    return { entries, ...(range.broughtIn ? { broughtIn: range.broughtIn } : {}) };
  }

  /** Those of `deleted`, which a later snapshot doesn't have, that are still
   *  on disk and git ignores now: a turn that adds `build/` to .gitignore
   *  doesn't delete what is in it. */
  private async ignoredByNow(cwd: string, deleted: readonly string[]): Promise<ReadonlySet<string>> {
    if (deleted.length === 0) return new Set();
    const prefix = await prefixOf(cwd);
    const files = deleted.map((file) => file.slice(prefix.length));
    const there = await filterFiles(files, async (rel) => {
      const found = await inTheWay(cwd, rel).catch(() => null);
      return found?.path === rel && !found.folder;
    });
    return new Set((await ignoredFiles(cwd, there)).map((rel) => prefix + rel));
  }

  /** The files that differ between the two trees, with line counts but for
   *  binary ones, and without what was left out of either. */
  private async changedFiles(cwd: string, { from, to, leftOut }: CheckpointRange, counts = true): Promise<GitStatusEntry[]> {
    const output = await git(['diff', '--raw', ...(counts ? ['--numstat'] : []), '-z', '--no-abbrev', from, to, '--', '.'], cwd);
    const but = new Set(leftOut);
    const entries = parseDiffRaw(output).filter((e) => !isIn(e.filePath, but));
    const stats = new Map(parseNumstatRows(output).map((s) => [s.path, s]));
    for (const e of entries) {
      const st = stats.get(e.filePath);
      if (st && !st.binary) { e.additions = st.additions; e.deletions = st.deletions; }
    }
    return entries;
  }

  /** Unified diff of one file across a checkpoint comparison; `renamedFrom`
   *  is the path a renamed one had before. */
  fileDiff(sessionId: string, cwd: string, uuid: string, scope: CheckpointDiffScope, relPath: string, renamedFrom?: string): Promise<FileDiffResult> {
    return this.viewing(sessionId, cwd, () => this.readFileDiff(sessionId, cwd, uuid, scope, relPath, renamedFrom));
  }

  private async readFileDiff(sessionId: string, cwd: string, uuid: string, scope: CheckpointDiffScope, relPath: string, renamedFrom?: string): Promise<FileDiffResult> {
    const range = await this.range(sessionId, cwd, uuid, scope);
    if (!range) return { kind: 'text', patch: '' };
    if (imageExtFor(relPath)) return imageDiff(relPath, imageAt(cwd, range.from, renamedFrom ?? relPath), imageAt(cwd, range.to, relPath));
    const diff = await gitPatch(fileDiffArgs([range.from, range.to], relPath, renamedFrom), cwd);
    if (diff === null) return patchOverLimit();
    if (detectBinaryDiff(diff)) return { kind: 'binary' };
    return patchResult(diff);
  }

  /** New-side content of one file across a checkpoint comparison, as lines. */
  fileLines(sessionId: string, cwd: string, uuid: string, scope: CheckpointDiffScope, relPath: string): Promise<FileLinesResult> {
    return this.viewing(sessionId, cwd, () => this.readFileLines(sessionId, cwd, uuid, scope, relPath));
  }

  private async readFileLines(sessionId: string, cwd: string, uuid: string, scope: CheckpointDiffScope, relPath: string): Promise<FileLinesResult> {
    const range = await this.range(sessionId, cwd, uuid, scope);
    if (!range) return null;
    try {
      const lines = await blobLines(cwd, range.to, relPath);
      return lines ? { lines } : null;
    } catch {
      return null;
    }
  }

  /**
   * List all checkpoint refs for a session (including the internal baseline),
   * sorted oldest-first. Throws if for-each-ref fails.
   */
  private async listRefs(sessionId: string, cwd: string): Promise<CheckpointRef[]> {
    const SEP = '@@GROVE_SEP@@';
    const output = await git(
      ['for-each-ref', `--format=%(refname)${SEP}%(subject)${SEP}%(body)${SEP}%(objectname)${SEP}%(committerdate:unix)`, `refs/grove/checkpoints/${sessionId}/`],
      cwd
    );
    const items: CheckpointRef[] = [];
    for (const line of output.split('\n')) {
      if (!line.trim()) continue;
      const parts = line.split(SEP);
      if (parts.length < 2) continue;
      const ref = parts[0].trim();
      const subject = parts[1].trim();
      const body = (parts[2] ?? '').trim();
      const oid = parts[3]?.trim() || undefined;

      const turnMatch = ref.match(/\/turn\/(\d+)$/);
      const turn = turnMatch ? parseInt(turnMatch[1], 10) : 0;

      const uuidMatch = subject.match(/uuid=(\S+)/);
      if (!uuidMatch) continue;

      const textMatch = body.match(/^text=(.*)/);
      const text = textMatch?.[1] || undefined;

      items.push({ ref, turn, uuid: uuidMatch[1], text, oid, at: Number(parts[4] ?? 0) * 1000, leftOut: leftOutIn(subject) });
    }
    items.sort((a, b) => a.turn - b.turn);
    return items;
  }

  /**
   * Per-turn diff history: for each checkpoint, the changes made between it
   * and the next checkpoint (or the current working tree for the latest one).
   * Since each checkpoint is captured when a user message is sent — before the
   * agent acts on it — an entry describes what that turn changed on disk.
   * What git brought in meanwhile isn't counted (see range).
   * Also returns cumulative stats from the session baseline to now. Throws
   * when git fails: no changes would be a guess.
   */
  async history(sessionId: string, cwd: string): Promise<DiffHistoryResult> {
    await this.waitForPending(sessionId);
    return this.viewing(sessionId, cwd, () => this.readHistory(sessionId, cwd));
  }

  private async readHistory(sessionId: string, cwd: string): Promise<DiffHistoryResult> {
    const refs = await this.listRefs(sessionId, cwd);
    if (refs.length === 0) return { entries: [], total: { filesChanged: 0, additions: 0, deletions: 0 } };

    const now = await this.writeWorkingTree(sessionId, cwd);
    const { numstatCache: cache } = this.getOrCreate(sessionId);

    // Cached by content ids: a (checkpoint, checkpoint) pair never changes,
    // and the working tree's tree oid only matches while nothing on disk moved.
    const moves = await headMoves(cwd);
    const numstat = async (first: CheckpointRef, to: CheckpointRef | Snapshot): Promise<TurnStats> => {
      const range = await this.ownRange(sessionId, cwd, first, to, moves, refs.length);
      const key = `${range.from === first.ref ? (first.oid ?? range.from) : range.from}..${'tree' in to ? to.tree : (to.oid ?? to.ref)} ${range.leftOut?.join('\0') ?? ''}`;
      const count = async () => {
        const changes = await this.changedFiles(cwd, range);
        return { ...statsOf(changes), deleted: changes.filter((e) => e.status === 'deleted').map(({ filePath, deletions }) => ({ filePath, deletions })) };
      };
      const stats = cache.get(key) ?? await count();
      keepLast(cache, key, stats, refs.length);
      return stats;
    };

    const turns: { ref: CheckpointRef; stats: TurnStats }[] = [];
    for (let i = 0; i < refs.length; i++) {
      const r = refs[i];
      if (SENTINEL_UUIDS.has(r.uuid)) continue;
      turns.push({ ref: r, stats: await numstat(r, refs[i + 1] ?? now) });
    }

    // Cumulative stats: oldest ref (the baseline for new sessions) → now
    const whole = await numstat(refs[0], now);

    const ignored = await this.ignoredByNow(cwd, [...new Set([...turns.map((t) => t.stats), whole].flatMap((s) => s.deleted.map((d) => d.filePath)))]);
    const counted = ({ deleted, filesChanged, additions, deletions }: TurnStats): DiffStats => {
      const not = deleted.filter((d) => ignored.has(d.filePath));
      return { filesChanged: filesChanged - not.length, additions, deletions: deletions - not.reduce((sum, d) => sum + (d.deletions ?? 0), 0) };
    };
    const entries: DiffHistoryEntry[] = turns.map(({ ref: r, stats }) => ({ uuid: r.uuid, turn: r.turn, text: r.text, ...counted(stats) }));
    const total = counted(whole);

    // Newest first, matching list()
    entries.sort((a, b) => b.turn - a.turn);
    const leftOut = await this.stillLeftOut(cwd, now.leftOut, refs);
    return { entries, total, ...(leftOut.length > 0 && { leftOut }) };
  }

  /** What is left out now, and files earlier checkpoints left out that are
   *  still there, which a rewind to one of them leaves as they are. */
  private async stillLeftOut(cwd: string, now: readonly LeftOutPath[], refs: readonly CheckpointRef[]): Promise<LeftOutPath[]> {
    const found = new Map(now.map((l) => [l.path, l]));
    const before = refs.flatMap((r) => r.leftOut).filter((l) => l.why !== 'no-commits' && !found.has(l.path));
    if (before.length === 0) return [...now];
    const top = await topOf(cwd);
    for (const l of before) {
      if (!found.has(l.path) && await fs.promises.lstat(path.join(top, l.path)).catch(() => null)) found.set(l.path, l);
    }
    return [...found.values()];
  }

  /**
   * Remove all checkpoint refs with turns strictly after the given uuid's turn.
   * Called on rewind to prevent orphaned future checkpoints from lingering.
   */
  async pruneAfter(sessionId: string, cwd: string, uuid: string): Promise<void> {
    // Wait for any in-flight capture to finish before pruning,
    // otherwise it could complete after we prune and create an orphaned ref.
    await this.waitForPending(sessionId);

    try {
      const ref = await this.resolveRef(sessionId, cwd, uuid);
      const turnMatch = ref?.match(/\/turn\/(\d+)$/);
      if (!turnMatch) return;
      const rewindTurn = parseInt(turnMatch[1], 10);

      const output = await git(
        ['for-each-ref', '--format=%(refname)', `refs/grove/checkpoints/${sessionId}/`],
        cwd
      );
      const s = this.sessions.get(sessionId);
      const later = output.split('\n').map((line) => line.trim()).filter((r) => {
        const m = r.match(/\/turn\/(\d+)$/);
        return m !== null && parseInt(m[1], 10) > rewindTurn;
      });
      await deleteRefs(cwd, later);
      // Remove from in-memory map
      if (s) {
        for (const r of later) {
          for (const [u, cachedRef] of s.uuidToRef) {
            if (cachedRef === r) { s.uuidToRef.delete(u); break; }
          }
        }
      }
      // Reset turnCount so next capture continues from the rewind point
      if (s) s.turnCount = rewindTurn;
      logger.debug(`[checkpoints] pruned turns after ${rewindTurn} for session=${sessionId}`);
    } catch (err) {
      logger.warn(`[checkpoints] pruneAfter failed:`, err);
    }
  }

  /**
   * Delete all checkpoint refs for a session.
   */
  async cleanup(sessionId: string, cwd: string): Promise<void> {
    try {
      const output = await git(
        ['for-each-ref', '--format=%(refname)', `refs/grove/checkpoints/${sessionId}/`],
        cwd
      );
      await deleteRefs(cwd, output.split('\n').map(l => l.trim()).filter(Boolean));
    } catch {
      // No refs to clean up
    }
    // And its snapshot indexes, once a snapshot under way is done with them.
    const s = this.sessions.get(sessionId);
    if (s) await s.snapshotQueue;
    const paths = s?.snapshotPaths ?? await snapshotPaths(cwd, sessionId);
    if (paths) await Promise.all([removeTemp(paths.index), removeTemp(paths.viewIndex)]);
    await fs.promises.rm(viewObjects(sessionId, cwd), { recursive: true, force: true }).catch(() => {});
    this.sessions.delete(sessionId);
    logger.debug(`[checkpoints] cleaned up session=${sessionId}`);
  }

  /**
   * Rebuild checkpoint state from existing refs (for session resumption).
   * Serialized through the captureQueue to prevent races with concurrent captures.
   */
  async resume(sessionId: string, cwd: string): Promise<void> {
    const s = this.getOrCreate(sessionId);
    s.captureQueue = s.captureQueue.then(() =>
      this._doResume(s, sessionId, cwd)
    ).catch(err => {
      logger.warn(`[checkpoints] resume failed session=${sessionId}:`, err);
    });
    return s.captureQueue;
  }

  private async _doResume(
    s: SessionCheckpoints, sessionId: string, cwd: string
  ): Promise<void> {
    try {
      await this.scanRefs(s, sessionId, cwd);
    } catch (err) {
      // The next capture reads them again, or fails.
      logger.warn(`[checkpoints] couldn't read the refs of session=${sessionId}:`, err);
    }
  }

  /** Read the turn numbers and uuids of the refs git holds for the thread. */
  private async scanRefs(s: SessionCheckpoints, sessionId: string, cwd: string): Promise<void> {
    const output = await git(
      ['for-each-ref', '--format=%(refname) %(subject)', `refs/grove/checkpoints/${sessionId}/`],
      cwd
    );
    let maxTurn = 0;
    for (const line of output.split('\n')) {
      if (!line.trim()) continue;
      const spaceIdx = line.indexOf(' ');
      if (spaceIdx === -1) continue;
      const ref = line.slice(0, spaceIdx);
      const subject = line.slice(spaceIdx + 1);

      // Extract turn number from ref path
      const turnMatch = ref.match(/\/turn\/(\d+)$/);
      const turn = turnMatch ? parseInt(turnMatch[1], 10) : 0;
      if (turn > maxTurn) maxTurn = turn;

      // Extract uuid from commit message
      const uuidMatch = subject.match(/uuid=(\S+)/);
      if (uuidMatch) {
        s.uuidToRef.set(uuidMatch[1], ref);
      }
    }
    // Only advance turnCount: never reset it below what captures have already used
    if (maxTurn > s.turnCount) {
      s.turnCount = maxTurn;
    }
    s.scanned = true;
    logger.debug(`[checkpoints] read refs session=${sessionId} turns=${s.turnCount} uuids=${s.uuidToRef.size}`);
  }

  /**
   * List all checkpoints for a session, sorted newest-first. Turns captured
   * before the most recent /clear are flagged `beforeClear`. Throws when git
   * fails, as an empty list would say there are none.
   *
   * `sent` is the messages now in the thread, oldest first: those whose
   * snapshot failed are listed in their place, flagged `missing`.
   */
  async list(sessionId: string, cwd: string, sent: readonly SentMessage[] = []): Promise<CheckpointInfo[]> {
    // Wait for any in-flight capture so the latest checkpoint is included
    await this.waitForPending(sessionId);

    const items = await this.listRefs(sessionId, cwd);
    if (items.length === 0) return [];
    let lastClearTurn = -1;
    for (const i of items) {
      if (i.uuid === CLEAR_UUID && i.turn > lastClearTurn) lastClearTurn = i.turn;
    }

    // Missing ones go before the next message that has a checkpoint. Those
    // sent before the thread had any (one copied from another thread, say)
    // never had a snapshot to fail.
    const taken = new Set(items.map((i) => i.uuid));
    const missingBefore = new Map<string | null, SentMessage[]>();
    let waiting: SentMessage[] = [];
    for (const m of sent) {
      if (taken.has(m.uuid)) {
        missingBefore.set(m.uuid, waiting);
        waiting = [];
      } else if (m.at !== undefined && m.at >= items[0].at) {
        waiting.push(m);
      }
    }
    missingBefore.set(null, waiting);

    const list: CheckpointInfo[] = [];
    let turn = 0;
    const addMissing = (next: string | null) => {
      for (const m of missingBefore.get(next) ?? []) list.push({ uuid: m.uuid, turn, ref: '', text: m.text, missing: true });
    };
    for (const i of items) {
      addMissing(i.uuid);
      turn = i.turn;
      // Internal sentinel checkpoints stay out of the list.
      if (SENTINEL_UUIDS.has(i.uuid)) continue;
      list.push({ uuid: i.uuid, turn, ref: i.ref, text: i.text, ...(i.at ? { at: i.at } : {}), ...(turn < lastClearTurn ? { beforeClear: true } : {}) });
    }
    addMissing(null);
    return list.reverse();
  }

  /**
   * Check if a checkpoint exists for a given UUID.
   */
  has(sessionId: string, uuid: string): boolean {
    return this.sessions.get(sessionId)?.uuidToRef.has(uuid) ?? false;
  }
}
