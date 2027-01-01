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

/**
 * The PRs without those of an earlier branch of the same name: merged or
 * closed before the thread was made (`since`), and with a last commit that
 * isn't one of this branch's own. A thread opened on a branch to go on with
 * it has that commit, so it keeps its PR, and one whose PR was squashed and its branch
 * started over keeps it by the time. Where it can't tell, the PR is kept.
 */
export async function withoutEarlierPrs(repoPath: string, branch: string, prs: PrInfo[], since: number): Promise<PrInfo[]> {
  const kept: PrInfo[] = [];
  for (const pr of prs) {
    const ended = pr.state === 'MERGED' || pr.state === 'CLOSED' ? Date.parse(pr.closedAt ?? '') : NaN;
    if (!(ended < since) || !pr.headSha || !(await lacksCommit(repoPath, branch, pr.headSha))) kept.push(pr);
  }
  return kept;
}

/** Whether the branch is here and, for certain, doesn't have the commit as
 *  its own: it lacks it, or only has it through a merge commit, as a branch
 *  started from a base the commit was merged into does. */
async function lacksCommit(repoPath: string, branch: string, sha: string): Promise<boolean> {
  try {
    const { exitCode } = await gitExit(['merge-base', '--is-ancestor', sha, localRef(branch)], repoPath);
    if (exitCode === 1) return true;
    if (exitCode === 0) {
      // Going back by first parents only, its own comes right before the
      // oldest one listed. None listed: the branch is at it.
      const oldest = (await git(['rev-list', '--first-parent', '--parents', `${sha}..${localRef(branch)}`], repoPath)).trim().split('\n').at(-1);
      return !!oldest && oldest.split(' ')[1] !== sha;
    }
    // git knows one of the two not at all. A commit that isn't here isn't in
    // the branch, unless the clone leaves out older ones.
    if ((await gitExit(['rev-parse', '--verify', '--quiet', localRef(branch)], repoPath)).exitCode !== 0) return false;
    if ((await gitExit(['cat-file', '-e', sha], repoPath)).exitCode !== 1) return false;
    return (await git(['rev-parse', '--is-shallow-repository'], repoPath)).trim() === 'false';
  } catch (e) {
    if (isSkipped(e)) throw e;
    return false;
  }
}
