import type { PrInfo } from '../shared/types.js';
import { parsePrUrl } from '../shared/github-links.js';
import { git, gitExit, localRef } from './git.js';
import { isSkipped } from './process-host.js';

/** OWNER/NAME in lower case from a remote's address, in any of git's forms. */
function repoInAddress(address: string): string | null {
  const m = /(?:^|[/:])([\w-]+)\/([\w.-]+?)(?:\.git)?\/?$/.exec(address.trim());
  return m && !/^\.{1,2}$/.test(m[2]) ? `${m[1]}/${m[2]}`.toLowerCase() : null;
}

/** What GitHub calls a repository now, by the name a remote has for it: one
 *  renamed or moved answers to both. Null: GitHub has none by that name. */
const currentNames = new Map<string, string | null>();

export function resetRepoNamesForTests(): void {
  currentNames.clear();
  remoteHosts.clear();
  lacked.clear();
}

/** The host in a remote's address: https://host/..., ssh://git@host:22/... or git@host:... */
function hostInAddress(address: string): string | null {
  const m = /^(?:[a-z+]+:\/\/(?:[^@/]*@)?([^:/]+)|(?:[^@/\\]+@)([^:/\\]+):)/i.exec(address.trim());
  return (m?.[1] ?? m?.[2])?.toLowerCase().replace(/^ssh\.github\.com$/, 'github.com') ?? null;
}

/** The host each project's remotes are on, once read. */
const remoteHosts = new Map<string, string>();

/** The host gh would ask about a project, by its remotes, in the order gh
 *  takes them. Null when they don't say. */
export async function remoteHost(repoPath: string): Promise<string | null> {
  const known = remoteHosts.get(repoPath);
  if (known) return known;
  const settings = await pushSettings(repoPath).catch(() => null);
  const remotes = [...settings?.keys() ?? []].flatMap((key) => /^remote\.(.+)\.url$/.exec(key)?.[1] ?? []);
  const name = ['upstream', 'github', 'origin'].find((n) => remotes.includes(n)) ?? remotes[0];
  const host = name === undefined ? null : hostInAddress(settings!.get(`remote.${name}.url`)!);
  if (host) remoteHosts.set(repoPath, host);
  return host;
}

/** git's settings for where branches are pushed, by key. */
async function pushSettings(repoPath: string): Promise<Map<string, string>> {
  const raw = await git(['config', '-z', '--get-regexp', String.raw`^(remote\..*\.(url|pushurl)|remote\.pushdefault|branch\..*\.(remote|pushremote))$`], repoPath);
  return new Map(raw.split('\0').filter(Boolean).map((entry): [string, string] => {
    const at = entry.indexOf('\n');
    return [entry.slice(0, at), entry.slice(at + 1)];
  }));
}

/**
 * Of the PRs gh lists for a branch's name, those from a repository the branch
 * is pushed to. gh matches the name alone, so a stranger's PR from their
 * fork's `patch-1` is in the list of your `patch-1`.
 *
 * Those are origin, where Grove pushes; the remote git is told to push or
 * pull the branch by (a fork's PR checked out on purpose, a fork you push to);
 * and any other remote that has the branch. A PR from one that isn't origin
 * keeps its `headRepo`. Where it can't tell, every PR is kept.
 *
 * `fullName` asks GitHub for a repository's name now.
 */
export async function ownPrs(repoPath: string, branch: string, prs: PrInfo[], fullName: (host: string, repo: string) => Promise<string | null>): Promise<PrInfo[]> {
  const plain = ({ headRepo: _elsewhere, ...pr }: PrInfo): PrInfo => pr;
  if (prs.every((pr) => pr.headRepo === undefined)) return prs;
  const bases = prs.flatMap((pr) => parsePrUrl(pr.url) ?? []);
  let settings: Map<string, string>;
  try {
    settings = await pushSettings(repoPath);
  } catch (e) {
    if (isSkipped(e)) throw e;
    return prs.map(plain);
  }

  const nameOf = async (remote: string): Promise<string | null> => {
    const repo = repoInAddress(settings.get(`remote.${remote}.pushurl`) ?? settings.get(`remote.${remote}.url`) ?? remote);
    if (!repo || bases.length === 0) return null;
    // As GitHub just called one, so its name now.
    if (bases.some((b) => `${b.owner}/${b.name}`.toLowerCase() === repo) || prs.some((pr) => pr.headRepo?.toLowerCase() === repo)) return repo;
    const key = `${bases[0].host}/${repo}`;
    if (!currentNames.has(key)) currentNames.set(key, (await fullName(bases[0].host, repo))?.toLowerCase() ?? null);
    return currentNames.get(key) ?? null;
  };

  const told = [settings.get('remote.pushdefault'), settings.get(`branch.${branch}.pushremote`), settings.get(`branch.${branch}.remote`)]
    .filter((remote): remote is string => !!remote && remote !== '.' && remote !== 'origin');
  const [origin, ...others] = await Promise.all(['origin', ...new Set(told)].map(nameOf));
  if (!origin || others.includes(null)) return prs.map(plain);

  let having: Promise<(string | null)[]> | undefined;
  /** The other remotes that have the branch. */
  const remotesWithIt = () => having ??= git(['for-each-ref', '--format=%(refname)', `refs/remotes/*/${branch}`], repoPath)
    .then((refs) => Promise.all(refs.split('\n').filter(Boolean).map((ref) => nameOf(ref.slice('refs/remotes/'.length, -branch.length - 1)))));

  const own: PrInfo[] = [];
  for (const pr of prs) {
    const head = pr.headRepo?.toLowerCase();
    if (head === undefined || head === origin) own.push(plain(pr));
    // Its fork is gone: the thread's only if it was pushed to one.
    else if (head === '') { if (others.length > 0) own.push(plain(pr)); }
    else if (others.includes(head) || (await remotesWithIt()).includes(head)) own.push(pr);
  }
  return own;
}

/** What lacksCommit said, by project and branch: of the tip it had then, for
 *  each PR listed at the last look. */
const lacked = new Map<string, { tip: string; answers: Map<string, boolean> }>();
/** The most branches kept: one is a thread's, so this is far more than are
 *  ever polled. */
const MAX_LACKED = 300;

/**
 * The PRs without those of an earlier branch of the same name: merged or
 * closed before the thread was made (`since`), and with a last commit that
 * isn't one of this branch's own. A thread opened on a branch to go on with
 * it has that commit, or work from before the PR ended, so it keeps its PR,
 * and one whose PR was squashed and its branch started over keeps it by the
 * time. Where it can't tell, the PR is kept.
 */
export async function withoutEarlierPrs(repoPath: string, branch: string, prs: PrInfo[], since: number): Promise<PrInfo[]> {
  const endedAt = (pr: PrInfo) => (pr.state === 'MERGED' || pr.state === 'CLOSED' ? Date.parse(pr.closedAt ?? '') : NaN);
  const isOlder = (pr: PrInfo) => endedAt(pr) < since && !!pr.headSha;
  if (!prs.some(isOlder)) return prs;
  const tip = await tipOf(repoPath, localRef(branch));
  if (!tip) return prs;
  // Asked on every poll, of up to 20 PRs: only git's first answer counts
  // until the branch moves.
  const key = `${repoPath}\0${branch}`;
  const known = lacked.get(key);
  const answers = new Map<string, boolean>();
  const kept: PrInfo[] = [];
  for (const pr of prs) {
    if (isOlder(pr)) {
      const which = `${pr.headSha} ${pr.closedAt}`;
      const lacks = (known?.tip === tip ? known.answers.get(which) : undefined) ?? await lacksCommit(repoPath, tip, pr, endedAt(pr));
      if (lacks !== null) answers.set(which, lacks);
      if (lacks) continue;
    }
    kept.push(pr);
  }
  lacked.delete(key);
  lacked.set(key, { tip, answers });
  if (lacked.size > MAX_LACKED) lacked.delete(lacked.keys().next().value!);
  return kept;
}

/** The commit a ref is at. Null when it isn't here. */
async function tipOf(repoPath: string, ref: string): Promise<string | null> {
  try {
    return (await git(['rev-parse', '--verify', '--quiet', ref], repoPath)).trim() || null;
  } catch (e) {
    if (isSkipped(e)) throw e;
    return null;
  }
}

/** Whether the branch, for certain, doesn't have the PR's last commit as its
 *  own: it was started after the PR ended, or only has the commit through a
 *  merge commit, as a branch started from a base it was merged into does.
 *  Null: can't tell. */
async function lacksCommit(repoPath: string, tip: string, pr: PrInfo, endedAt: number): Promise<boolean | null> {
  const sha = pr.headSha!;
  try {
    const { exitCode } = await gitExit(['merge-base', '--is-ancestor', sha, tip], repoPath);
    if (exitCode === 0) return !(await onLineOf(repoPath, sha, tip));
    // git doesn't know it. One that isn't here isn't in the branch, unless
    // the clone leaves out older ones.
    if (exitCode !== 1 && ((await gitExit(['cat-file', '-e', sha], repoPath)).exitCode !== 1
      || (await git(['rev-parse', '--is-shallow-repository'], repoPath)).trim() !== 'false')) return null;
    // That can still be the PR's branch: GitHub's Update branch adds a commit
    // there that may never have been fetched. Then its work is from before
    // the PR ended, or is in the base through a merge commit.
    if (!pr.baseRefName) return null;
    const base = await tipOf(repoPath, `refs/remotes/origin/${pr.baseRefName}`) ?? await tipOf(repoPath, localRef(pr.baseRefName));
    if (!base) return null;
    const from = (await git(['merge-base', tip, base], repoPath)).trim();
    if (!(await onLineOf(repoPath, from, base))) return false;
    const written = (await git(['log', '--no-show-signature', '--format=%at', `${from}..${tip}`, '--not', base, '--'], repoPath)).trim();
    return written.split('\n').filter(Boolean).every((at) => Number(at) * 1000 > endedAt);
  } catch (e) {
    if (isSkipped(e)) throw e;
    return null;
  }
}

/** Whether `tip`, which has the commit, has it on its own line, and not only
 *  through a merge commit. */
async function onLineOf(repoPath: string, sha: string, tip: string): Promise<boolean> {
  // Going back by first parents only, its own comes right before the oldest
  // one listed. None listed: the tip is it.
  const oldest = (await git(['rev-list', '--first-parent', '--parents', `${sha}..${tip}`], repoPath)).trim().split('\n').at(-1);
  return !oldest || oldest.split(' ')[1] === sha;
}
