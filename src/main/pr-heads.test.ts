/** Which PRs of a branch's name are the branch's own, with real git remotes
 *  and scripted gh answers. */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

vi.mock('./process-host-run.js', () => ({ runInAgentHost: vi.fn() }));

import { runInAgentHost } from './process-host-run.js';
import { prsForBranches, resetGhOfflineCooldownForTests, resetPrFieldsForTests } from './gh.js';
import { remoteHost, resetRepoNamesForTests } from './pr-heads.js';

vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 });

let repo: string;
const run = (...args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
/** gh's answers: the PRs of the branch, and each repository's name now. */
let listed: object[];
let names: Record<string, string>;
const gh = vi.mocked(runInAgentHost);

const pr = (number: number, head: string | null, over: object = {}) => ({
  number, url: `https://github.com/acme/app/pull/${number}`, state: 'OPEN', headRefName: 'patch-1',
  isCrossRepository: head !== 'acme/app',
  headRepositoryOwner: { login: head?.split('/')[0] ?? '' },
  headRepository: head === null ? null : { id: 'R', name: head.split('/')[1] },
  ...over,
});
const found = async () => (await prsForBranches(repo, ['patch-1'])).map((p) => p.number);
const lookups = () => gh.mock.calls.filter(([, args]) => args[0] === 'api').length;

beforeEach(() => {
  repo = fs.mkdtempSync(path.join(os.tmpdir(), 'gb-pr-heads-'));
  run('init', '-q', '-b', 'main');
  run('remote', 'add', 'origin', 'https://github.com/acme/app.git');
  listed = [];
  names = { 'acme/app': 'acme/app' };
  resetGhOfflineCooldownForTests();
  resetPrFieldsForTests();
  resetRepoNamesForTests();
  gh.mockReset();
  gh.mockImplementation(async (_cmd, args) => {
    const done = (stdout: string) => ({ stdout, stderr: '', exitCode: 0, failed: false, timedOut: false });
    if (args[0] !== 'api') return done(JSON.stringify(listed));
    const name = names[args.at(-1)!.replace('repos/', '')];
    if (!name) throw Object.assign(new Error('gh api failed'), { stderr: 'gh: Not Found (HTTP 404)' });
    return done(JSON.stringify({ full_name: name }));
  });
});
afterEach(() => fs.rmSync(repo, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));

describe("the host of a project's remote", () => {
  it.each([
    ['https://github.com/acme/app.git', 'github.com'],
    ['https://token@GHE.corp.io/acme/app', 'ghe.corp.io'],
    ['git@ghe.corp.io:acme/app.git', 'ghe.corp.io'],
    ['ssh://git@ssh.github.com:443/acme/app.git', 'github.com'],
    ['C:\\repos\\app.git', null],
  ])('of %s is %s', async (address, host) => {
    run('remote', 'set-url', 'origin', address);
    expect(await remoteHost(repo)).toBe(host);
  });

  it("is upstream's before origin's, as gh picks, and none without a remote", async () => {
    run('remote', 'add', 'upstream', 'https://ghe.corp.io/acme/app');
    expect(await remoteHost(repo)).toBe('ghe.corp.io');
    resetRepoNamesForTests();
    run('remote', 'remove', 'upstream');
    run('remote', 'remove', 'origin');
    expect(await remoteHost(repo)).toBeNull();
  });
});

describe('a PR of an earlier branch of the same name', () => {
  const MADE = Date.parse('2026-06-10T12:00:00Z');
  const BEFORE = '2026-06-01T12:00:00Z';
  const AFTER = '2026-06-11T12:00:00Z';
  const commit = (message: string) => {
    run('-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-q', '--allow-empty', '-m', message);
    return run('rev-parse', 'HEAD');
  };
  const over = (number: number, headRefOid: string, closedAt: string | null, state = 'MERGED') => pr(number, 'acme/app', { state, headRefOid, closedAt, baseRefName: 'main' });
  const kept = async () => (await prsForBranches(repo, ['patch-1'], null, MADE)).map((p) => p.number);
  let old: string;

  beforeEach(() => {
    commit('base');
    run('checkout', '-q', '-b', 'patch-1');
    old = commit('the old work');
    run('checkout', '-q', '-B', 'patch-1', 'main');
    commit('the new work');
  });

  it("isn't the thread's, whether or not its last commit is still here", async () => {
    listed = [over(4, old, BEFORE), over(3, 'a'.repeat(40), BEFORE, 'CLOSED'), pr(9, 'acme/app', { headRefOid: 'b'.repeat(40) })];
    expect(await kept()).toEqual([9]);
  });

  it("is, when the thread was opened on that branch to go on with it", async () => {
    run('checkout', '-q', '-B', 'patch-1', old);
    commit('more of it');
    listed = [over(4, old, BEFORE)];
    expect(await kept()).toEqual([4]);
  });

  it("isn't the thread's when a merge commit brought it into the base, unless the thread goes on with that branch", async () => {
    run('checkout', '-q', 'main');
    run('-c', 'user.name=t', '-c', 'user.email=t@example.com', 'merge', '-q', '--no-ff', '-m', 'merge #4', old);
    run('checkout', '-q', '-B', 'patch-1', 'main');
    listed = [over(4, old, BEFORE)];
    expect(await kept()).toEqual([]);
    commit('the new work');
    expect(await kept()).toEqual([]);

    run('checkout', '-q', '-B', 'patch-1', old);
    expect(await kept()).toEqual([4]);
    commit('more of it');
    run('-c', 'user.name=t', '-c', 'user.email=t@example.com', 'merge', '-q', '-m', 'bring main in', 'main');
    expect(await kept()).toEqual([4]);
  });

  it("is the thread's when only its last commits, made on GitHub, were never fetched, or aren't in the copy here", async () => {
    const written = (at: string) => { run('-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-q', '--amend', '--allow-empty', '--no-edit', '--date', at); };
    written('2026-05-30T12:00:00Z');
    listed = [over(4, 'a'.repeat(40), BEFORE)];
    expect(await kept()).toEqual([4]);

    // Update branch, then merged with a merge commit, which was fetched.
    const tip = run('rev-parse', 'HEAD');
    const head = commit('Update branch');
    run('reset', '-q', '--hard', tip);
    run('checkout', '-q', 'main');
    run('-c', 'user.name=t', '-c', 'user.email=t@example.com', 'merge', '-q', '--no-ff', '-m', 'merge #4', head);
    listed = [over(4, head, BEFORE)];
    expect(await kept()).toEqual([4]);

    // A new one from the base has none of it.
    run('checkout', '-q', '-B', 'patch-1', 'main');
    listed = [over(4, 'a'.repeat(40), BEFORE)];
    expect(await kept()).toEqual([]);
  });

  it('is only worked out once while the branch stays where it is', async () => {
    listed = Array.from({ length: 5 }, (_, i) => over(i + 1, old, `2026-06-0${i + 1}T12:00:00Z`));
    const traced = async () => {
      const log = path.join(repo, '.git', 'calls.log');
      fs.rmSync(log, { force: true });
      vi.stubEnv('GIT_TRACE', log);
      try {
        expect(await kept()).toEqual([]);
      } finally {
        vi.unstubAllEnvs();
      }
      return (fs.readFileSync(log, 'utf8').match(/built-in: git (merge-base|rev-list|cat-file|log)/g) ?? []).length;
    };
    expect(await traced()).toBeGreaterThan(4);
    expect(await traced()).toBe(0);
    run('checkout', '-q', '-B', 'patch-1', old);
    expect((await kept()).length).toBe(5);
  });

  it("is the thread's own if it ended since, though its branch was started over after a squash", async () => {
    listed = [over(4, old, AFTER)];
    expect(await kept()).toEqual([4]);
  });

  it("is kept when there is no telling: no time, no commit, no branch here, or a clone that leaves out older commits", async () => {
    listed = [over(4, old, null), over(3, '', BEFORE)];
    expect(await kept()).toEqual([4, 3]);
    listed = [over(4, 'a'.repeat(40), BEFORE)];
    fs.writeFileSync(path.join(repo, '.git', 'shallow'), `${run('rev-parse', 'main')}\n`);
    expect(await kept()).toEqual([4]);
    fs.rmSync(path.join(repo, '.git', 'shallow'));
    run('checkout', '-q', 'main');
    run('branch', '-q', '-D', 'patch-1');
    expect(await kept()).toEqual([4]);
  });
});

describe('the PRs of a branch', () => {
  it("leaves out a stranger's PR from a fork's branch of the same name", async () => {
    listed = [pr(9, 'stranger/app'), pr(8, 'stranger/app', { state: 'CLOSED' }), pr(5, 'acme/app', { state: 'MERGED' })];
    expect(await found()).toEqual([5]);
    // One from a fork deleted since is no more the thread's.
    listed = [pr(7, null)];
    expect(await found()).toEqual([]);
    expect(lookups()).toBe(0);
  });

  it("keeps your own fork's when that is origin, and not the main repository's branch of that name", async () => {
    run('remote', 'set-url', 'origin', 'git@github.com:Me/app.git');
    names = { 'Me/app': 'me/app' };
    listed = [pr(9, 'me/app'), pr(5, 'acme/app')];
    const prs = await prsForBranches(repo, ['patch-1']);
    expect(prs.map((p) => p.number)).toEqual([9]);
    // It is where a push goes, so nothing about it is out of the ordinary.
    expect(prs[0]).not.toHaveProperty('headRepo');
  });

  it("keeps a fork's PR checked out on purpose, and says where its branch is", async () => {
    // As gh pr checkout leaves it: an address, not a remote.
    run('config', 'branch.patch-1.remote', 'https://github.com/alice/app.git');
    listed = [pr(9, 'alice/app'), pr(8, 'stranger/app')];
    const prs = await prsForBranches(repo, ['patch-1']);
    expect(prs.map((p) => [p.number, p.headRepo])).toEqual([[9, 'alice/app']]);
  });

  it('keeps the PR of a fork the branch is pushed to by a remote, however git was told', async () => {
    run('remote', 'add', 'fork', 'https://github.com/me/app');
    listed = [pr(9, 'me/app')];
    expect(await found()).toEqual([]);
    run('config', 'remote.pushDefault', 'fork');
    expect(await found()).toEqual([9]);
    run('config', '--unset', 'remote.pushDefault');
    run('config', 'branch.patch-1.pushRemote', 'fork');
    expect(await found()).toEqual([9]);
    run('config', '--unset', 'branch.patch-1.pushRemote');
    // git push fork HEAD, with nothing set.
    run('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'x');
    run('update-ref', 'refs/remotes/fork/patch-1', 'HEAD');
    expect(await found()).toEqual([9]);
  });

  it("keeps the thread's PR when the repository was renamed or moved, asking GitHub once", async () => {
    run('remote', 'set-url', 'origin', 'git@work-account:old-org/old-app.git');
    names = { 'old-org/old-app': 'acme/app' };
    listed = [pr(9, 'stranger/app'), pr(5, 'acme/app')];
    expect(await found()).toEqual([5]);
    expect(await found()).toEqual([5]);
    expect(lookups()).toBe(1);
  });

  it("keeps every PR when it can't tell where the branch is pushed", async () => {
    run('remote', 'set-url', 'origin', '../mirror.git');
    listed = [pr(9, 'stranger/app'), pr(5, 'acme/app')];
    expect(await found()).toEqual([9, 5]);
    run('remote', 'remove', 'origin');
    expect(await found()).toEqual([9, 5]);
    // A gh too old to say where a PR's branch is.
    run('remote', 'add', 'origin', 'https://github.com/acme/app.git');
    listed = [{ number: 9, url: 'https://github.com/acme/app/pull/9', state: 'OPEN', headRefName: 'patch-1' }];
    expect(await found()).toEqual([9]);
  });
});
