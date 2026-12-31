/**
 * What git brought into the worktree while an agent worked: main's changes in
 * a turn that merged, pulled or rebased aren't that turn's work, so By turn
 * leaves them out. The worktree's own log of where HEAD went (logs/HEAD) says
 * what each command did and when. Where it doesn't say (it was cleared, or
 * the merge isn't committed yet), nothing is left out.
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { randomUUID } from 'node:crypto';
import { git, gitEnv, worktreeGitDir } from './git.js';
import { parseRawRecords } from './git-status-parser.js';

/** One time HEAD moved, as git logged it. */
export interface HeadMove {
  from: string;
  to: string;
  /** Epoch seconds. */
  at: number;
  /** What moved it, in git's words: `merge main: Fast-forward`. */
  action: string;
}

/** Every move of the worktree's HEAD git still has, oldest first. */
export async function headMoves(cwd: string): Promise<HeadMove[]> {
  try {
    return parseHeadLog(await fs.promises.readFile(path.join(await worktreeGitDir(cwd), 'logs', 'HEAD'), 'utf8'));
  } catch {
    return [];
  }
}

export function parseHeadLog(log: string): HeadMove[] {
  return log.split('\n').flatMap((line) => {
    const m = /^([0-9a-f]{40,64}) ([0-9a-f]{40,64}) .*> (\d+) [+-]\d{4}(?:\t(.*))?$/.exec(line);
    return m && !/^0+$/.test(m[1]) ? [{ from: m[1], to: m[2], at: Number(m[3]), action: m[4] ?? '' }] : [];
  });
}

/** A commit made here, or changes that came in from another one. `clean`:
 *  git did all of it itself, so what it made of a file both sides changed is
 *  its work too. */
export type Step =
  | { kind: 'commit'; commit: string }
  | { kind: 'merge'; from: string; to: string; clean: boolean }
  /** HEAD was put on another commit: `onto`. `end`: where a rebase that
   *  needed no help left the branch. */
  | { kind: 'onto'; from: string; onto: string; end?: string };

/** A rebase's step, `start` in `pull --rebase origin main (start): checkout …`. */
const REBASE_STEP = /^(?:rebase|pull)\b.* \((\w+)\): /;

export function stepsOf(moves: readonly HeadMove[]): Step[] {
  const steps: Step[] = [];
  for (let i = 0; i < moves.length; i++) {
    const { from, to, action } = moves[i];
    const rebase = REBASE_STEP.exec(action)?.[1];
    if (rebase === 'start') {
      let end = i + 1;
      while (end < moves.length && REBASE_STEP.exec(moves[end].action)?.[1] === 'pick') end++;
      const last = end < moves.length ? REBASE_STEP.exec(moves[end].action)?.[1] : undefined;
      steps.push({ kind: 'onto', from, onto: to, ...(last === 'finish' ? { end: moves[end].to } : {}) });
    } else if (rebase) {
      continue;
    } else if (/^commit \(merge\)/.test(action)) {
      steps.push({ kind: 'merge', from, to, clean: false });
    } else if (/^(commit|cherry-pick|revert|am)\b/.test(action)) {
      steps.push({ kind: 'commit', commit: to });
    } else if (/^(merge|pull)\b/.test(action)) {
      steps.push({ kind: 'merge', from, to, clean: true });
    } else if (/^(reset|checkout|branch)\b/.test(action) && from !== to) {
      // `checkout -B` logs the branch it moves as `branch: Reset to main`.
      steps.push({ kind: 'onto', from, onto: to });
    }
  }
  return steps;
}

/** A path's mode and blob on each side of a change. */
type Sides = { from: string; to: string };

/** What differs between two commits or trees, by path from the top. */
async function changed(cwd: string, from: string, to: string, within: string[] = []): Promise<Map<string, Sides>> {
  const raw = await git(['diff-tree', '-r', '-z', '--raw', '--no-renames', '--no-abbrev', from, to, ...within], cwd);
  return new Map(parseRawRecords(raw).map((r) => [r.filePath, { from: r.from, to: r.to }]));
}

/** The files these commits changed. A merge has none of its own. */
async function filesOf(cwd: string, commits: string[]): Promise<string[]> {
  if (commits.length === 0) return [];
  const out = await git(
    ['diff-tree', '--stdin', '--root', '-r', '-z', '--name-only', '--no-renames', '--no-commit-id'], cwd,
    { input: commits.map((c) => `${c}\n`).join('') },
  );
  return out.split('\0').filter(Boolean);
}

/** Commits that came in with `tip` but were made here since `since`: a
 *  subagent's branch merged back is this thread's work. One on a remote is
 *  taken to be somebody else's. */
async function madeMeanwhile(cwd: string, since: number, from: string, tip: string): Promise<string[]> {
  return (await git(['rev-list', `--max-age=${since}`, tip, `^${from}`, '--not', '--remotes'], cwd)).split('\n').filter(Boolean);
}

/** The changes one step brought in, and the commit they were made to. */
async function broughtBy(cwd: string, step: Exclude<Step, { kind: 'commit' }>): Promise<{ to: string; files: Map<string, Sides> }> {
  if (step.kind === 'merge') {
    const files = await changed(cwd, step.from, step.to);
    if (!step.clean) {
      // Files that are like neither side: conflicts, and how they were resolved.
      const both = await git(['diff-tree', '--cc', '-r', '-z', '--name-only', '--no-commit-id', step.to], cwd);
      for (const file of both.split('\0')) files.delete(file);
    }
    return { to: step.from, files };
  }
  const base = (await git(['merge-base', step.from, step.onto], cwd)).trim();
  if (base === step.onto) return { to: base, files: new Map() };
  const incoming = await changed(cwd, base, step.onto);
  if (!step.end) return { to: base, files: incoming };
  const files = await changed(cwd, step.from, step.end);
  for (const file of files.keys()) if (!incoming.has(file)) files.delete(file);
  return { to: step.from, files };
}

export interface BroughtIn {
  /** `from`, with what came in already there: comparing with this leaves the
   *  thread's own changes. */
  tree: string;
  /** Files whose changes all came in, so they aren't listed. */
  files: number;
}

/**
 * The files `moves` brought in since the snapshot `from`, with the mode and
 * blob each came in with. One the thread had changed before that isn't in it,
 * so all of its changes show, git's too: there is no telling them apart.
 * `since`: when `from` was taken (epoch seconds).
 */
export async function filesBrought(cwd: string, from: string, moves: readonly HeadMove[], since: number): Promise<ReadonlyMap<string, string>> {
  const came = new Map<string, string>();
  const steps = stepsOf(moves);
  if (steps.every((s) => s.kind === 'commit')) return came;

  const own = new Set<string>();
  let commits: string[] = [];
  for (const step of steps) {
    if (step.kind === 'commit') {
      commits.push(step.commit);
      continue;
    }
    const { to: base, files } = await broughtBy(cwd, step);
    if (files.size === 0) continue;
    commits.push(...await madeMeanwhile(cwd, since, step.from, step.kind === 'merge' ? step.to : step.onto));
    for (const file of await filesOf(cwd, commits)) own.add(file);
    commits = [];
    const edited = await changed(cwd, from, base);
    for (const [file, sides] of files) {
      if (own.has(file)) continue;
      const before = came.get(file);
      if (before === undefined ? !edited.has(file) : before === sides.from) came.set(file, sides.to);
    }
  }
  return came;
}

/** The snapshot `from` with the files that `came` in, to compare `to` with.
 *  Null when that leaves nothing out. */
export async function withBrought(cwd: string, from: string, to: string, came: ReadonlyMap<string, string>): Promise<BroughtIn | null> {
  if (came.size === 0) return null;
  // Only what is different now: after a rewind the files are as they were,
  // though HEAD still has the merge.
  const now = await changed(cwd, from, to, ['--', '.']);
  const entries = [...came].filter(([file]) => now.has(file));
  if (entries.length === 0) return null;

  const index = path.join(os.tmpdir(), `grove-idx-in-${randomUUID()}`);
  const env = { GIT_INDEX_FILE: index };
  try {
    await gitEnv(['read-tree', from], cwd, env);
    await gitEnv(['update-index', '-z', '--index-info'], cwd, env, entries.map(([file, blob]) => `${blob}\t${file}\0`).join(''));
    const tree = (await gitEnv(['write-tree'], cwd, env)).trim();
    return { tree, files: entries.filter(([file, blob]) => now.get(file)?.to === blob).length };
  } finally {
    await fs.promises.rm(index, { force: true }).catch(() => {});
  }
}
