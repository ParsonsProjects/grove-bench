import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

// Real git against a folder that stands in for GitHub, which gh "makes".
vi.mock('./logger.js', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }));
vi.mock('./process-host.js', async (importOriginal) => {
  const { execa } = await import('execa');
  return { ...(await importOriginal<object>()), runProcess: (file: string, args: string[], options: object) => execa(file, args, options), isSkipped: () => false };
});
vi.mock('./settings.js', () => ({ getSettings: vi.fn(() => ({})) }));
vi.mock('./gh.js', () => ({
  ghCreateRepo: vi.fn(), ghEmptyRepo: vi.fn(), ghGitProtocol: vi.fn(), ghRepoOwners: vi.fn(),
  RepoNameTaken: class extends Error {}, RepoMaybeMade: class extends Error {},
}));

import { ghCreateRepo, ghEmptyRepo, ghGitProtocol, ghRepoOwners, RepoMaybeMade, RepoNameTaken } from './gh.js';
import { getSettings } from './settings.js';
import { getDefaultBranch, syncStatus, unpublished } from './git.js';
import { publishChoices, publishProject, pushBase, readyToPush } from './publish-project.js';

// Real programs, slow to start on a busy Windows machine.
vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 });

const PAGE = 'https://github.com/me/app';
const OPTS = { owner: 'me', name: 'app', private: true };

let tmp: string;
let repo: string;
let github: string;
const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
const commit = (file: string) => {
  fs.writeFileSync(path.join(repo, file), file);
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', file);
};
const branchesOnGithub = () => git(github, 'for-each-ref', '--format=%(refname:short)', 'refs/heads').split('\n').filter(Boolean);
/** git goes to the folder whenever it is given GitHub's address. */
const reachGithub = () => git(repo, 'config', `url.${pathToFileURL(github).href}.insteadOf`, `${PAGE}.git`);

beforeEach(() => {
  tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'gb-publish-')));
  repo = path.join(tmp, 'app');
  github = path.join(tmp, 'github.git');
  fs.mkdirSync(repo);
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'config', 'user.name', 't');
  git(repo, 'config', 'user.email', 't@t');
  commit('a.txt');
  reachGithub();
  vi.mocked(getSettings).mockReturnValue({} as never);
  vi.mocked(ghEmptyRepo).mockReset();
  vi.mocked(ghGitProtocol).mockResolvedValue('https');
  vi.mocked(ghCreateRepo).mockReset().mockImplementation(async () => {
    execFileSync('git', ['init', '-q', '--bare', '-b', 'main', github]);
    return PAGE;
  });
});
afterEach(() => fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));

describe('publishProject', { timeout: 30_000 }, () => {
  it("makes the repository, adds it as origin and pushes the base branch, not a thread's", async () => {
    git(repo, 'checkout', '-q', '-b', 'feat');
    commit('b.txt');
    expect(await syncStatus(repo)).toEqual({ upstream: null, ahead: 0, behind: 0, unpublished: 'no-remote' });

    await publishProject(repo, { ...OPTS, name: ' app ', description: ' An\napp ' });
    expect((await syncStatus(repo)).unpublished).toBe('empty');
    await pushBase(repo);
    expect(ghCreateRepo).toHaveBeenCalledWith({ owner: 'me', name: 'app', private: true, description: 'An app' });
    expect(git(repo, 'config', 'remote.origin.url')).toBe(`${PAGE}.git`);
    expect(branchesOnGithub()).toEqual(['main']);
    expect(git(repo, 'symbolic-ref', 'refs/remotes/origin/HEAD')).toBe('refs/remotes/origin/main');
    expect(await syncStatus(repo)).toEqual({ upstream: null, ahead: 0, behind: 0 });
  });

  it("pushes the project's own base branch when it set one that is here", async () => {
    git(repo, 'branch', 'develop');
    vi.mocked(getSettings).mockReturnValue({ defaultBaseBranch: 'develop' } as never);
    await publishProject(repo, OPTS);
    await pushBase(repo);
    expect(branchesOnGithub()).toEqual(['develop']);
    expect(await getDefaultBranch(repo)).toBe('develop');

    vi.mocked(getSettings).mockReturnValue({ defaultBaseBranch: 'not-here' } as never);
    vi.mocked(ghRepoOwners).mockResolvedValue(['me', 'acme']);
    expect(await publishChoices(repo)).toEqual({ base: 'develop', accounts: ['me', 'acme'] });
  });

  it('uses the ssh address when gh is set up for ssh', async () => {
    vi.mocked(ghGitProtocol).mockResolvedValue('ssh');
    await publishProject(repo, OPTS);
    expect(git(repo, 'config', 'remote.origin.url')).toBe('git@github.com:me/app.git');
  });

  it("asks for the base branch rather than push a thread's as the default", async () => {
    git(repo, 'branch', '-m', 'main', 'develop');
    git(repo, 'checkout', '-q', '-b', 'feat/x');
    await expect(publishProject(repo, OPTS)).rejects.toThrow("can't tell which branch");
    expect(ghCreateRepo).not.toHaveBeenCalled();

    vi.mocked(getSettings).mockReturnValue({ defaultBaseBranch: 'develop' } as never);
    await publishProject(repo, OPTS);
    await pushBase(repo);
    expect(branchesOnGithub()).toEqual(['develop']);
  });

  it('takes the only branch there is for the base, whatever its name', async () => {
    git(repo, 'branch', '-m', 'main', 'develop');
    await publishProject(repo, OPTS);
    await pushBase(repo);
    expect(branchesOnGithub()).toEqual(['develop']);
  });

  it("uses the repository it made when it couldn't be added as origin, if it is as private as asked", async () => {
    const lock = path.join(repo, '.git', 'config.lock');
    fs.writeFileSync(lock, '');
    await expect(publishProject(repo, OPTS)).rejects.toThrow('me/app was made');
    fs.rmSync(lock);

    vi.mocked(ghCreateRepo).mockRejectedValue(new RepoNameTaken('taken'));
    vi.mocked(ghEmptyRepo).mockResolvedValueOnce(null);
    await expect(publishProject(repo, { ...OPTS, private: false })).rejects.toThrow("isn't public");
    expect(ghEmptyRepo).toHaveBeenLastCalledWith('me/app', false);
    expect(git(repo, 'remote')).toBe('');

    vi.mocked(ghEmptyRepo).mockResolvedValueOnce(PAGE);
    await publishProject(repo, OPTS);
    expect(git(repo, 'config', 'remote.origin.url')).toBe(`${PAGE}.git`);
  });

  it('uses one GitHub made without saying so, but never one it had no part in', async () => {
    vi.mocked(ghCreateRepo).mockRejectedValue(new RepoNameTaken('taken'));
    await expect(publishProject(repo, OPTS)).rejects.toThrow('taken');
    expect(ghEmptyRepo).not.toHaveBeenCalled();

    vi.mocked(ghCreateRepo).mockRejectedValueOnce(new RepoMaybeMade('no answer'));
    await expect(publishProject(repo, OPTS)).rejects.toThrow('no answer');
    vi.mocked(ghEmptyRepo).mockResolvedValue(PAGE);
    await publishProject(repo, OPTS);
    expect(git(repo, 'remote')).toBe('origin');
  });

  it('makes nothing for a project with a remote, no commits, or a name or owner that is not one', async () => {
    for (const bad of [{ name: 'my app' }, { name: '' }, { owner: '--public' }, { owner: '' }, { description: 'x'.repeat(351) }]) {
      await expect(publishProject(repo, { ...OPTS, ...bad }), JSON.stringify(bad)).rejects.toThrow();
    }
    git(repo, 'remote', 'add', 'upstream', 'https://example.com/a.git');
    await expect(publishProject(repo, OPTS)).rejects.toThrow('already has a remote');

    const empty = path.join(tmp, 'empty');
    fs.mkdirSync(empty);
    git(empty, 'init', '-q', '-b', 'main');
    await expect(publishProject(empty, OPTS)).rejects.toThrow('no commits yet');
    expect(ghCreateRepo).not.toHaveBeenCalled();
  });

  it('makes one repository when asked twice at once', async () => {
    const both = await Promise.allSettled([publishProject(repo, OPTS), publishProject(repo, OPTS)]);
    expect(both.map((r) => r.status)).toEqual(['fulfilled', 'rejected']);
    expect(ghCreateRepo).toHaveBeenCalledTimes(1);
  });

  it('can be tried again with another name when GitHub refuses the first', async () => {
    vi.mocked(ghCreateRepo).mockRejectedValueOnce(new Error('taken'));
    await expect(publishProject(repo, OPTS)).rejects.toThrow('taken');
    expect(git(repo, 'remote')).toBe('');
    await publishProject(repo, OPTS);
    expect(git(repo, 'remote')).toBe('origin');
  });
});

describe('readyToPush', { timeout: 30_000 }, () => {
  it('refuses a project with no remote', async () => {
    await expect(readyToPush(repo)).rejects.toThrow("This project isn't on GitHub yet");
  });

  it('puts the base branch on an empty origin first, once', async () => {
    execFileSync('git', ['init', '-q', '--bare', '-b', 'main', github]);
    git(repo, 'remote', 'add', 'origin', `${PAGE}.git`);
    git(repo, 'checkout', '-q', '-b', 'feat');
    await readyToPush(repo);
    expect(branchesOnGithub()).toEqual(['main']);
    commit('b.txt');
    git(repo, 'branch', '-f', 'main');
    await readyToPush(repo);
    expect(git(github, 'rev-parse', 'main')).not.toBe(git(repo, 'rev-parse', 'main'));
  });

  /** What GitHub has: `branch`, from this project or with a history of its own. */
  function onGithub(branch: string, from: 'here' | 'elsewhere') {
    execFileSync('git', ['init', '-q', '--bare', '-b', branch, github]);
    const url = pathToFileURL(github).href;
    if (from === 'here') git(repo, 'push', '-q', url, `main:${branch}`);
    else {
      const other = path.join(tmp, 'other');
      fs.mkdirSync(other);
      git(other, 'init', '-q', '-b', branch);
      git(other, '-c', 'user.name=o', '-c', 'user.email=o@o', 'commit', '-q', '--allow-empty', '-m', 'theirs');
      git(other, 'push', '-q', url, branch);
    }
    git(repo, 'remote', 'add', 'origin', `${PAGE}.git`);
  }

  it('pushes no base to an origin that has it, by that name or another', async () => {
    onGithub('trunk', 'here');
    expect(await unpublished(repo)).toBe('empty');
    await readyToPush(repo);
    expect(branchesOnGithub()).toEqual(['trunk']);
    expect(await unpublished(repo)).toBeUndefined();
    expect(await getDefaultBranch(repo)).toBe('trunk');
  });

  it('can be stopped while origin is being asked, as when it waits for a sign-in', async () => {
    onGithub('trunk', 'here');
    const asked = path.join(tmp, 'asked');
    const script = path.join(tmp, 'waits.sh');
    fs.writeFileSync(script, `#!/bin/sh\necho x > "${asked.replace(/\\/g, '/')}"\nexec sleep 20\n`, { mode: 0o755 });
    git(repo, 'config', 'remote.origin.uploadpack', script.replace(/\\/g, '/'));
    const stop = new AbortController();
    const pushed = readyToPush(repo, stop.signal);
    pushed.catch(() => {});
    await vi.waitFor(() => expect(fs.existsSync(asked)).toBe(true), { timeout: 10_000 });
    const since = Date.now();
    stop.abort(new Error('stopped'));
    await expect(pushed).rejects.toThrow('stopped');
    expect(Date.now() - since).toBeLessThan(10_000);
  });

  it('pushes the base beside a branch that has nothing to do with it', async () => {
    onGithub('gh-pages', 'elsewhere');
    await readyToPush(repo);
    expect(branchesOnGithub()).toEqual(['gh-pages', 'main']);
    expect(await getDefaultBranch(repo)).toBe('main');
  });

  it("says when origin's base has a history of its own, as with a README made on GitHub", async () => {
    onGithub('main', 'elsewhere');
    await expect(readyToPush(repo)).rejects.toThrow('shares no commits');
  });

  it("goes by origin's default when this project's base can't be told", async () => {
    onGithub('trunk', 'here');
    git(repo, 'branch', '-m', 'main', 'develop');
    git(repo, 'branch', 'feat');
    await expect(readyToPush(repo)).resolves.toBeUndefined();
    expect(branchesOnGithub()).toEqual(['trunk']);
  });

  it("takes a bare or mirror clone for published, as it keeps no copies of origin's branches", async () => {
    for (const kind of ['--bare', '--mirror']) {
      const clone = path.join(tmp, `clone${kind}`);
      execFileSync('git', ['clone', '-q', kind, repo, clone], { stdio: 'ignore' });
      expect(await unpublished(clone), kind).toBeUndefined();
    }
  });

  it("takes an origin the user's own git settings only say how to fetch from for none", async () => {
    git(repo, 'config', 'remote.origin.fetch', '+refs/pull/*/head:refs/remotes/origin/pr/*');
    expect(git(repo, 'remote')).toBe('origin');
    expect(await unpublished(repo)).toBe('no-remote');
  });

  it('says how to rename the remote of a project that has none called origin', async () => {
    execFileSync('git', ['init', '-q', '--bare', '-b', 'main', github]);
    git(repo, 'remote', 'add', 'upstream', `${PAGE}.git`);
    await expect(readyToPush(repo)).rejects.toThrow(/has only upstream\..*\ngit remote rename upstream origin$/);
    git(repo, 'remote', 'add', 'work', 'https://example.com/a.git');
    await expect(readyToPush(repo)).rejects.toThrow('has only upstream and work. To push to upstream,');
    // The command does what it says.
    git(repo, 'push', '-q', 'upstream', 'main');
    git(repo, 'remote', 'rename', 'upstream', 'origin');
    await expect(readyToPush(repo)).resolves.toBeUndefined();
  });
});

describe('a branch that follows a local one', { timeout: 30_000 }, () => {
  it('still has nowhere to be pushed', async () => {
    git(repo, 'checkout', '-q', '-b', 'feat', '--track', 'main');
    commit('b.txt');
    expect((await syncStatus(repo)).unpublished).toBe('no-remote');
  });
});
