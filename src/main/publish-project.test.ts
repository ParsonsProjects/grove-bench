import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

// Real git against a folder that stands in for GitHub, which gh "makes".
vi.mock('./logger.js', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }));
vi.mock('./process-host.js', async () => {
  const { execa } = await import('execa');
  return { runProcess: (file: string, args: string[], options: object) => execa(file, args, options), isSkipped: () => false };
});
vi.mock('./settings.js', () => ({ getSettings: vi.fn(() => ({})) }));
vi.mock('./gh.js', () => ({ ghCreateRepo: vi.fn(), ghGitProtocol: vi.fn(), ghRepoOwners: vi.fn() }));

import { ghCreateRepo, ghGitProtocol, ghRepoOwners } from './gh.js';
import { getSettings } from './settings.js';
import { getDefaultBranch, syncStatus, unpublished } from './git.js';
import { publishChoices, publishProject, pushBase, readyToPush } from './publish-project.js';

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
  vi.mocked(ghGitProtocol).mockResolvedValue('https');
  vi.mocked(ghCreateRepo).mockReset().mockImplementation(async () => {
    execFileSync('git', ['init', '-q', '--bare', '-b', 'main', github]);
    return PAGE;
  });
});
afterEach(() => fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));

describe('publishProject', () => {
  it("makes the repository, adds it as origin and pushes the base branch, not a thread's", async () => {
    git(repo, 'checkout', '-q', '-b', 'feat');
    commit('b.txt');
    expect(await syncStatus(repo)).toEqual({ upstream: null, ahead: 0, behind: 0, unpublished: 'no-remote' });

    expect(await publishProject(repo, { ...OPTS, name: ' app ', description: ' An\napp ' })).toEqual({ url: PAGE });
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
    expect(branchesOnGithub()).toEqual(['develop']);
    expect(await getDefaultBranch(repo)).toBe('develop');

    vi.mocked(getSettings).mockReturnValue({ defaultBaseBranch: 'not-here' } as never);
    vi.mocked(ghRepoOwners).mockResolvedValue(['me', 'acme']);
    expect(await publishChoices(repo)).toEqual({ base: 'develop', accounts: ['me', 'acme'] });
  });

  it('uses the ssh address when gh is set up for ssh', async () => {
    vi.mocked(ghGitProtocol).mockResolvedValue('ssh');
    git(repo, 'config', `url.${pathToFileURL(github).href}.insteadOf`, 'git@github.com:me/app.git');
    expect(await publishProject(repo, OPTS)).toEqual({ url: PAGE });
    expect(git(repo, 'config', 'remote.origin.url')).toBe('git@github.com:me/app.git');
  });

  it('keeps the repository when the push fails, and pushes the base branch when tried again', async () => {
    vi.mocked(ghCreateRepo).mockResolvedValue(PAGE); // not there to push to
    const { url, pushError } = await publishProject(repo, OPTS);
    expect(url).toBe(PAGE);
    expect(pushError).toBeTruthy();
    expect((await syncStatus(repo)).unpublished).toBe('empty');

    execFileSync('git', ['init', '-q', '--bare', '-b', 'main', github]);
    await pushBase(repo);
    expect(branchesOnGithub()).toEqual(['main']);
    expect((await syncStatus(repo)).unpublished).toBeUndefined();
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
    expect(await publishProject(repo, OPTS)).toEqual({ url: PAGE });
  });
});

describe('readyToPush', () => {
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

  it('pushes nothing of its own to an origin that has branches, and reads them', async () => {
    const other = path.join(tmp, 'other');
    fs.mkdirSync(other);
    git(other, 'init', '-q', '-b', 'trunk');
    git(other, '-c', 'user.name=o', '-c', 'user.email=o@o', 'commit', '-q', '--allow-empty', '-m', 'theirs');
    execFileSync('git', ['clone', '-q', '--bare', other, github], { stdio: 'ignore' });
    git(repo, 'remote', 'add', 'origin', `${PAGE}.git`);
    expect(await unpublished(repo)).toBe('empty');
    await readyToPush(repo);
    expect(branchesOnGithub()).toEqual(['trunk']);
    expect(await unpublished(repo)).toBeUndefined();
    expect(await getDefaultBranch(repo)).toBe('trunk');
  });

  it('leaves a project whose only remote has another name to git', async () => {
    git(repo, 'remote', 'add', 'upstream', 'https://example.com/a.git');
    await expect(readyToPush(repo)).resolves.toBeUndefined();
  });
});

describe('a branch that follows a local one', () => {
  it('still has nowhere to be pushed', async () => {
    git(repo, 'checkout', '-q', '-b', 'feat', '--track', 'main');
    commit('b.txt');
    expect((await syncStatus(repo)).unpublished).toBe('no-remote');
  });
});
